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


if __name__ == "__main__":
    raise SystemExit(run_tests())
