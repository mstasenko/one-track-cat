"""CPU-only contracts for the shipped encoded-reference cache and helper pin."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

from narration_voice import STREAMING_PREFIX_LEN, VAE_BLOCK_PATCHES, cache_encoded_wav, load_voxcpm_helper
from test_output import run_tests

# build-voice-pack.mjs points otc_VOICE_ADAPTER at the adapter it packs; a set path must exist.
CONFIGURED = os.environ.get("otc_VOICE_ADAPTER")
HELPER = Path(CONFIGURED) if CONFIGURED else Path(__file__).resolve().parents[1] / "dist/voice-pack/voxcpm2_tts_helper.py"
needs_adapter = unittest.skipIf(not CONFIGURED and not HELPER.is_file(), "no VoxCPM2 adapter: set otc_VOICE_ADAPTER or build dist/voice-pack")
# Runs the adapter load as the worker does, then librosa.load from a copied librosa tree placed first on the path.
LIBROSA_RUN = """
import sys; from pathlib import Path; sys.path[:0] = [sys.argv[1], sys.argv[2]]
import numpy, soundfile; from narration_voice import load_voxcpm_helper
load_voxcpm_helper(Path(sys.argv[3])); import librosa
assert librosa.__file__.startswith(sys.argv[1]), librosa.__file__
soundfile.write(sys.argv[4], numpy.zeros(1600, "float32"), 16000); librosa.load(sys.argv[4], sr=None)
"""


class FakeVoiceModel:
    def __init__(self, tag="model", failures=()):
        self.tag = tag
        self.failures = set(failures)
        self.calls = []
        self.buffer = np.zeros((2,), dtype=np.float32)

    def encode_wav(self, path, padding_mode="right"):
        self.calls.append((path, padding_mode))
        if path in self.failures:
            raise RuntimeError(f"cannot encode {path}")
        self.buffer.fill(len(self.calls) + (100 if self.tag == "second" else 0))
        return self.buffer


class NarrationVoiceTests(unittest.TestCase):
    def packed_helper(self):
        path = Path(__file__).resolve().parents[1] / "dist/voice-pack/voxcpm2_tts_helper.py"
        if not path.is_file():
            self.skipTest("voice pack not built")
        return load_voxcpm_helper(path)

    def test_block_decodes_reach_only_the_kept_static_vae_width(self):
        import inspect
        from narration_voice import REACHABLE_VAE_STREAM_WIDTHS

        helper = self.packed_helper()
        model_cls = helper.OVVoxCPM2Model
        # A phrase has at least min_len + 2 patches: the generation loop may stop only once i > min_len.
        self.assertIn("stop = i > min_len and", inspect.getsource(model_cls._inference))
        self.assertEqual(inspect.signature(model_cls._inference).parameters["min_len"].default, 2)
        shortest = 2 + 2
        patch_frames = 4  # VoxCPM2 patch_size: the adapter's widths 4, 8, 12, 16 are one to four patches

        class Stub:
            feat_dim = 1
            patch_size = patch_frames
            decode_chunk_size = 1

            def __init__(self, context, patches):
                self.context, self.patches, self.widths = context, patches, set()

            def _build_sequence(self, *_args, **_kwargs):
                return None, None, None, None

            def _inference(self, *_args, streaming_prefix_len=4, **_kwargs):
                # As the adapter: a continuation prompt seeds up to prefix - 1 patches of context, none otherwise.
                seq = [np.zeros((1, 1, patch_frames, 1), dtype=np.float32) for _ in range(self.context)]
                for _ in range(self.patches):
                    seq.append(np.zeros((1, 1, patch_frames, 1), dtype=np.float32))
                    yield None, list(seq), self.context
                    seq = seq[-streaming_prefix_len:]

            def decode_latent(self, latent):
                self.widths.add(latent.shape[-1])
                return np.zeros((1, 1, latent.shape[-1]), dtype=np.float32)

        widths = set()
        for context in (0, STREAMING_PREFIX_LEN - 1):
            for patches in range(shortest, 4 * VAE_BLOCK_PATCHES):
                stub = Stub(context, patches)
                list(model_cls.generate_streaming(stub, "text", streaming_prefix_len=STREAMING_PREFIX_LEN,
                                                  streaming_block_len=VAE_BLOCK_PATCHES))
                widths |= stub.widths
        self.assertEqual(widths & set(helper.VAE_STREAM_WIDTHS), {16})
        self.assertEqual(min(widths), 16)
        self.assertEqual(helper.VAE_STREAM_WIDTHS, REACHABLE_VAE_STREAM_WIDTHS)

    def test_model_load_compiles_one_static_vae_decoder(self):
        from types import SimpleNamespace
        from unittest.mock import patch

        helper = self.packed_helper()
        reshaped = []

        class Graph:
            outputs = ()

            def reshape(self, shapes):
                reshaped.append(shapes["latent"][-1])

            def create_infer_request(self):
                return SimpleNamespace()

        core = SimpleNamespace(compile_model=lambda *_args: Graph(), read_model=lambda *_args: Graph())
        stub = SimpleNamespace(device="CPU", model_dir=Path("/missing-voice-model"), feat_dim=64)
        with patch.object(helper, "core", core):
            helper.OVVoxCPM2Model._load_models(stub)
        self.assertEqual(reshaped, [16])
        self.assertEqual(list(stub._vae_requests), [16])


    def test_cache_is_private_keyed_and_two_entries_bounded(self):
        model = cache_encoded_wav(FakeVoiceModel())

        first = model.encode_wav("reference.wav", "right")
        first[...] = 99
        second = model.encode_wav("reference.wav", "right")
        self.assertIsNot(first, second)
        np.testing.assert_array_equal(second, [1, 1])
        self.assertEqual(model.calls, [("reference.wav", "right")])

        model.encode_wav("reference.wav", "left")
        model.encode_wav("other.wav", "right")
        # The two-entry LRU evicts the original right-padded key.
        model.encode_wav("reference.wav", "right")
        self.assertEqual(model.calls, [
            ("reference.wav", "right"), ("reference.wav", "left"),
            ("other.wav", "right"), ("reference.wav", "right"),
        ])

    def test_each_model_has_an_independent_cache_and_private_return(self):
        first = cache_encoded_wav(FakeVoiceModel("first"))
        second = cache_encoded_wav(FakeVoiceModel("second"))

        first_value = first.encode_wav("shared.wav")
        second_value = second.encode_wav("shared.wav")
        self.assertEqual(first.calls, [("shared.wav", "right")])
        self.assertEqual(second.calls, [("shared.wav", "right")])
        np.testing.assert_array_equal(first_value, [1, 1])
        np.testing.assert_array_equal(second_value, [101, 101])

    def test_same_path_with_changed_file_stamp_reencodes(self):
        with tempfile.TemporaryDirectory(prefix="otc-voice-cache-") as directory:
            path = Path(directory) / "reference.wav"
            path.write_bytes(b"first")
            model = cache_encoded_wav(FakeVoiceModel())
            model.encode_wav(path)
            model.encode_wav(path)
            self.assertEqual(len(model.calls), 1)

            # Keep the path constant but change its stat fingerprint.
            path.write_bytes(b"changed")
            model.encode_wav(path)
            self.assertEqual(len(model.calls), 2)

    def test_failed_encode_is_not_retained(self):
        model = cache_encoded_wav(FakeVoiceModel(failures={"broken.wav"}))
        with self.assertRaisesRegex(RuntimeError, "cannot encode"):
            model.encode_wav("broken.wav")

        model.failures.clear()
        value = model.encode_wav("broken.wav")
        self.assertEqual(len(model.calls), 2)
        np.testing.assert_array_equal(value, [2, 2])
        model.encode_wav("broken.wav")
        self.assertEqual(len(model.calls), 2)

    def test_streaming_constants(self):
        self.assertEqual(STREAMING_PREFIX_LEN, 6)
        self.assertEqual(VAE_BLOCK_PATCHES, 16)

    @needs_adapter
    def test_fork_helper_block_decoding(self):
        helper = load_voxcpm_helper(HELPER)
        self.assertTrue(hasattr(helper, "OVVoxCPM2Model"))
        model_cls = helper.OVVoxCPM2Model
        # Exercise the fork helper's native multi-patch causal VAE block decoding.
        class Stub:
            feat_dim = 2
            patch_size = 1
            decode_chunk_size = 4
            decode_shapes = []
            decode_values = []

            def _build_sequence(self, *_args, **_kwargs):
                return np.zeros((1, 1)), np.zeros((1, 1)), np.zeros((1, 1, 1, 2)), np.zeros((1, 1))

            def _inference(self, *_args, streaming_prefix_len, **_kwargs):
                ctx = [np.full((1, 1, 1, 2), -10.0 + i, dtype=np.float32) for i in range(3)]
                seq = list(ctx)
                for step in range(20):
                    seq.append(np.full((1, 1, 1, 2), float(step + 1), dtype=np.float32))
                    yield None, list(seq), 3
                    if len(seq) > streaming_prefix_len:
                        seq = seq[-streaming_prefix_len:]

            def decode_latent(self, latent):
                self.decode_shapes.append(latent.shape)
                self.decode_values.append(latent[0, 0, :].copy())
                return np.repeat(latent[0, 0, :], self.decode_chunk_size).reshape(1, 1, -1)

        stub = Stub()
        chunks = list(model_cls.generate_streaming(stub, "hello", streaming_prefix_len=STREAMING_PREFIX_LEN,
                                                   streaming_block_len=VAE_BLOCK_PATCHES))
        self.assertEqual(len(chunks), 2)
        self.assertEqual(stub.decode_shapes, [(1, 2, 19), (1, 2, 9)])
        np.testing.assert_array_equal(stub.decode_values[0][:3], [-10.0, -9.0, -8.0])
        np.testing.assert_array_equal(stub.decode_values[1][:5], [12.0, 13.0, 14.0, 15.0, 16.0])
        np.testing.assert_array_equal(np.concatenate(chunks), np.repeat(np.arange(1, 21, dtype=np.float32), 4))

    @needs_adapter
    def test_librosa_leaves_no_numba_cache_in_the_pack_or_behind(self):
        try:
            import librosa
        except ImportError:
            self.skipTest("librosa is in the voice pack interpreter only")
        with tempfile.TemporaryDirectory(prefix="otc-numba-librosa-") as directory:
            site, scratch = Path(directory) / "site", Path(directory) / "tmp"
            shutil.copytree(Path(librosa.__file__).parent, site / "librosa", ignore=shutil.ignore_patterns("__pycache__"))
            scratch.mkdir()
            run = subprocess.run([sys.executable, "-I", "-B", "-c", LIBROSA_RUN, str(site), str(Path(__file__).parent), str(HELPER),
                                  str(Path(directory) / "tone.wav")], env={**os.environ, "TMPDIR": str(scratch)},
                                 capture_output=True, text=True, timeout=300)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(sorted(str(p.relative_to(site)) for p in site.rglob("__pycache__")), [])
            self.assertEqual(list(scratch.iterdir()), [], "the private numba directory was not removed at exit")


if __name__ == "__main__":
    raise SystemExit(run_tests())
