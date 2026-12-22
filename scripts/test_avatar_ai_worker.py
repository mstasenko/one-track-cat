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
        from unittest.mock import patch
        import avatar_ov_gpu

        real_lstat = os.lstat

        def root_lstat(path):
            st = real_lstat(path)
            return os.stat_result((*st[:4], 0, *st[5:]))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ok_dir = avatar_ov_gpu.ov_cache_dir(root)
            self.assertEqual(ok_dir, str(root / "ov-cache"))
            os.chmod(root / "ov-cache", 0o775)
            self.assertIsNone(avatar_ov_gpu.ov_cache_dir(root))
            sym_parent = root / "link-parent"
            sym_parent.symlink_to(root)
            self.assertIsNone(avatar_ov_gpu.ov_cache_dir(sym_parent))

            root_base = root / "var-cache" / "one-track-cat" / "ov-cache"
            root_base.parent.parent.mkdir()
            with patch.object(avatar_ov_gpu.os, "geteuid", return_value=0):
                self.assertIsNone(avatar_ov_gpu.ov_cache_dir(root, root_cache_base=root_base))
            with patch.object(avatar_ov_gpu.os, "geteuid", return_value=0), \
                    patch.object(avatar_ov_gpu.os, "lstat", side_effect=root_lstat):
                root_dir = avatar_ov_gpu.ov_cache_dir(root, root_cache_base=root_base)
                self.assertEqual(root_dir, str(root_base / "avatar"))
                os.chmod(root_base.parent, 0o755)
                self.assertIsNone(avatar_ov_gpu.ov_cache_dir(root, root_cache_base=root_base))
                os.chmod(root_base.parent, 0o700)
                missing_base = root / "missing" / "one-track-cat" / "ov-cache"
                self.assertIsNone(avatar_ov_gpu.ov_cache_dir(root, root_cache_base=missing_base))

    def test_run_ctc_windows_caches_zero_input_logits_at_real_timestamps(self):
        calls = []

        def fake_ctc(batch):
            calls.append(batch.shape)
            steps = batch.shape[1] // 320
            logits = np.full((steps, 32), -8.0, dtype=np.float32)
            logits[:, 0] = 6.0
            logits[5, 0] = -8.0
            logits[5, SAMPLE_VOCAB["A"]] = 8.0
            return logits

        # 25 s of silence -> 4 CTC windows (3 full 9 s + 1 tail) -> only 1 GPU call for matching zero shape.
        samples = np.zeros(25 * worker.SAMPLE_RATE, dtype=np.float32)
        worker.run_ctc_windows(samples, fake_ctc, SAMPLE_VOCAB, 2500, fixed_samples=144000)
        self.assertEqual(calls, [(1, 144000)])

        # Varying tail shape caches separately while identical windows reuse.
        calls.clear()
        worker.run_ctc_windows(samples, fake_ctc, SAMPLE_VOCAB, 2500, fixed_samples=0)
        self.assertLessEqual(len(calls), 3)

    def test_separate_with_module_async_matches_sync_and_drains_on_error(self):
        import narration_separator as sep_mod

        t = np.arange(5 * worker.SAMPLE_RATE, dtype=np.float32) / worker.SAMPLE_RATE
        samples = (0.2 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)

        def sync_infer(feats):
            return np.full((1, 496, 961), 0.75, dtype=np.float32)

        expected = worker.separate_with_module(samples, sep_mod, sync_infer)

        state = {"pending": None, "waits": 0, "submits": 0}

        def submit(feats):
            self.assertIsNone(state["pending"])
            state["submits"] += 1
            state["pending"] = np.full((1, 496, 961), 0.75, dtype=np.float32)

        def wait():
            state["waits"] += 1
            out = state["pending"]
            state["pending"] = None
            return out

        actual = worker.separate_with_module(samples, sep_mod, sync_infer, submit=submit, wait=wait)
        np.testing.assert_allclose(actual, expected, atol=1e-6)
        self.assertEqual(state["submits"], state["waits"])
        self.assertGreater(state["submits"], 1)

        # Drain in-flight work cleanly when cancellation interrupts the loop.
        drained = {"waits": 0, "pending": False}

        def submit_cancel(feats):
            drained["pending"] = True
            worker.CANCELLED.set()

        def wait_cancel():
            drained["waits"] += 1
            drained["pending"] = False
            return np.full((1, 496, 961), 0.5, dtype=np.float32)

        try:
            with self.assertRaises(InterruptedError):
                worker.separate_with_module(samples, sep_mod, sync_infer, submit=submit_cancel, wait=wait_cancel)
        finally:
            worker.CANCELLED.clear()
        self.assertEqual(drained["waits"], 1)
        self.assertFalse(drained["pending"])

    def test_run_silero_vad_preallocated_buffers_preserve_state_and_no_aliasing(self):
        import sys
        import tempfile
        import types
        from unittest.mock import patch

        seen = []

        class FakeReq:
            def infer(self, inputs, share_outputs=False):
                self.assert_non_alias = inputs["state"]
                seen.append((inputs["input"].copy(), inputs["state"].copy(), share_outputs))
                nxt = np.full((2, 1, 128), float(len(seen)), dtype=np.float32)
                return {"prob": np.array([[0.25 * len(seen)]], dtype=np.float32), "state": nxt}

        class FakeCompiled:
            def output(self, idx):
                return "prob" if idx == 0 else "state"

            def create_infer_request(self):
                return FakeReq()

        fake_ov = types.SimpleNamespace(Core=lambda: types.SimpleNamespace(compile_model=lambda *a, **k: FakeCompiled()))
        with tempfile.TemporaryDirectory() as tmp:
            model_path = Path(tmp) / "vad.onnx"
            model_path.write_bytes(b"ok")
            samples = np.arange(700, dtype=np.float32) / 700.0
            with patch.dict(sys.modules, {"openvino": fake_ov}):
                vad = worker.run_silero_vad(samples, model_path, 10)
        self.assertEqual(len(seen), 2)
        self.assertTrue(all(flag for _, _, flag in seen))
        # Second chunk receives exact trailing 64 samples of chunk 0 and prior state 1.0.
        np.testing.assert_allclose(seen[1][0][0, :64], samples[512 - 64 : 512])
        np.testing.assert_allclose(seen[1][0][0, 64 : 64 + 188], samples[512:])
        np.testing.assert_allclose(seen[1][0][0, 64 + 188 :], 0.0)
        np.testing.assert_allclose(seen[1][1], 1.0)
        self.assertEqual(vad.shape, (10,))

    def test_preload_opencl_checks_usr_share_fallback_and_compile_batched_ladder(self):
        import os
        import tempfile
        from unittest.mock import patch
        import avatar_ov_gpu

        with tempfile.TemporaryDirectory() as tmp:
            share_icd = Path(tmp) / "intel.icd"
            share_icd.write_text("/usr/lib/intel-opencl/libigdrcl.so\n", encoding="utf-8")
            with patch.object(avatar_ov_gpu.sys, "platform", "linux"), \
                    patch.object(avatar_ov_gpu, "_SYSTEM_INTEL_ICDS", (str(Path(tmp) / "missing.icd"), str(share_icd))), \
                    patch.dict(os.environ, {}, clear=True), \
                    patch.object(avatar_ov_gpu.ctypes, "CDLL"):
                avatar_ov_gpu.preload_opencl()
                self.assertEqual(os.environ["OCL_ICD_VENDORS"], str(share_icd))
                self.assertEqual(os.environ["OCL_ICD_FILENAMES"], "/usr/lib/intel-opencl/libigdrcl.so")
                self.assertEqual(os.environ["CUDA_VISIBLE_DEVICES"], "")

        class FakeModel:
            def __init__(self):
                self.inputs = [type("In", (), {"any_name": "x"})()]
                self.reshaped = None

            def reshape(self, spec):
                self.reshaped = spec

        class LadderCore:
            def __init__(self, fail_until):
                self.fail_until = fail_until
                self.attempts = []

            def read_model(self, _path):
                return FakeModel()

            def compile_model(self, model, device, config):
                shape = model.reshaped["x"] if isinstance(model, FakeModel) and model.reshaped else None
                self.attempts.append((device, shape, config.get("CACHE_DIR")))
                if len(self.attempts) <= self.fail_until:
                    raise RuntimeError("compile failure")
                return ("ok", device, shape)

        # B8 fails -> B1 cached fails -> B1 uncached succeeds.
        c1 = LadderCore(fail_until=2)
        compiled, used_gpu, batch = avatar_ov_gpu.compile_batched_model(
            c1, "ser.onnx", "GPU.1", batched_shape=[8, 48000], single_shape=[1, 48000],
            gpu_precision="f16", cache_dir="/tmp/c"
        )
        self.assertTrue(used_gpu)
        self.assertEqual(batch, 1)
        self.assertEqual(c1.attempts, [
            ("GPU.1", [8, 48000], "/tmp/c"),
            ("GPU.1", [1, 48000], "/tmp/c"),
            ("GPU.1", [1, 48000], None),
        ])

        # All GPU attempts fail -> unreshaped variable-length CPU model (never GPU padded).
        c2 = LadderCore(fail_until=3)
        compiled, used_gpu, batch = avatar_ov_gpu.compile_batched_model(
            c2, "ser.onnx", "GPU.1", batched_shape=[8, 48000], single_shape=[1, 48000],
            gpu_precision="f16", cache_dir="/tmp/c"
        )
        self.assertFalse(used_gpu)
        self.assertEqual(batch, 0)
        self.assertEqual(c2.attempts[-1], ("CPU", None, None))
        self.assertEqual(compiled, ("ok", "CPU", None))

    def test_ser_batched_matches_single_window_and_skips_unvoiced(self):
        rng = np.random.default_rng(7)
        samples = rng.normal(0.0, 0.2, 13 * worker.SAMPLE_RATE).astype(np.float32)
        vad = np.ones(1300, dtype=np.float32)
        vad[300:600] = 0.0  # Mix voiced & unvoiced windows plus a partial batch tail.
        id2label = {"0": "neu", "1": "hap", "2": "ang", "3": "sad"}

        def score_row(row):
            mean = float(np.mean(row[:1000]))
            std = float(np.std(row))
            return np.array([mean, 1.5 + std, 0.2 - mean, -0.5 + mean * 2.0], dtype=np.float32)

        single = worker.run_ser_windows(samples, vad, lambda b: score_row(b[0]), id2label, 1300, fixed_samples=48000)

        batch_calls = []

        def fake_batch(batch):
            batch_calls.append(batch.shape)
            # Poison tail rows with extreme logits to prove tail outputs are ignored.
            out = np.full((batch.shape[0], 4), 100.0, dtype=np.float32)
            for idx in range(batch.shape[0]):
                if np.any(batch[idx]):
                    out[idx] = score_row(batch[idx])
            return out

        batched = worker.run_ser_windows(
            samples, vad, None, id2label, 1300, fixed_samples=48000, batch_size=8, infer_batch_fn=fake_batch
        )
        self.assertEqual(len(batch_calls), 2)
        self.assertTrue(all(shape == (8, 48000) for shape in batch_calls))
        for actual, expected in zip(batched, single):
            np.testing.assert_allclose(actual, expected, atol=1e-6)

        # 0 voiced windows produces exact zeros without invoking inference.
        zero_vad = np.zeros(1300, dtype=np.float32)
        zero_out = worker.run_ser_windows(
            samples, zero_vad, None, id2label, 1300, fixed_samples=48000, batch_size=8,
            infer_batch_fn=lambda _b: (_ for _ in ()).throw(AssertionError("must not infer")),
        )
        self.assertTrue(all(float(np.max(curve)) == 0.0 for curve in zero_out))

    def test_ctc_two_request_async_matches_sync_with_zero_cache_and_cancel_drain(self):
        # 48 s: cores [0..8] speech, [8..16] zero, [16..24] zero, [24..32] speech, [32..40] zero, [40..48] zero
        # accounting for ±0.5 s CTC context -> 2 speech + 1 cached zero = 3 GPU calls.
        t = np.arange(48 * worker.SAMPLE_RATE, dtype=np.float32) / worker.SAMPLE_RATE
        samples = np.zeros_like(t)
        samples[:6 * worker.SAMPLE_RATE] = 0.2 * np.sin(2.0 * np.pi * 210.0 * t[:6 * worker.SAMPLE_RATE])
        samples[25 * worker.SAMPLE_RATE : 31 * worker.SAMPLE_RATE] = 0.3 * np.sin(2.0 * np.pi * 310.0 * t[25 * worker.SAMPLE_RATE : 31 * worker.SAMPLE_RATE])

        def fake_logits(batch):
            steps = batch.shape[1] // 320
            logits = np.full((steps, 32), -8.0, dtype=np.float32)
            logits[:, 0] = 6.0
            if np.any(batch):
                idx = SAMPLE_VOCAB["A"] if float(np.max(np.abs(batch[:1000]))) > 0.1 else SAMPLE_VOCAB["O"]
                logits[10, 0] = -8.0
                logits[10, idx] = 8.0
                logits[11, 0] = -8.0
                logits[11, SAMPLE_VOCAB["|"]] = 8.0
            return logits

        sync_res = worker.run_ctc_windows(samples, fake_logits, SAMPLE_VOCAB, 4800, fixed_samples=144000)

        class FakeAsyncReq:
            def __init__(self):
                self.pending = None
                self.waits = 0
                self.calls = 0

            def start_async(self, inputs):
                self.calls += 1
                self.pending = fake_logits(inputs[0])[None, :, :]

            def wait(self):
                self.waits += 1
                if self.pending is None:
                    raise RuntimeError("double wait")

            def get_output_tensor(self, _idx):
                return type("Tensor", (), {"data": self.pending})()

        reqs = [FakeAsyncReq(), FakeAsyncReq()]
        async_res = worker.run_ctc_windows(
            samples, None, SAMPLE_VOCAB, 4800, fixed_samples=144000, async_requests=reqs
        )
        for i in range(4):
            np.testing.assert_allclose(async_res[i], sync_res[i], atol=1e-6)
        self.assertEqual(async_res[4], sync_res[4])
        # 2 speech windows + 1 cached zero shape = 3 total GPU submissions (not 6!).
        self.assertEqual(sum(r.calls for r in reqs), 3)
        self.assertEqual(sum(r.waits for r in reqs), 3)

        # Cancellation mid-loop drains in-flight requests cleanly.
        drained = {"waits": 0}

        class CancelReq:
            def start_async(self, _inputs):
                worker.CANCELLED.set()

            def wait(self):
                drained["waits"] += 1

            def get_output_tensor(self, _idx):
                return type("Tensor", (), {"data": np.zeros((1, 1, 32), dtype=np.float32)})()

        try:
            with self.assertRaises(InterruptedError):
                worker.run_ctc_windows(
                    samples, None, SAMPLE_VOCAB, 4800, fixed_samples=144000,
                    async_requests=[CancelReq(), CancelReq()]
                )
        finally:
            worker.CANCELLED.clear()
        self.assertEqual(drained["waits"], 1)


if __name__ == "__main__":
    unittest.main()
