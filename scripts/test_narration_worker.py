"""Voice-runtime CPU contracts: no models, network, authorization or GPU use."""
import argparse
import io
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import numpy as np
import scipy.signal  # Preload extensions before patch.dict restores sys.modules.
import soundfile as sf
import narration_worker as worker
from narration_voice import load_voxcpm_helper
from test_output import run_tests


class FakeVoiceModel:
    patch_size, decode_chunk_size = 1, 48000

    def encode_wav(self, wav_path, padding_mode="right"):
        return np.zeros((1, 1, 1), dtype=np.float32)


class NarrationWorkerTests(unittest.TestCase):
    def tearDown(self):
        worker.CANCELLED.clear()
        worker._clear_voice_cache()
        worker._clear_whisper_cache()
        worker._clear_rewrite_cache()

    def test_auto_recognition_clears_forced_language_and_never_translates(self):
        configurations = []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace(language="<|en|>")

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                configurations.append((generation_config.language, generation_config.task))
                return SimpleNamespace(words=[])

        with tempfile.TemporaryDirectory(prefix="otc-narration-auto-") as directory:
            source = Path(directory) / "audio.wav"
            sf.write(source, np.zeros(48000, np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), patch.object(worker, "progress"):
                for request in [dict(input=str(source), language="auto"), dict(input=str(source))]:
                    request["speechDetection"] = False
                    worker.transcribe(request, argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(configurations, [(None, "transcribe"), (None, "transcribe")])

    def test_auto_recognition_locks_language_after_substantial_crop(self):
        configurations = []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.calls = 0
                self.config = SimpleNamespace(language="<|en|>", lang_to_id={"<|de|>": 1})

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                configurations.append(generation_config.language)
                if self.calls == 0:
                    words = [SimpleNamespace(start_ts=index, end_ts=index + 0.5, word=f"word-{index}")
                             for index in range(4)]
                    result = SimpleNamespace(words=words, language="ru")
                else:
                    result = SimpleNamespace(words=[], language="en")
                self.calls += 1
                return result

        with tempfile.TemporaryDirectory(prefix="otc-narration-language-lock-") as directory:
            source = Path(directory) / "audio.wav"
            sf.write(source, np.zeros(35 * 48000, np.float32), 48000)
            fake = SimpleNamespace(WhisperPipeline=Whisper)
            with patch.dict("sys.modules", openvino_genai=fake), patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(source), language="auto", speechDetection=False),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(configurations, [None, "<|ru|>"])

    def test_auto_language_lock_validates_detected_language_and_words(self):
        words = [SimpleNamespace(start_ts=index, end_ts=index + 0.5, word=f"word-{index}")
                 for index in range(4)]
        config = SimpleNamespace(language=None, lang_to_id={"<|de|>": 1})
        worker._maybe_lock_auto_language(config, "auto", SimpleNamespace(words=words, language="de"), 5)
        self.assertEqual(config.language, "<|de|>")

        for result in [SimpleNamespace(words=words, language="xx"), SimpleNamespace(words=words),
                        SimpleNamespace(words=words[:3], language="ru")]:
            config = SimpleNamespace(language=None, lang_to_id={"<|de|>": 1})
            worker._maybe_lock_auto_language(config, "auto", result, 5)
            self.assertIsNone(config.language)

        config = SimpleNamespace(language=None, lang_to_id={"<|de|>": 1})
        worker._maybe_lock_auto_language(config, "auto", SimpleNamespace(words=words, language="ru"), 4.99)
        self.assertIsNone(config.language)

    def test_rewrite_enables_native_json_constrained_decoding(self):
        generated_configs = []
        created = []

        class GenerationConfig:
            pass

        class StructuredOutputConfig:
            def __init__(self, **kwargs):
                self.json_schema = kwargs["json_schema"]

        class Pipeline:
            def __init__(self, *args, **kwargs):
                created.append((args, kwargs))
                self.tokenizer = SimpleNamespace(apply_chat_template=lambda messages, add_generation_prompt, **extra: "prompt")

            def get_tokenizer(self):
                return self.tokenizer

            def generate(self, prompt, generation_config):
                generated_configs.append(generation_config)
                return SimpleNamespace(texts=['{"segments":[]}'])

        fake = SimpleNamespace(GenerationConfig=GenerationConfig, StructuredOutputConfig=StructuredOutputConfig,
                               VLMPipeline=Pipeline)
        with patch.dict("sys.modules", openvino_genai=fake), patch.object(worker, "progress"):
            result = worker.rewrite(dict(batches=[[{"role": "user", "content": "{}"}]]),
                                    argparse.Namespace(pack=Path("pack")), "CPU", reuse_cache=True)
            result2 = worker.rewrite(dict(batches=[[{"role": "user", "content": "{}"}]]),
                                     argparse.Namespace(pack=Path("pack")), "CPU", reuse_cache=True)
            worker._clear_rewrite_cache()
            worker.rewrite(dict(batches=[[{"role": "user", "content": "{}"}]]),
                           argparse.Namespace(pack=Path("pack")), "CPU", reuse_cache=True)
        self.assertEqual(result, ['{"segments":[]}'])
        self.assertEqual(result2, ['{"segments":[]}'])
        self.assertEqual(len(created), 2)
        self.assertEqual(generated_configs[0].structured_output_config.json_schema, '{"type":"object"}')

    def test_vad_input_uses_voice_path_for_detection_but_original_for_whisper(self):
        detected_paths, decoded_means = [], []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                decoded_means.append(float(np.mean(samples)))
                return SimpleNamespace(words=[])

        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-input-") as directory:
            original = Path(directory) / "original.wav"
            voice = Path(directory) / "voice.wav"
            sf.write(original, np.full(4 * 48000, 0.8, np.float32), 48000)
            sf.write(voice, np.full(4 * 48000, 0.2, np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "_detect_speech_regions",
                                 side_effect=lambda path, args, threshold: (detected_paths.append(path),
                                                                            [{"start": 1, "end": 2}])[1]), \
                    patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(original), vadInput=str(voice), language="ru"),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(detected_paths, [str(voice)])
        self.assertAlmostEqual(decoded_means[0], 0.8, places=3)

    def test_vad_input_defaults_to_original_for_detection_and_whisper(self):
        detected_paths, decoded_means = [], []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                decoded_means.append(float(np.mean(samples)))
                return SimpleNamespace(words=[])

        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-default-") as directory:
            original = Path(directory) / "original.wav"
            sf.write(original, np.full(4 * 48000, 0.8, np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "_detect_speech_regions",
                                 side_effect=lambda path, args, threshold: (detected_paths.append(path),
                                                                            [{"start": 1, "end": 2}])[1]), \
                    patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(original), language="ru"),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(detected_paths, [str(original)])
        self.assertAlmostEqual(decoded_means[0], 0.8, places=3)

    def test_vad_input_rejects_duration_mismatch_before_detection(self):
        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-duration-") as directory:
            original = Path(directory) / "original.wav"
            voice = Path(directory) / "voice.wav"
            sf.write(original, np.zeros(4 * 48000, np.float32), 48000)
            sf.write(voice, np.zeros(3 * 48000, np.float32), 48000)
            with patch.object(worker, "_detect_speech_regions") as detect:
                with self.assertRaisesRegex(ValueError, "vadInput duration mismatch"):
                    worker.transcribe(dict(input=str(original), vadInput=str(voice)),
                                      argparse.Namespace(pack=Path("pack")), "CPU")
                detect.assert_not_called()

    def test_vad_input_rejects_invalid_field_before_detection(self):
        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-invalid-") as directory:
            original = Path(directory) / "original.wav"
            sf.write(original, np.zeros(4 * 48000, np.float32), 48000)
            with patch.object(worker, "_detect_speech_regions") as detect:
                for value in ("", "   ", None, 17):
                    with self.assertRaisesRegex(ValueError, "vadInput"):
                        worker.transcribe(dict(input=str(original), vadInput=value),
                                          argparse.Namespace(pack=Path("pack")), "CPU")
                detect.assert_not_called()

    def test_vad_input_is_rejected_when_detection_is_disabled(self):
        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-disabled-") as directory:
            original = Path(directory) / "original.wav"
            sf.write(original, np.zeros(4 * 48000, np.float32), 48000)
            with patch.object(worker, "_detect_speech_regions") as detect:
                with self.assertRaisesRegex(ValueError, "vadInput requires speechDetection"):
                    worker.transcribe(dict(input=str(original), vadInput=str(original), speechDetection=False),
                                      argparse.Namespace(pack=Path("pack")), "CPU")
                detect.assert_not_called()

    def test_vad_threshold_options_are_bounded_even_when_detection_is_off(self):
        thresholds = []

        class VAD:
            def __init__(self, model_path, **kwargs):
                thresholds.append((kwargs["threshold"], kwargs["negative_threshold"]))

            def feed(self, samples, start, cancelled=None):
                return []

            def finish(self, end):
                return []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                return SimpleNamespace(words=[])

        with tempfile.TemporaryDirectory(prefix="otc-narration-threshold-") as directory:
            source = Path(directory) / "audio.wav"
            sf.write(source, np.zeros(48000, np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "StreamVAD", VAD), patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(source), vadThreshold=0.7),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
                worker.transcribe(dict(input=str(source), speechDetection=False, vadThreshold=0.35),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
                for value in (0.1, 0.6, "0.5", True):
                    with self.assertRaisesRegex(ValueError, "vadThreshold"):
                        worker.transcribe(dict(input=str(source), speechDetection=False, vadThreshold=value),
                                          argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertAlmostEqual(thresholds[0][0], 0.7)
        self.assertAlmostEqual(thresholds[0][1], 0.55)

    def test_long_transcription_is_chunked_without_duplicate_boundary_words(self):
        captures = []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.calls = 0
                self.configuration = SimpleNamespace()
                self.kwargs = kwargs
                self.assert_word_timestamps = kwargs["word_timestamps"]

            def get_generation_config(self):
                return self.configuration

            def generate(self, audio, **kwargs):
                captures.append((len(audio), kwargs["generation_config"].language, self.assert_word_timestamps))
                words = [(27.4, 28.0, "first"), ("bad", 28.5, "malformed"),
                         (29.1, 29.7, "boundary")] if self.calls == 0 else [
                    (0.2, 0.7, "first"), (1.1, np.nan, "nonfinite"),
                    (1.1, 1.7, "boundary"), (4, 6.9, "last")]
                self.calls += 1
                return SimpleNamespace(words=[SimpleNamespace(start_ts=start, end_ts=end, word=text) for start, end, text in words])

        with tempfile.TemporaryDirectory(prefix="otc-narration-asr-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((35 * 48000, 2), np.float32), 48000)
            fake = SimpleNamespace(WhisperPipeline=Whisper)
            with patch.dict("sys.modules", openvino_genai=fake), patch.object(worker, "progress"):
                words = worker.transcribe(dict(input=str(source), language="ru", speechDetection=False),
                                          argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual([word["text"] for word in words], ["first", "boundary", "last"])
        self.assertAlmostEqual(words[1]["start"], 29.1)
        self.assertEqual(captures, [(30 * 16000, "<|ru|>", True), (7 * 16000, "<|ru|>", True)])

    def test_vad_crop_preserves_quiet_context_and_keeps_far_noise_out_of_decode(self):
        captures = []

        class VAD:
            def __init__(self, model_path, **kwargs):
                captures.append(("model", model_path))

            def feed(self, samples, start, cancelled=None):
                captures.append(("block", len(samples), start))
                return []

            def finish(self, end):
                return [SimpleNamespace(start=5.5, end=6.5)]

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                captures.append(("crop", len(samples)))
                return SimpleNamespace(words=[
                    SimpleNamespace(start_ts=0.0, end_ts=0.1, word="tool-noise-before"),
                    SimpleNamespace(start_ts=0.3, end_ts=0.7, word="real"),
                    SimpleNamespace(start_ts=1.31, end_ts=1.4, word="tool-noise-after"),
                ])

        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((12 * 48000, 2), np.float32), 48000)
            fake = SimpleNamespace(WhisperPipeline=Whisper)
            with patch.dict("sys.modules", openvino_genai=fake), patch.object(worker, "StreamVAD", VAD), \
                    patch.object(worker, "progress"):
                words = worker.transcribe(dict(input=str(source), language="ru"),
                                          argparse.Namespace(pack=Path("pack"), models=Path("models")), "CPU")
        self.assertEqual([word["text"] for word in words],
                         ["tool-noise-before", "real", "tool-noise-after"])
        self.assertAlmostEqual(words[0]["start"], 5.0)
        self.assertAlmostEqual(words[1]["start"], 5.3)
        self.assertAlmostEqual(words[1]["end"], 5.7)
        self.assertEqual(max(item[1] for item in captures if item[0] == "block"), 12 * 16000)
        self.assertEqual(sum(item[0] == "crop" for item in captures), 1)

    def test_vad_rejects_out_of_crop_words_and_owns_boundary_by_core_midpoint(self):
        words, seen = [], set()
        result = SimpleNamespace(words=[
            SimpleNamespace(start_ts=-0.1, end_ts=0.2, word="before"),
            SimpleNamespace(start_ts="not-a-time", end_ts=0.2, word="malformed"),
            SimpleNamespace(start_ts=np.nan, end_ts=0.2, word="nonfinite"),
            SimpleNamespace(start_ts=4.9, end_ts=5.2, word="boundary"),
            SimpleNamespace(start_ts=5.9, end_ts=6.2, word="after"),
            SimpleNamespace(start_ts=1.0, end_ts=1.2, word="inside"),
        ])
        worker._append_result_words(result, 0, 6, 20, (0, 5), words, seen)
        result2 = SimpleNamespace(words=[
            SimpleNamespace(start_ts=0.08, end_ts=0.38, word="boundary"),
        ])
        worker._append_result_words(result2, 4.85, 5.3, 20, (5, 10), words, seen)
        self.assertEqual([word["text"] for word in words], ["inside", "boundary"])
        self.assertAlmostEqual(words[-1]["start"], 4.93)
        self.assertAlmostEqual(words[-1]["end"], 5.23)

    def test_vad_detection_cancellation_stops_before_next_block(self):
        class VAD:
            def __init__(self, model_path, **kwargs):
                pass

            def feed(self, samples, start, cancelled=None):
                worker.CANCELLED.set()
                return []

            def finish(self, end):
                return []

        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-cancel-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((61 * 48000, 2), np.float32), 48000)
            with patch.object(worker, "StreamVAD", VAD), patch.object(worker, "progress") as progress:
                with self.assertRaises(InterruptedError):
                    worker.transcribe(dict(input=str(source)), argparse.Namespace(pack=Path("pack")), "CPU")
                self.assertGreaterEqual(progress.call_count, 1)

    def test_vad_and_whisper_work_are_bounded_to_thirty_seconds(self):
        blocks, crops = [], []

        class VAD:
            def __init__(self, model_path, **kwargs):
                pass

            def feed(self, samples, start, cancelled=None):
                blocks.append((len(samples), start))
                return []

            def finish(self, end):
                return [SimpleNamespace(start=1, end=2), SimpleNamespace(start=35, end=36)]

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                crops.append(len(samples))
                return SimpleNamespace(words=[])

        with tempfile.TemporaryDirectory(prefix="otc-narration-vad-memory-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((61 * 48000, 2), np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "StreamVAD", VAD), patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(source)), argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertLessEqual(max(length for length, _ in blocks), 30 * 16000)
        self.assertLessEqual(max(crops), 30 * 16000)

    def test_whisper_packs_short_regions_with_exact_offsets_and_gap_rejection(self):
        calls = []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                calls.append(len(samples))
                # Packed: [0..4] + 0.5s gap + [4.5..7.5] + 0.5s gap + [8..11]
                # Original regions: [1..5], [10..13], [12.5..15.5] (overlap between 1 and 2!)
                if len(calls) == 1:
                    return SimpleNamespace(words=[
                        SimpleNamespace(start_ts=0.5, end_ts=1.0, word="first"),
                        SimpleNamespace(start_ts=3.8, end_ts=4.1, word="graze"),
                        SimpleNamespace(start_ts=4.1, end_ts=4.4, word="gap-hallucination"),
                        SimpleNamespace(start_ts=6.9, end_ts=7.4, word="owned-by-reg2"),
                        SimpleNamespace(start_ts=8.1, end_ts=8.7, word="owned-by-reg2"),
                        SimpleNamespace(start_ts=9.0, end_ts=9.6, word="third"),
                    ])
                return SimpleNamespace(words=[SimpleNamespace(start_ts=0.2, end_ts=0.8, word="tail")])

        regions = [
            {"start": 1.0, "end": 5.0, "speech": [(1.5, 4.5)]},
            {"start": 10.0, "end": 13.0, "speech": [(10.5, 12.6)]},
            {"start": 12.5, "end": 15.5, "speech": [(12.6, 15.0)]},
            {"start": 20.0, "end": 40.0, "speech": [(20.5, 39.5)]},
        ]
        with tempfile.TemporaryDirectory(prefix="otc-narration-pack-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((42 * 48000, 1), np.float32), 48000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "_detect_speech_regions", return_value=regions), \
                    patch.object(worker, "progress"):
                words = worker.transcribe(dict(input=str(source), language="en"),
                                          argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0], 11 * 16000)
        self.assertEqual(calls[1], 20 * 16000)
        self.assertTrue(all(length <= 30 * 16000 for length in calls))
        self.assertEqual([w["text"] for w in words], ["first", "graze", "owned-by-reg2", "third", "tail"])
        self.assertAlmostEqual(words[0]["start"], 1.5, places=4)
        self.assertAlmostEqual(words[0]["end"], 2.0, places=4)
        self.assertAlmostEqual(words[1]["start"], 4.8, places=4)
        self.assertAlmostEqual(words[1]["end"], 5.0, places=4)
        self.assertAlmostEqual(words[2]["start"], 12.6, places=4)
        self.assertAlmostEqual(words[2]["end"], 13.2, places=4)
        self.assertAlmostEqual(words[3]["start"], 13.5, places=4)
        self.assertAlmostEqual(words[4]["start"], 20.2, places=4)

    def test_whisper_packing_splits_when_sample_rounding_exceeds_thirty_seconds(self):
        calls = []

        class Whisper:
            def __init__(self, *args, **kwargs):
                self.config = SimpleNamespace()

            def get_generation_config(self):
                return self.config

            def generate(self, samples, generation_config):
                calls.append(len(samples))
                return SimpleNamespace(words=[])

        regions = [
            {"start": 0.0, "end": 14.75, "speech": [(0.5, 14.25)]},
            {"start": 20.0, "end": 34.75, "speech": [(20.5, 34.25)]},
        ]
        # Force each crop to return 14.75s + 1 sample so concatenation would exceed 30s * 16000.
        extra_crop = (np.zeros(round(14.75 * 16000) + 1, dtype=np.float32), 0.0)
        with tempfile.TemporaryDirectory(prefix="otc-narration-pack-round-") as directory:
            source = Path(directory) / "input.wav"
            sf.write(source, np.zeros((35 * 16000, 1), np.float32), 16000)
            with patch.dict("sys.modules", openvino_genai=SimpleNamespace(WhisperPipeline=Whisper)), \
                    patch.object(worker, "_detect_speech_regions", return_value=regions), \
                    patch.object(worker, "_read_crop", return_value=extra_crop), \
                    patch.object(worker, "progress"):
                worker.transcribe(dict(input=str(source), language="en"),
                                  argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(length <= 30 * 16000 for length in calls))

    def test_outer_padding_is_trimmed_but_internal_pauses_are_preserved(self):
        rate = 48000
        tone = (0.1 * np.sin(np.arange(rate // 4) * 2 * np.pi * 440 / rate)).astype(np.float32)
        audio = np.concatenate([np.zeros(int(rate * 0.3)), tone, np.zeros(int(rate * 0.3)), tone, np.zeros(int(rate * 0.4))])
        with tempfile.TemporaryDirectory(prefix="otc-voice-padding-") as directory:
            path = Path(directory) / "speech.wav"
            sf.write(path, audio, rate, subtype="FLOAT")
            args = SimpleNamespace(ffmpeg=str(Path(__file__).resolve().parent.parent / "node_modules/ffmpeg-static/ffmpeg"),
                                   uid=worker.os.getuid(), gid=worker.os.getgid())
            frames = worker.trim_generated_voice(path, args)
            result, actual_rate = sf.read(path)
            self.assertEqual(actual_rate, rate)
            self.assertEqual(len(result), frames)
            self.assertGreater(frames / rate, 0.8)
            self.assertLess(frames / rate, 1.02)
            active = np.flatnonzero(np.abs(result) > 0.001)
            self.assertGreater(float(np.max(np.diff(active))) / rate, 0.29)
            self.assertEqual(list(Path(directory).glob("*.trim.wav")), [])
            sf.write(path, np.zeros(rate), rate, subtype="FLOAT")
            with self.assertRaisesRegex(ValueError, "only silence"):
                worker.trim_generated_voice(path, args)

    def test_cached_utterances_do_not_even_load_the_voice_model(self):
        with tempfile.TemporaryDirectory(prefix="otc-narration-reuse-") as directory:
            output = Path(directory) / "utterance.wav"
            sf.write(output, np.zeros(48000, np.float32), 48000)
            with patch.object(worker, "load_voxcpm_helper", side_effect=AssertionError("Model should not load")), patch.object(worker, "progress"):
                durations = worker.synthesize(dict(phrases=[dict(text="Wait.", output=str(output))]), argparse.Namespace(pack=Path("pack")), "CPU")
            self.assertEqual(durations, [1])

    def test_cancellation_stops_between_finite_inferences(self):
        worker.CANCELLED.set()
        with self.assertRaises(InterruptedError):
            worker.progress("Transcribing", 0.5)

    def test_shared_reference_is_encoded_once_per_padding_mode(self):
        encode_calls = []

        class Model(FakeVoiceModel):
            def encode_wav(self, wav_path, padding_mode="right"):
                encode_calls.append((wav_path, padding_mode))
                return np.zeros((1, 1, 1), dtype=np.float32)

            def generate_streaming(self, text, **kwargs):
                self.encode_wav(kwargs["reference_wav_path"], "right")
                if "prompt_wav_path" in kwargs:
                    self.encode_wav(kwargs["prompt_wav_path"], "left")
                yield np.zeros(48000, np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-narration-shared-reference-") as directory:
            phrases = [dict(text="First.", reference="shared.wav", referenceText="Original.",
                            output=str(Path(directory) / "first.wav")),
                       dict(text="Second.", reference="shared.wav", referenceText="Original.",
                            output=str(Path(directory) / "second.wav"))]
            constructor = unittest.mock.Mock(return_value=Model())
            with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=constructor)), \
                    patch.object(worker, "AudioWriter"), patch.object(worker.os, "replace"), patch.object(worker, "progress"), \
                    patch.object(worker.sf, "info", return_value=SimpleNamespace(frames=48000, samplerate=48000)):
                self.assertEqual(worker.synthesize(dict(phrases=phrases), argparse.Namespace(pack=Path("pack")), "CPU"), [1, 1])
        self.assertEqual(encode_calls, [("shared.wav", "right"), ("shared.wav", "left")])

    def test_each_phrase_uses_its_own_original_audio_for_both_cloning_inputs(self):
        calls = []

        class Model(FakeVoiceModel):

            def generate_streaming(self, text, **kwargs):
                calls.append((text, kwargs))
                yield np.zeros(48000, np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-narration-emotion-") as directory:
            phrases = [dict(text="That's amazing!", reference="excited.wav", referenceText="Wow, that's amazing!", output=str(Path(directory) / "first.wav")),
                       dict(text="Please wait.", reference="calm.wav", referenceText="Uh, please wait.", output=str(Path(directory) / "second.wav"))]
            constructor = unittest.mock.Mock(return_value=Model())
            with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=constructor)), \
                    patch.object(worker, "AudioWriter"), patch.object(worker.os, "replace"), patch.object(worker, "progress"), \
                    patch.object(worker.sf, "info", return_value=SimpleNamespace(frames=48000, samplerate=48000)):
                durations = worker.synthesize(dict(phrases=phrases), argparse.Namespace(pack=Path("pack")), "CPU")
        self.assertEqual(durations, [1, 1])
        constructor.assert_called_once()
        for phrase, (text, kwargs) in zip(phrases, calls):
            self.assertEqual(text, phrase["text"])
            self.assertEqual(kwargs["reference_wav_path"], phrase["reference"])
            self.assertEqual(kwargs["prompt_wav_path"], phrase["reference"])
            self.assertEqual(kwargs["prompt_text"], phrase["referenceText"] + " ")
            self.assertEqual(kwargs["streaming_prefix_len"], 6)

    def test_delivery_styles_retain_speaker_reference_without_continuation(self):
        calls = []

        class Model(FakeVoiceModel):

            def generate_streaming(self, text, **kwargs):
                calls.append((text, kwargs))
                yield np.zeros(48000, np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-narration-style-") as directory:
            style_prompts = {
                "conversational": "natural conversational narration, relaxed pacing and gently varied intonation",
                "cosy": "warm, cosy, gentle and reassuring tone",
                "calm": "calm, relaxed and steady delivery",
                "professional": "clear, confident professional narration",
                "energetic": "lively, enthusiastic and energetic delivery",
            }
            for style, prompt in style_prompts.items():
                phrase = dict(text="Please wait.", reference="original-speaker.wav", referenceText="Please wait.", output=str(Path(directory) / f"{style}.wav"))
                with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=lambda *args, **kwargs: Model())), \
                        patch.object(worker, "AudioWriter"), patch.object(worker.os, "replace"), patch.object(worker, "progress"), \
                        patch.object(worker.sf, "info", return_value=SimpleNamespace(frames=48000, samplerate=48000)):
                    worker.synthesize(dict(voiceStyle=style, phrases=[phrase]), argparse.Namespace(pack=Path("pack")), "CPU")
                text, kwargs = calls[-1]
                self.assertEqual(text, f"({prompt})Please wait.")
                self.assertEqual(kwargs["reference_wav_path"], "original-speaker.wav")
                self.assertNotIn("prompt_wav_path", kwargs)
                self.assertNotIn("prompt_text", kwargs)
                self.assertEqual(kwargs["streaming_prefix_len"], 6)
            with self.assertRaisesRegex(ValueError, "voice style"):
                worker.synthesize(dict(voiceStyle="unknown", phrases=[]), argparse.Namespace(pack=Path("pack")), "CPU")

    def test_long_sentences_stream_and_publish_only_after_completion(self):
        calls = []

        class Model(FakeVoiceModel):
            def generate_streaming(self, *args, **kwargs):
                calls.append(kwargs)
                for _ in range(30):
                    yield np.zeros(48000, np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-narration-stream-") as directory:
            output = Path(directory) / "sentence.wav"
            phrase = dict(text="Long sentence.", reference="reference.wav", referenceText="Original.", output=str(output))
            model = unittest.mock.Mock(return_value=Model())
            with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=model)), \
                    patch.object(worker, "AudioWriter") as writer, patch.object(worker.os, "replace") as publish, patch.object(worker, "progress"), \
                    patch.object(worker.sf, "info", return_value=SimpleNamespace(frames=30 * 48000, samplerate=48000)):
                args = argparse.Namespace(pack=Path("runtime"), models=Path("models"))
                self.assertEqual(worker.synthesize(dict(phrases=[phrase]), args, "CPU"), [30])
                self.assertEqual(writer.return_value.__enter__.return_value.write.call_count, 30)
                model.assert_called_once_with("models/voice", device="CPU")
                publish.assert_called_once()
                self.assertEqual(publish.call_args.args[1], output)
        self.assertEqual(calls, [dict(reference_wav_path="reference.wav", prompt_wav_path="reference.wav",
                                     prompt_text="Original. ", inference_timesteps=10, max_len=1125,
                                     streaming_prefix_len=6, streaming_block_len=16)])

    def test_cancelled_stream_does_not_publish_partial_audio(self):
        class Model(FakeVoiceModel):
            def generate_streaming(self, *args, **kwargs):
                yield np.zeros(48000, np.float32)
                worker.CANCELLED.set()
                yield np.zeros(48000, np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-narration-cancel-") as directory:
            phrase = dict(text="Wait.", reference="reference.wav", referenceText="Wait.", output=str(Path(directory) / "sentence.wav"))
            with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=lambda *args, **kwargs: Model())), \
                    patch.object(worker, "AudioWriter"), patch.object(worker.os, "replace") as publish, patch.object(worker, "progress"):
                with self.assertRaises(InterruptedError):
                    worker.synthesize(dict(phrases=[phrase]), argparse.Namespace(pack=Path("pack")), "CPU")
                publish.assert_not_called()

    def test_privileged_audio_writer_drops_identity_before_opening_output(self):
        sink = io.BytesIO()
        process = SimpleNamespace(stdin=sink, wait=lambda: 0)
        args = argparse.Namespace(uid=1234, gid=5678, ffmpeg="/ffmpeg")
        with patch.object(worker.os, "geteuid", return_value=0), patch.object(worker.subprocess, "Popen", return_value=process) as spawn:
            writer = worker.AudioWriter("/private/output.wav", 2, args)
            writer.write(np.array([[0.1, 0.2]], dtype=np.float32))
            self.assertEqual(len(sink.getvalue()), 8)
            with self.assertRaises(ValueError):
                writer.write(np.array([np.nan]))
            writer.__exit__(None, None, None)
        self.assertEqual(spawn.call_args.kwargs["user"], 1234)
        self.assertEqual(spawn.call_args.kwargs["group"], 5678)
        self.assertEqual(spawn.call_args.kwargs["extra_groups"], [])
        self.assertEqual(spawn.call_args.kwargs["umask"], 0o077)

    def test_adapter_is_hash_checked_before_any_execution(self):
        with tempfile.TemporaryDirectory(prefix="otc-narration-helper-") as directory:
            path = Path(directory) / "helper.py"
            path.write_text("raise RuntimeError('must not execute')")
            with self.assertRaisesRegex(ValueError, "reviewed upstream"):
                load_voxcpm_helper(path)

    def test_selects_qualified_intel_discrete_gpus_and_prefers_b580(self):
        class FakeCore:
            def __init__(self, info):
                self.info = info
                self.available_devices = list(info.keys())

            def get_property(self, name, prop):
                entry = self.info[name]
                if isinstance(entry, Exception):
                    raise entry
                return entry[prop]

        a770 = {"FULL_DEVICE_NAME": "Intel(R) Arc(TM) A770 Graphics", "DEVICE_TYPE": "Type.DISCRETE"}
        b580 = {"FULL_DEVICE_NAME": "Intel(R) Arc(TM) B580 Graphics", "DEVICE_TYPE": "Type.DISCRETE"}
        igpu = {"FULL_DEVICE_NAME": "Intel(R) UHD Graphics 750", "DEVICE_TYPE": "Type.INTEGRATED"}
        self.assertEqual(worker._select_intel_discrete_device(FakeCore({"GPU.0": a770, "CPU": {}})), "GPU.0")
        self.assertEqual(worker._select_intel_discrete_device(FakeCore({"GPU.0": a770, "GPU.1": b580})), "GPU.1")
        self.assertEqual(worker._select_intel_discrete_device(FakeCore({"GPU.0": igpu})), "CPU")
        self.assertEqual(worker._select_intel_discrete_device(FakeCore({"GPU.0": RuntimeError("bad")})), "CPU")
        self.assertEqual(worker._select_intel_discrete_device(FakeCore({"GPU.0": b580}), force_cpu=True), "CPU")

    def test_ov_cache_dir_and_gpu_fallback_safety(self):
        real_lstat = worker.os.lstat

        def root_lstat(path):
            st = real_lstat(path)
            return worker.os.stat_result((*st[:4], 0, *st[5:]))

        with tempfile.TemporaryDirectory(prefix="otc-narration-cache-") as directory:
            root = Path(directory)
            root_base = root / "var-cache" / "one-track-cat" / "ov-cache"
            root_base.parent.parent.mkdir()
            # Real euid=0 on user-owned temp dirs fails closed (UID mismatch).
            with patch.object(worker.os, "geteuid", return_value=0):
                self.assertIsNone(worker._ov_cache_dir(root, "separator", root_cache_base=root_base))
            # Root-owned private 0700 hierarchy succeeds under dedicated root_cache_base.
            with patch.object(worker.os, "geteuid", return_value=0), \
                    patch.object(worker.os, "lstat", side_effect=root_lstat):
                root_cache = worker._ov_cache_dir(root, "separator", root_cache_base=root_base)
                self.assertEqual(root_cache, str(root_base / "separator"))
                self.assertTrue(Path(root_cache).is_dir())
                # Bad group/other permissions on any component fail closed.
                worker.os.chmod(root_base.parent, 0o755)
                self.assertIsNone(worker._ov_cache_dir(root, "separator", root_cache_base=root_base))
                worker.os.chmod(root_base.parent, 0o700)
                worker.os.chmod(root_base / "separator", 0o750)
                self.assertIsNone(worker._ov_cache_dir(root, "separator", root_cache_base=root_base))
                # Missing parent / symlink component fails closed.
                missing_base = root / "missing" / "one-track-cat" / "ov-cache"
                self.assertIsNone(worker._ov_cache_dir(root, "separator", root_cache_base=missing_base))
                sym_base = root / "sym-var" / "one-track-cat" / "ov-cache"
                sym_base.parent.parent.symlink_to(root_base.parent.parent)
                self.assertIsNone(worker._ov_cache_dir(root, "separator", root_cache_base=sym_base))

            # Non-root path still stays inside models_dir.
            cache = worker._ov_cache_dir(root, "separator")
            self.assertEqual(cache, str(root / "ov-cache" / "separator"))
            self.assertTrue(Path(cache).is_dir())
            self.assertIsNone(worker._ov_cache_dir(root / "missing", "separator"))
            link = root / "link"
            link.symlink_to(root)
            self.assertIsNone(worker._ov_cache_dir(link, "separator"))

        attempts = []
        def fail_cache_then_gpu(target, cache):
            attempts.append((target, cache))
            if target != "CPU":
                raise RuntimeError("compile error")
            return "ok"
        res, used = worker._compile_with_fallback(fail_cache_then_gpu, "GPU.0", "/tmp/cache")
        self.assertEqual((res, used), ("ok", "CPU"))
        self.assertEqual(attempts, [("GPU.0", "/tmp/cache"), ("GPU.0", None), ("CPU", None)])

        non_retry = []
        def fail_value(target, cache):
            non_retry.append((target, cache))
            raise ValueError("bad digest")
        with self.assertRaises(ValueError):
            worker._compile_with_fallback(fail_value, "GPU.0", "/tmp/cache")
        self.assertEqual(non_retry, [("GPU.0", "/tmp/cache")])

    def test_streaming_trim_matches_two_process_trim_bit_for_bit(self):
        rate = 48000
        tone = (0.12 * np.sin(np.arange(rate // 4) * 2 * np.pi * 440 / rate)).astype(np.float32)
        audio = np.concatenate([np.zeros(int(rate * 0.25), np.float32), tone,
                                np.zeros(int(rate * 0.2), np.float32), tone,
                                np.zeros(int(rate * 0.3), np.float32)])
        ffmpeg = str(Path(__file__).resolve().parent.parent / "node_modules/ffmpeg-static/ffmpeg")
        args = SimpleNamespace(ffmpeg=ffmpeg, uid=worker.os.getuid(), gid=worker.os.getgid())
        with tempfile.TemporaryDirectory(prefix="otc-voice-stream-trim-") as directory:
            ref_path = Path(directory) / "ref.wav"
            stream_path = Path(directory) / "stream.wav"
            sf.write(ref_path, audio, rate, subtype="FLOAT")
            worker.trim_generated_voice(ref_path, args)
            with worker.AudioWriter(str(stream_path), 1, args, trim=True) as sink:
                for offset in range(0, len(audio), 3840):
                    sink.write(audio[offset:offset + 3840])
            np.testing.assert_array_equal(sf.read(stream_path, dtype="float32")[0],
                                          sf.read(ref_path, dtype="float32")[0])

    def test_design_voice_sanitizes_prompt_reuses_model_and_caches_output(self):
        calls = []

        class Model(FakeVoiceModel):
            def generate_streaming(self, text, **kwargs):
                calls.append((text, kwargs, int(np.random.get_state()[1][0])))
                yield np.full(4800, 0.1, dtype=np.float32)

        with tempfile.TemporaryDirectory(prefix="otc-voice-design-") as directory:
            output = Path(directory) / "anchor.wav"
            phrase_out = Path(directory) / "phrase.wav"
            constructor = unittest.mock.Mock(return_value=Model())
            ffmpeg = str(Path(__file__).resolve().parent.parent / "node_modules/ffmpeg-static/ffmpeg")
            args = argparse.Namespace(pack=Path("pack"), models=Path(directory), ffmpeg=ffmpeg,
                                      uid=worker.os.getuid(), gid=worker.os.getgid())
            with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=constructor)), \
                    patch.object(worker, "progress"):
                dur = worker.design_voice(dict(prompt=" (Warm\x00  host)\n", seed=123, output=str(output)), args, "CPU")
                self.assertAlmostEqual(dur, 0.1, places=2)
                self.assertEqual(calls[0][0], f"(Warm host){worker.DESIGN_VOICE_SAMPLE_TEXT}")
                self.assertIsNone(calls[0][1]["reference_wav_path"])
                self.assertEqual(calls[0][1]["cfg_value"], 2.1)
                self.assertEqual(calls[0][1]["max_len"], 240)
                self.assertEqual(calls[0][2], 123)
                # Cached anchor does not synthesize again.
                self.assertAlmostEqual(worker.design_voice(dict(prompt="Warm host", seed=123, output=str(output)), args, "CPU"), dur, places=4)
                self.assertEqual(len(calls), 1)
                # Follow-up synthesize reuses the cached voice model without constructing a second one.
                worker.synthesize(dict(phrases=[dict(text="Hi.", reference=str(output), referenceText="Hi", output=str(phrase_out))]), args, "CPU")
                constructor.assert_called_once()
                with self.assertRaises(ValueError):
                    worker.design_voice(dict(prompt="()", seed=1, output=str(Path(directory) / "bad.wav")), args, "CPU")
                with self.assertRaises(ValueError):
                    worker.design_voice(dict(prompt="Ok", seed=-1, output=str(Path(directory) / "bad.wav")), args, "CPU")

    def test_preload_opencl_sets_vendors_and_filenames_from_intel_icd(self):
        with tempfile.TemporaryDirectory(prefix="otc-intel-icd-") as directory:
            icd = Path(directory) / "intel.icd"
            icd.write_text("\n/usr/lib/x86_64-linux-gnu/intel-opencl/libigdrcl.so\n", encoding="utf-8")
            env = {}
            with patch.object(worker.sys, "platform", "linux"), \
                    patch.dict(worker.os.environ, env, clear=True), \
                    patch.object(worker.ctypes, "CDLL") as cdll:
                worker._preload_opencl(str(icd))
                self.assertEqual(worker.os.environ["OCL_ICD_VENDORS"], str(icd))
                self.assertEqual(worker.os.environ["OCL_ICD_FILENAMES"], "/usr/lib/x86_64-linux-gnu/intel-opencl/libigdrcl.so")
                self.assertEqual(worker.os.environ["CUDA_VISIBLE_DEVICES"], "")
                if any(worker.os.path.isfile(p) for p in ("/usr/lib/x86_64-linux-gnu/libOpenCL.so.1", "/usr/lib64/libOpenCL.so.1")):
                    cdll.assert_called_once()

    def test_synthesize_retries_silent_fragments_with_punctuation_and_untrimmed_whisper(self):
        ffmpeg = str(Path(__file__).resolve().parent.parent / "node_modules/ffmpeg-static/ffmpeg")
        with tempfile.TemporaryDirectory(prefix="otc-synth-retry-") as directory:
            args = argparse.Namespace(pack=Path("pack"), models=Path(directory), ffmpeg=ffmpeg,
                                      uid=worker.os.getuid(), gid=worker.os.getgid())
            ref = Path(directory) / "ref.wav"
            sf.write(ref, np.full(4800, 0.05, dtype=np.float32), 48000)

            def run_case(chunks_by_attempt, text="Is", style="original"):
                calls = []

                class Model(FakeVoiceModel):
                    def generate_streaming(self, prompt, **kwargs):
                        calls.append((prompt, int(np.random.get_state()[1][0])))
                        yield chunks_by_attempt[len(calls) - 1]

                out = Path(directory) / f"out-{len(chunks_by_attempt)}-{abs(hash(text))}.wav"
                out.unlink(missing_ok=True)
                worker._clear_voice_cache()
                with patch.object(worker, "load_voxcpm_helper", return_value=SimpleNamespace(OVVoxCPM2Model=lambda *a, **k: Model())), \
                        patch.object(worker, "progress"):
                    durations = worker.synthesize(
                        dict(voiceStyle=style, phrases=[dict(text=text, reference=str(ref), referenceText="Hi", output=str(out))]),
                        args, "CPU"
                    )
                return durations, calls, out

            # 1) Attempt 0 trims to 0 frames -> Attempt 1 retries with seed 43 + terminal period and succeeds.
            durs, calls, out = run_case([np.zeros(4800, np.float32), np.full(4800, 0.1, np.float32)])
            self.assertAlmostEqual(durs[0], 0.1, places=2)
            self.assertEqual(calls, [("Is", 42), ("Is.", 43)])
            self.assertTrue(out.is_file())

            # 2) Attempts 0 & 1 emit ultra-quiet whisper (< -50 dB) -> Attempt 2 retries with trim=False and succeeds.
            durs, calls, out = run_case([np.full(4800, 1e-4, np.float32)] * 3)
            self.assertAlmostEqual(durs[0], 0.1, places=2)
            self.assertEqual(calls, [("Is", 42), ("Is.", 43), ("Is.", 44)])
            self.assertTrue(out.is_file())

            # 3) All 3 attempts return digital silence -> still raises "Voice model returned only silence".
            with self.assertRaisesRegex(ValueError, "Voice model returned only silence"):
                run_case([np.zeros(4800, np.float32)] * 3, text="He")

            # 4) Empty audio across all 3 attempts still raises "Voice model returned empty audio".
            with self.assertRaisesRegex(ValueError, "Voice model returned empty audio"):
                run_case([np.empty(0, np.float32)] * 3, text="I")

    def test_vad_probs_cache_shared_between_speaker_and_transcribe_with_exact_spans(self):
        import sys
        with tempfile.TemporaryDirectory(prefix="otc-vad-cache-") as directory:
            models = Path(directory) / "models"
            (models / "vad").mkdir(parents=True)
            vad_model = models / "vad/model.onnx"
            vad_model.write_bytes(b"vad-v1")
            speaker_model = models / "speaker.onnx"
            speaker_model.write_bytes(b"spk")
            audio_path = Path(directory) / "speech.wav"
            # 2.5 s 16 kHz audio with a non-multiple-of-512 tail.
            sf.write(audio_path, np.zeros(40_123, dtype=np.float32), 16000)
            args = argparse.Namespace(pack=Path(directory), models=models, ffmpeg="ffmpeg",
                                      uid=worker.os.getuid(), gid=worker.os.getgid())
            infer_calls = []

            class FakeInferRequest:
                def __init__(self, compiled):
                    self.compiled = compiled

                def infer(self, inputs, share_outputs=False):
                    idx = len(infer_calls)
                    infer_calls.append(idx)
                    # Emit strong speech bursts in frames 10..29 and 50..69.
                    prob = 0.85 if (10 <= idx <= 29 or 50 <= idx <= 69) else 0.05
                    return {
                        self.compiled.outputs[0]: np.array([[prob]], dtype=np.float32),
                        self.compiled.outputs[1]: np.zeros((2, 1, 128), dtype=np.float32),
                    }

            class FakeVadModel:
                inputs = [object(), object()]
                outputs = [object(), object()]

                def create_infer_request(self):
                    return FakeInferRequest(self)

            fake_speaker = SimpleNamespace(track=lambda samples, vad, *_a: None)
            worker._clear_vad_probs_cache()
            with patch.object(worker, "_get_vad_model", return_value=FakeVadModel()), \
                    patch.dict(sys.modules, {"avatar_speaker": fake_speaker}), \
                    patch.object(worker, "progress"):
                result = worker.detect_main_speaker(
                    dict(input=str(audio_path), speakerModel=str(speaker_model)), args, "CPU"
                )
                self.assertEqual(result, dict(detected=False, mainSpans=[]))
                first_call_count = len(infer_calls)
                self.assertGreater(first_call_count, 0)
                for threshold in (0.35, 0.5, 0.7):
                    # Compare cached path against direct StreamVAD.feed/finish.
                    cached_regions = worker._detect_speech_regions(str(audio_path), args, threshold=threshold)
                    self.assertEqual(len(infer_calls), first_call_count)
                    infer_idx = 0
                    direct_model = FakeVadModel()

                    class DirectReq:
                        def infer(self, inputs, share_outputs=False):
                            nonlocal infer_idx
                            prob = 0.85 if (10 <= infer_idx <= 29 or 50 <= infer_idx <= 69) else 0.05
                            infer_idx += 1
                            return {
                                direct_model.outputs[0]: np.array([[prob]], dtype=np.float32),
                                direct_model.outputs[1]: np.zeros((2, 1, 128), dtype=np.float32),
                            }

                    direct_model.create_infer_request = lambda: DirectReq()
                    raw, sr = sf.read(audio_path, dtype="float32", always_2d=True)
                    direct_vad = worker.StreamVAD(vad_model, compiled_model=direct_model, threshold=threshold,
                                                  negative_threshold=max(threshold - 0.15, 0.01))
                    spans = direct_vad.feed(worker.resample_mono(raw, sr), 0.0)
                    spans.extend(direct_vad.finish(len(raw) / sr))
                    self.assertEqual(cached_regions, worker.merge_speech_regions(spans, len(raw) / sr))

                # Changing the VAD model file invalidates the cache.
                vad_model.write_bytes(b"vad-v2-changed")
                worker._detect_speech_regions(str(audio_path), args, threshold=0.5)
                self.assertEqual(len(infer_calls), first_call_count * 2)

                # >2 h audio short-circuits via sf.info before calling _vad_probabilities.
                too_long = SimpleNamespace(frames=16000 * 7201, samplerate=16000)
                with patch.object(worker.sf, "info", return_value=too_long), \
                        patch.object(worker, "_vad_probabilities", side_effect=AssertionError("must not read samples")):
                    self.assertEqual(
                        worker.detect_main_speaker(dict(input=str(audio_path), speakerModel=str(speaker_model)), args, "CPU"),
                        dict(detected=False, mainSpans=[]),
                    )
            worker._clear_vad_probs_cache()


if __name__ == "__main__":
    raise SystemExit(run_tests())
