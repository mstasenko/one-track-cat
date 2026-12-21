"""Unit tests for scripts/avatar_ai_worker.py (no downloads or GPU required)."""
from pathlib import Path
import sys
import unittest
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import avatar_ai_worker as worker


SAMPLE_VOCAB = {
    "<pad>": 0, "<s>": 1, "</s>": 2, "<unk>": 3, "|": 4,
    "E": 5, "T": 6, "A": 7, "O": 8, "N": 9, "I": 10, "H": 11,
    "S": 12, "R": 13, "D": 14, "L": 15, "U": 16, "M": 17, "W": 18,
    "C": 19, "F": 20, "G": 21, "Y": 22, "P": 23, "B": 24, "V": 25,
    "K": 26, "'": 27, "X": 28, "J": 29, "Q": 30, "Z": 31,
}


class AvatarAiWorkerTests(unittest.TestCase):
    def test_quantize_curve_clamps_and_rounds(self):
        self.assertEqual(worker.quantize_curve([-0.5, 0.0, 0.256, 1.0, 2.3]), [0, 0, 256, 1000, 1000])

    def test_normalize_wave_handles_silence_and_signal(self):
        silent = worker.normalize_wave(np.zeros(160, dtype=np.float32))
        self.assertTrue(np.allclose(silent, 0.0))
        sig = np.sin(np.linspace(0, 20, 160, dtype=np.float32))
        norm = worker.normalize_wave(sig)
        self.assertAlmostEqual(float(np.mean(norm)), 0.0, places=4)
        self.assertAlmostEqual(float(np.std(norm)), 1.0, places=3)

    def test_decode_ctc_window_extracts_words_and_bilabial_seal(self):
        tables = worker.build_ctc_viseme_tables(SAMPLE_VOCAB)
        # 10 steps over 0.2s -> 0.02s/step: spell "POP"
        logits = np.full((10, 32), -8.0, dtype=np.float32)
        logits[:, 0] = 6.0  # blank default
        seq = {1: "P", 3: "O", 5: "P", 7: "|"}
        for step, ch in seq.items():
            logits[step, 0] = -8.0
            logits[step, SAMPLE_VOCAB[ch]] = 8.0
        times, seal, open_c, spread, round_c, words = worker.decode_ctc_window(
            logits, 0.0, 0.2, 0.0, 0.2, tables
        )
        self.assertEqual(len(times), 10)
        self.assertEqual(len(words), 1)
        self.assertEqual(words[0][2], "POP")
        # Bilabial anticipation raises seal at step 0 before step 1 "P"
        self.assertGreater(seal[0], 0.7)
        self.assertGreater(seal[1], 0.9)
        # "O" at step 3 produces strong round & open
        self.assertGreater(round_c[3], 0.85)
        self.assertGreater(open_c[3], 0.7)
        self.assertLess(spread[3], 0.1)

    def test_decode_ctc_window_respects_core_ownership(self):
        tables = worker.build_ctc_viseme_tables(SAMPLE_VOCAB)
        logits = np.full((20, 32), -8.0, dtype=np.float32)
        logits[:, 0] = 6.0
        # Put word "HI" in context [0..0.1) and "OK" in core [0.1..0.3)
        for idx, ch in [(1, "H"), (2, "I"), (3, "|"), (8, "O"), (9, "K"), (10, "|")]:
            logits[idx, 0] = -8.0
            logits[idx, SAMPLE_VOCAB[ch]] = 8.0
        _, _, _, _, _, words = worker.decode_ctc_window(logits, 0.0, 0.4, 0.1, 0.3, tables)
        self.assertEqual([w[2] for w in words], ["OK"])

    def test_run_ser_windows_skips_unvoiced_regions(self):
        calls = []

        def fake_ser(_batch):
            calls.append(1)
            return np.array([0.0, 3.0, 0.0, 0.0], dtype=np.float32)  # hap dominant

        samples = np.zeros(4 * worker.SAMPLE_RATE, dtype=np.float32)
        silent_vad = np.zeros(400, dtype=np.float32)
        hap, ang, sad = worker.run_ser_windows(samples, silent_vad, fake_ser, {"0": "neu", "1": "hap", "2": "ang", "3": "sad"}, 400)
        self.assertEqual(len(calls), 0)
        self.assertEqual(float(np.max(hap)), 0.0)
        self.assertEqual(float(np.max(ang)), 0.0)
        self.assertEqual(float(np.max(sad)), 0.0)

        voiced_vad = np.ones(400, dtype=np.float32)
        hap2, _, _ = worker.run_ser_windows(samples, voiced_vad, fake_ser, {"0": "neu", "1": "hap", "2": "ang", "3": "sad"}, 400)
        self.assertGreater(len(calls), 0)
        self.assertGreater(float(np.mean(hap2)), 0.8)

    def test_separate_with_module_matches_mossformer2_feature_and_mask_shapes(self):
        import narration_separator as sep_mod

        seen_shapes = []

        def fake_infer(feats):
            seen_shapes.append(tuple(feats.shape))
            self.assertEqual(tuple(feats.shape), (1, 496, 180))
            return np.ones((1, 496, 961), dtype=np.float32)

        t = np.arange(2 * worker.SAMPLE_RATE, dtype=np.float32) / worker.SAMPLE_RATE
        samples = (0.2 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)
        cleaned = worker.separate_with_module(samples, sep_mod, fake_infer)
        self.assertEqual(seen_shapes, [(1, 496, 180)])
        self.assertEqual(cleaned.shape, samples.shape)
        self.assertTrue(np.isfinite(cleaned).all())
        self.assertGreater(float(np.max(np.abs(cleaned))), 0.05)

    def test_ov_gpu_selects_only_discrete_intel_and_falls_back_on_compile_error(self):
        import avatar_ov_gpu

        class FakeCore:
            def __init__(self, props, fail_gpu=False):
                self.available_devices = list(props.keys())
                self.props = props
                self.fail_gpu = fail_gpu
                self.calls = []

            def get_property(self, dev, key):
                return self.props[dev][key]

            def read_model(self, path):
                class FakeModel:
                    def __init__(self):
                        self.inputs = [type("In", (), {"any_name": "x"})()]
                        self.reshaped = None

                    def reshape(self, spec):
                        self.reshaped = spec

                return FakeModel()

            def compile_model(self, model, device, config):
                self.calls.append((device, dict(config)))
                if device != "CPU" and self.fail_gpu:
                    raise RuntimeError("driver error")
                return ("compiled", device)

        igpu_only = FakeCore({
            "CPU": {},
            "GPU.0": {"FULL_DEVICE_NAME": "Intel(R) UHD Graphics 750 (iGPU)", "DEVICE_TYPE": "Type.INTEGRATED"},
        })
        self.assertEqual(avatar_ov_gpu.select_device(igpu_only), "CPU")

        with_arc = FakeCore({
            "CPU": {},
            "GPU.0": {"FULL_DEVICE_NAME": "Intel(R) UHD Graphics 750 (iGPU)", "DEVICE_TYPE": "Type.INTEGRATED"},
            "GPU.1": {"FULL_DEVICE_NAME": "Intel(R) Arc(TM) B580 Graphics (dGPU)", "DEVICE_TYPE": "Type.DISCRETE"},
        })
        self.assertEqual(avatar_ov_gpu.select_device(with_arc), "GPU.1")
        self.assertEqual(avatar_ov_gpu.select_device(with_arc, force_cpu=True), "CPU")

        compiled, used_gpu = avatar_ov_gpu.compile_model(
            with_arc, "m.onnx", "GPU.1", gpu_precision="f32", cache_dir="/tmp/c", static_shape=[1, 48000]
        )
        self.assertTrue(used_gpu)
        self.assertEqual(compiled, ("compiled", "GPU.1"))
        self.assertEqual(with_arc.calls[0][1]["INFERENCE_PRECISION_HINT"], "f32")

        failing = FakeCore(with_arc.props, fail_gpu=True)
        compiled_fb, used_gpu_fb = avatar_ov_gpu.compile_model(failing, "m.onnx", "GPU.1", cpu_threads=4)
        self.assertFalse(used_gpu_fb)
        self.assertEqual(compiled_fb, ("compiled", "CPU"))
        self.assertEqual(failing.calls[-1][1]["INFERENCE_NUM_THREADS"], 4)

    def test_static_padded_ctc_and_ser_enforce_fixed_input_lengths(self):
        seen_ctc = []

        def fake_ctc(batch):
            seen_ctc.append(batch.shape)
            steps = batch.shape[1] // 320
            logits = np.full((steps, 32), -8.0, dtype=np.float32)
            logits[:, 0] = 6.0
            return logits

        samples = np.sin(np.linspace(0, 50, 2 * worker.SAMPLE_RATE, dtype=np.float32))
        worker.run_ctc_windows(samples, fake_ctc, SAMPLE_VOCAB, 200, fixed_samples=144000)
        self.assertEqual(seen_ctc, [(1, 144000)])

        seen_ser = []

        def fake_ser(batch):
            seen_ser.append(batch.shape)
            return np.array([0.0, 2.0, 0.0, 0.0], dtype=np.float32)

        worker.run_ser_windows(
            samples, np.ones(200, dtype=np.float32), fake_ser, {"0": "neu", "1": "hap"}, 200, fixed_samples=48000
        )
        self.assertTrue(seen_ser and all(shape == (1, 48000) for shape in seen_ser))

    def test_ov_cache_dir_rejects_symlinks_and_group_writable_dirs(self):
        import os
        import tempfile
        import avatar_ov_gpu

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ok_dir = avatar_ov_gpu.ov_cache_dir(root)
            self.assertEqual(ok_dir, str(root / "ov-cache"))
            os.chmod(root / "ov-cache", 0o775)
            self.assertIsNone(avatar_ov_gpu.ov_cache_dir(root))
            sym_parent = root / "link-parent"
            sym_parent.symlink_to(root)
            self.assertIsNone(avatar_ov_gpu.ov_cache_dir(sym_parent))


if __name__ == "__main__":
    unittest.main()
