"""Both Python workers end a failed request with the text of the real error (no models, GPU or downloads)."""
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import avatar_ai_worker
import narration_worker
from test_output import run_tests

FAKE_OPENVINO = SimpleNamespace(Core=lambda: SimpleNamespace(available_devices=()))


def run_worker(worker, argv, request):
    """Run the worker's request loop on one request followed by close; return its protocol lines."""
    protocol = io.StringIO()
    # The request loop runs until it reads "close"; stdin ends after it.
    stdin = SimpleNamespace(buffer=io.BytesIO(f"{json.dumps(request)}\n{json.dumps(dict(action='close'))}\n".encode()))
    try:
        with patch.object(worker, "PROTOCOL", protocol), patch.object(worker.sys, "stdin", stdin), \
                patch.object(worker.sys, "argv", argv), patch.dict(sys.modules, {"openvino": FAKE_OPENVINO}):
            worker.main()
    finally:
        worker.CANCELLED.clear()
    return [json.loads(line) for line in protocol.getvalue().splitlines()]


class WorkerErrorTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="otc-worker-errors-")
        self.addCleanup(directory.cleanup)
        self.directory = directory.name

    def test_narration_error_without_text_names_its_type(self):
        argv = ["narration_worker.py", "--pack", self.directory, "--ffmpeg", "ffmpeg", "--uid", "1000", "--gid", "1000", "--cpu"]
        # str(MemoryError()) == "", and for an empty error the client can only show a generic text.
        with patch.object(narration_worker, "synthesize", side_effect=MemoryError()):
            messages = run_worker(narration_worker, argv, dict(action="synthesize"))
        self.assertEqual(messages, [dict(ready=True, hardware="CPU"), dict(error="MemoryError")])

    def test_avatar_error_without_text_names_its_type(self):
        argv = ["avatar_ai_worker.py", "--pack", self.directory, "--models", self.directory, "--cpu"]
        with patch.object(avatar_ai_worker, "analyze_request", side_effect=MemoryError()):
            messages = run_worker(avatar_ai_worker, argv, dict(action="analyze"))
        self.assertEqual(messages, [dict(ready=True, hardware="CPU"), dict(error="MemoryError")])

    def test_error_text_is_kept_when_present(self):
        argv = ["avatar_ai_worker.py", "--pack", self.directory, "--models", self.directory, "--cpu"]
        messages = run_worker(avatar_ai_worker, argv, dict(action="unknown"))
        self.assertEqual(messages[-1], dict(error="Unsupported avatar AI action: unknown"))

    def test_avatar_emotion_recompile_failure_is_the_reported_error(self):
        models = Path(self.directory)
        for name in ("ctc/model_fp16.onnx", "ser/model_fp16.onnx"):
            (models / name).parent.mkdir(exist_ok=True)
            (models / name).write_bytes(b"")
        (models / "ctc/vocab.json").write_text("{}", encoding="utf-8")
        (models / "ser/config.json").write_text("{}", encoding="utf-8")
        frames = 1000
        curves = tuple([0.0] * frames for _ in range(4))
        gpu = avatar_ai_worker.avatar_ov_gpu
        # The batched emotion model returns one row for a full batch (the real shape error), then the single-window
        # recompile fails too: the user must see that failure.
        one_row = lambda _inputs: [avatar_ai_worker.np.zeros((1, 4), "float32")]
        with patch.dict(sys.modules, {"openvino": FAKE_OPENVINO}), patch.object(avatar_ai_worker, "progress"), \
                patch.object(avatar_ai_worker, "load_pcm_f32", return_value=avatar_ai_worker.np.zeros(frames * 160, "float32")), \
                patch.object(avatar_ai_worker, "run_silero_vad", return_value=avatar_ai_worker.np.ones(frames, "float32")), \
                patch.object(avatar_ai_worker.avatar_speaker, "track", return_value=None), \
                patch.object(avatar_ai_worker, "run_ctc_windows", return_value=(*curves, [])), \
                patch.object(gpu, "ov_cache_dir", return_value=None), \
                patch.object(gpu, "compile_batched_model", return_value=(one_row, True, 8)), \
                patch.object(gpu, "compile_model", side_effect=[(object(), False), RuntimeError("emotion recompile failed")]):
            with self.assertRaisesRegex(RuntimeError, "^emotion recompile failed$"):
                avatar_ai_worker.analyze_request(dict(audioPath=str(models / "audio.f32")), SimpleNamespace(models=models), "GPU.0")

    def test_avatar_separate_streaming_parity_and_silence(self):
        np = avatar_ai_worker.np
        mod = SimpleNamespace(
            CHUNK=600, STRIDE=300,
            features=lambda padded: padded.astype(np.float32),
            masked_audio=lambda padded_col, mask: padded_col * mask[:, None],
        )
        t = np.arange(800, dtype=np.float32) / 16000.0
        tone = (0.4 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)
        tone[250:450] = 0.0
        infer = lambda feats: np.full(feats.shape[0], 0.5, dtype=np.float32)
        sync_out = avatar_ai_worker.separate_with_module(tone, mod, infer)
        box = []

        def submit(feats):
            box.append(infer(feats))

        async_out = avatar_ai_worker.separate_with_module(tone, mod, infer, submit=submit, wait=lambda: box.pop(0))
        self.assertEqual(sync_out.shape, tone.shape)
        self.assertEqual(async_out.shape, tone.shape)
        np.testing.assert_allclose(sync_out, async_out, atol=1e-6)
        self.assertEqual(avatar_ai_worker.separate_with_module(np.zeros(0, dtype=np.float32), mod, infer).size, 0)
        called = []
        silent = avatar_ai_worker.separate_with_module(np.zeros(500, dtype=np.float32), mod, lambda f: (called.append(1), infer(f))[1])
        self.assertEqual(called, [])
        self.assertTrue(np.allclose(silent, 0.0))

    def test_avatar_load_pcm_f32_caps_samples_and_sanitizes_nan(self):
        np = avatar_ai_worker.np
        pcm_path = Path(self.directory) / "sample.f32"
        np.array([0.25, np.nan, np.inf, -np.inf, -0.5, 0.75], dtype="<f4").tofile(pcm_path)
        with patch.object(avatar_ai_worker, "MAX_AUDIO_SECONDS", 1), patch.object(avatar_ai_worker, "SAMPLE_RATE", 5):
            loaded = avatar_ai_worker.load_pcm_f32(pcm_path)
        self.assertEqual(loaded.shape, (5,))
        np.testing.assert_allclose(loaded, np.array([0.25, 0.0, 0.0, 0.0, -0.5], dtype=np.float32))

    def test_avatar_ctc_retires_cached_silent_windows_with_bounded_pending(self):
        np = avatar_ai_worker.np
        samples = np.zeros(16000 * 48, dtype=np.float32)  # 6 windows of silence
        calls = 0

        class FakeReq:
            def start_async(self, _inputs):
                nonlocal calls
                calls += 1

            def wait(self):
                pass

            def get_output_tensor(self, _idx):
                return SimpleNamespace(data=np.zeros((1, 4, 5), dtype=np.float32))

        with patch.object(avatar_ai_worker, "progress"):
            seal, open_c, spread, round_c, words = avatar_ai_worker.run_ctc_windows(
                samples, None, {"<pad>": 0, "|": 4}, 4800, 144000, async_requests=[FakeReq(), FakeReq()]
            )
        self.assertEqual(calls, 1)
        self.assertEqual(seal.shape, (4800,))
        self.assertEqual(words, [])

    def test_narration_audio_writer_kills_and_reaps_on_error(self):
        events = []

        class FakeStdin:
            def close(self):
                events.append("close")
                raise BrokenPipeError("pipe closed")

        class FakeProc:
            stdin = FakeStdin()

            def poll(self):
                return None

            def kill(self):
                events.append("kill")

            def wait(self):
                events.append("wait")
                return -9

        writer = object.__new__(narration_worker.AudioWriter)
        writer.process = FakeProc()
        with self.assertRaises(RuntimeError):
            with writer:
                raise RuntimeError("boom")
        self.assertEqual(events, ["kill", "close", "wait"])

    def test_narration_legacy_transcribe_zero_frame_audio(self):
        wav = Path(self.directory) / "empty.wav"
        narration_worker.sf.write(str(wav), narration_worker.np.zeros((0, 1), dtype=narration_worker.np.float32), 16000)
        args = SimpleNamespace(pack=Path(self.directory), models=Path(self.directory))
        with patch.object(narration_worker, "_configure_whisper", return_value=(object(), SimpleNamespace())), \
                patch.object(narration_worker, "progress"):
            words = narration_worker.transcribe(dict(input=str(wav), speechDetection=False), args, "CPU")
        self.assertEqual(words, [])

    def test_narration_voice_cache_and_state_reset(self):
        sys.modules["voxcpm2_tts_helper"] = SimpleNamespace()
        try:
            narration_worker._clear_voice_cache()
            self.assertNotIn("voxcpm2_tts_helper", sys.modules)
        finally:
            sys.modules.pop("voxcpm2_tts_helper", None)
        resets = []
        lm = lambda name: SimpleNamespace(reset_state=lambda: resets.append(name))
        narration_worker._reset_voice_model_state(SimpleNamespace(_base_lm=lm("base"), _residual_lm=lm("residual")))
        self.assertEqual(resets, ["base", "residual"])

    def test_narration_compile_fallback_clears_tracebacks_before_retry(self):
        cleared = []
        orig_clear = narration_worker.traceback.clear_frames
        attempts = []

        def fake_compile(device, cache):
            attempts.append((device, cache))
            if device != "CPU":
                raise RuntimeError(f"fail {device} {cache}")
            return "cpu-model"

        def spy_clear(tb):
            cleared.append(tb)
            return orig_clear(tb)

        with patch.object(narration_worker.traceback, "clear_frames", side_effect=spy_clear):
            model, used = narration_worker._compile_with_fallback(fake_compile, "GPU.0", "/tmp/cache")
        self.assertEqual((model, used), ("cpu-model", "CPU"))
        self.assertEqual(attempts, [("GPU.0", "/tmp/cache"), ("GPU.0", None), ("CPU", None)])
        self.assertEqual(len(cleared), 2)


if __name__ == "__main__":
    raise SystemExit(run_tests())
