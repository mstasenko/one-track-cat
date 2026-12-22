"""Sequential, torch-free OpenVINO narration worker. One authorization per action.

stdin/stdout carry bounded JSON lines; diagnostics go to stderr. Audio writers
drop privileges before opening files, even when inference needs root GPU access.
"""
import argparse
import contextlib
import ctypes
import gc
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import queue
import threading

# Bound BLAS/OpenMP threadpools before NumPy imports (pkexec clears env).
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import numpy as np
import soundfile as sf

from narration_separator import separate_audio
from narration_vad import (MAX_REGION_SECONDS, WHISPER_PACK_GAP_SECONDS, StreamVAD,
                           _compile_model as _compile_vad_model, merge_speech_regions,
                           pack_whisper_regions, resample_mono)
from narration_voice import STREAMING_PREFIX_LEN, VAE_BLOCK_PATCHES, cache_encoded_wav, load_voxcpm_helper

_DEFAULT_STREAM_VAD = StreamVAD
_VAD_CACHE = None  # (key, compiled_model)
_WHISPER_CACHE = None  # (model_dir, device, pipe)
_REWRITE_CACHE = None  # (model_dir, device, pipe)
_TRIM_EDGE = "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB:start_silence=0.04"


def _preload_opencl(icd_path="/etc/OpenCL/vendors/intel.icd"):
    """Scope OpenCL to Intel's ICD on both ocl-icd and Khronos loaders before OpenVINO imports."""
    if sys.platform != "linux":
        return
    os.environ["OCL_ICD_VENDORS"] = icd_path
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    try:
        st = os.lstat(icd_path)
        if stat.S_ISREG(st.st_mode):
            with open(icd_path, "r", encoding="utf-8") as handle:
                for line in handle:
                    candidate = line.strip()
                    if candidate:
                        os.environ["OCL_ICD_FILENAMES"] = candidate
                        break
    except OSError:
        pass
    for path in ("/usr/lib/x86_64-linux-gnu/libOpenCL.so.1", "/usr/lib64/libOpenCL.so.1"):
        if os.path.isfile(path):
            try:
                ctypes.CDLL(path, mode=ctypes.RTLD_GLOBAL)
            except OSError:
                pass
            break


# pkexec drops the parent environment. Scope OpenCL before OpenVINO imports so
# discovery itself never initializes unrelated NVIDIA/AMD drivers.
_preload_opencl()


PROTOCOL = sys.stdout
CANCELLED = threading.Event()


def emit(value):
    print(json.dumps(value, ensure_ascii=False), file=PROTOCOL, flush=True)


def _select_intel_discrete_device(core, force_cpu=False):
    """Select an Intel discrete GPU (preferring B580 on multi-GPU hosts), else CPU."""
    if force_cpu:
        return "CPU"
    matches = []
    for name in sorted(getattr(core, "available_devices", ())):
        if not str(name).startswith("GPU"):
            continue
        try:
            full_name = str(core.get_property(name, "FULL_DEVICE_NAME")).upper()
            dev_type = str(core.get_property(name, "DEVICE_TYPE")).upper()
        except Exception:
            continue
        if "INTEL" in full_name and "DISCRETE" in dev_type:
            matches.append((0 if "B580" in full_name else 1, str(name)))
    if not matches:
        return "CPU"
    matches.sort()
    return matches[0][1]


def _ensure_private_dirs(base_parent, parts, euid):
    """Verify base_parent is a non-symlink dir, then create/verify 0700 subdirs owned by euid."""
    parent_st = os.lstat(base_parent)
    if not stat.S_ISDIR(parent_st.st_mode):
        return None
    current = Path(base_parent)
    for part in parts:
        if not part or part in (".", "..") or "/" in part or "\\" in part:
            return None
        current = current / part
        if current.is_symlink():
            return None
        current.mkdir(exist_ok=True, mode=0o700)
        st = os.lstat(current)
        if not stat.S_ISDIR(st.st_mode):
            return None
        if euid is not None and (st.st_uid != euid or (st.st_mode & 0o077) != 0):
            return None
    return str(current)


def _ov_cache_dir(models_dir, namespace, *, root_cache_base=Path("/var/cache/one-track-cat/ov-cache")):
    """Return a private 0700 OpenVINO cache directory, keeping root runs out of models_dir."""
    try:
        euid = os.geteuid() if hasattr(os, "geteuid") else None
        if euid == 0:
            base = Path(root_cache_base)
            return _ensure_private_dirs(base.parent.parent, (base.parent.name, base.name, namespace), euid)
        return _ensure_private_dirs(Path(models_dir), ("ov-cache", namespace), euid)
    except OSError:
        return None


def _is_non_retryable(error):
    return isinstance(error, (InterruptedError, ValueError, FileNotFoundError, PermissionError))


def _compile_with_fallback(compile_fn, device, cache_dir):
    """Retry once without CACHE_DIR and once on CPU for GPU compile/alloc errors."""
    try:
        return compile_fn(device, cache_dir), device
    except Exception as error:
        if _is_non_retryable(error):
            raise
        if cache_dir:
            print(f"Narration cache compile retry without CACHE_DIR: {error}", file=sys.stderr, flush=True)
            try:
                return compile_fn(device, None), device
            except Exception as second:
                if _is_non_retryable(second):
                    raise
                error = second
        if device == "CPU":
            raise
        print(f"Narration GPU compile fallback to CPU: {error}", file=sys.stderr, flush=True)
        gc.collect()
        return compile_fn("CPU", None), "CPU"


def _clear_whisper_cache():
    global _WHISPER_CACHE
    if _WHISPER_CACHE is not None:
        _WHISPER_CACHE = None
        gc.collect()


def _clear_rewrite_cache():
    global _REWRITE_CACHE
    if _REWRITE_CACHE is not None:
        _REWRITE_CACHE = None
        gc.collect()


_VOICE_CACHE = None
_VAD_PROBS_CACHE = None
DESIGN_VOICE_SAMPLE_TEXT = "Hello there, this is how my voice sounds when narrating your next video."


def _clear_vad_probs_cache():
    global _VAD_PROBS_CACHE
    _VAD_PROBS_CACHE = None


def _clear_voice_cache():
    global _VOICE_CACHE
    if _VOICE_CACHE is not None:
        _VOICE_CACHE = None
        gc.collect()


def _sanitize_voice_prompt(value):
    if not isinstance(value, str):
        raise ValueError("Custom voice description must be text")
    cleaned = "".join(ch for ch in value if ord(ch) >= 32 and ord(ch) != 127 and ch not in "()")
    cleaned = " ".join(cleaned.split()).strip()
    if not cleaned:
        raise ValueError("Custom voice description is empty")
    if len(cleaned) > 240:
        raise ValueError("Custom voice description is too long")
    return cleaned


def _get_voice_model(args, device):
    global _VOICE_CACHE
    models_dir = getattr(args, "models", args.pack)
    model_dir = str(models_dir / "voice")
    key = (model_dir, device)
    if _VOICE_CACHE is not None and _VOICE_CACHE[0] == key:
        return _VOICE_CACHE[1]
    _clear_voice_cache()
    helper = load_voxcpm_helper(args.pack / "voxcpm2_tts_helper.py")
    cache_dir = _ov_cache_dir(models_dir, "voice") if device != "CPU" else None

    def build_voice(target, cache):
        if hasattr(helper, "core"):
            helper.core.set_property({"CACHE_DIR": cache or ""})
        kwargs = {"device": target}
        if cache:
            kwargs["cache_dir"] = cache
        return cache_encoded_wav(helper.OVVoxCPM2Model(model_dir, **kwargs))

    model, _ = _compile_with_fallback(build_voice, device, cache_dir)
    _VOICE_CACHE = (key, model)
    return model


def _get_vad_model(model_path):
    global _VAD_CACHE
    path = Path(model_path)
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if _VAD_CACHE is not None and _VAD_CACHE[0] == key:
        return _VAD_CACHE[1]
    compiled = _compile_vad_model(path)
    _VAD_CACHE = (key, compiled)
    return compiled


class AudioWriter:
    def __init__(self, path, channels, args, *, trim=False):
        self.samplerate, self.channels = 48000, channels
        credentials = dict(user=args.uid, group=args.gid, extra_groups=[]) if os.geteuid() == 0 else {}
        filters = ["-af", f"{_TRIM_EDGE},areverse,{_TRIM_EDGE},areverse"] if trim else []
        self.process = subprocess.Popen([
            args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "f32le", "-ar", "48000",
            "-ac", str(channels), "-i", "pipe:0", *filters, "-c:a", "pcm_f32le", "-map_metadata", "-1", "-n", path,
        ], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, umask=0o077, **credentials)

    def write(self, samples):
        if not np.isfinite(samples).all():
            raise ValueError("Nonfinite generated audio")
        self.process.stdin.write(np.asarray(samples, dtype="<f4").tobytes())

    def __enter__(self):
        return self

    def __exit__(self, *error):
        self.process.stdin.close()
        code = self.process.wait()
        if code and not error[0]:
            raise RuntimeError("Could not write narration audio")


def progress(stage, fraction):
    if CANCELLED.is_set():
        raise InterruptedError("Narration cancelled")
    emit(dict(progress=dict(stage=stage, fraction=fraction)))


def separate(request, args, device):
    import openvino as ov
    progress("Separating speech", 0)
    models_dir = getattr(args, "models", args.pack)
    model_path = str(models_dir / "separator/model.xml")
    cache_dir = _ov_cache_dir(models_dir, "separator") if device != "CPU" else None
    core = ov.Core()

    def compile_separator(target, cache):
        # f16 execution has a measured large mask error for this model on Arc.
        # Keep compact f16 weights, but accumulate/execute this separator in f32.
        config = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_PRECISION_HINT": "f32"}
        if cache:
            config["CACHE_DIR"] = cache
        return core.compile_model(model_path, target, config)

    model, _ = _compile_with_fallback(compile_separator, device, cache_dir)
    infer_request = model.create_infer_request() if hasattr(model, "create_infer_request") else None
    with sf.SoundFile(request["input"]) as source, AudioWriter(request["speech"], source.channels, args) as speech, \
            AudioWriter(request["background"], source.channels, args) as background:
        if infer_request is not None:
            def submit(value):
                infer_request.start_async({0: value})

            def wait():
                infer_request.wait()
                return np.array(infer_request.get_output_tensor(0).data[0], copy=True)

            separate_audio(source, speech, background, lambda value: model([value])[0][0],
                           lambda done, total: progress("Separating speech", done / total),
                           submit=submit, wait=wait)
        else:
            separate_audio(source, speech, background, lambda value: model([value])[0][0],
                           lambda done, total: progress("Separating speech", done / total))
    return dict(speechPath=request["speech"], backgroundPath=request["background"])


TRANSCRIBE_WINDOW_SECONDS = MAX_REGION_SECONDS
LEGACY_STEP_SECONDS = TRANSCRIBE_WINDOW_SECONDS - 2
AUTO_LANGUAGE_MIN_CROP_SECONDS = 5
AUTO_LANGUAGE_MIN_WORDS = 4
VAD_DURATION_TOLERANCE_SECONDS = 0.002


def _vad_cache_key(path, model_path):
    st = os.stat(path)
    mst = os.stat(model_path)
    return (os.path.realpath(path), st.st_size, st.st_mtime_ns,
            os.path.realpath(model_path), mst.st_size, mst.st_mtime_ns)


def _read_mono_16k(path):
    blocks = []
    with sf.SoundFile(path) as source:
        block_frames = TRANSCRIBE_WINDOW_SECONDS * source.samplerate
        for start in range(0, source.frames, block_frames):
            if CANCELLED.is_set():
                raise InterruptedError("Narration cancelled")
            source.seek(start)
            raw = source.read(block_frames, dtype="float32", always_2d=True)
            blocks.append(resample_mono(raw, source.samplerate))
    return np.concatenate(blocks, dtype=np.float32) if blocks else np.empty(0, dtype=np.float32)


def _raw_vad_probabilities(path, args, *, collect_samples=False):
    """Run Silero once per unchanged input+model and cache only the tiny per-512-sample curve."""
    global _VAD_PROBS_CACHE
    model_path = getattr(args, "models", args.pack) / "vad/model.onnx"
    key = _vad_cache_key(path, model_path)
    if _VAD_PROBS_CACHE is not None and _VAD_PROBS_CACHE[0] == key:
        _, probs, last_valid, total, total_16k = _VAD_PROBS_CACHE
        samples = _read_mono_16k(path) if collect_samples else None
        return probs, last_valid, total, total_16k, samples
    _clear_vad_probs_cache()
    compiled = _get_vad_model(model_path)
    vad = StreamVAD(model_path, compiled_model=compiled)
    probs = []
    last_valid = 0
    total_16k = 0
    samples_blocks = [] if collect_samples else None
    with sf.SoundFile(path) as source:
        total = source.frames / source.samplerate
        block_frames = TRANSCRIBE_WINDOW_SECONDS * source.samplerate
        pending = np.empty(0, dtype=np.float32)
        for start in range(0, source.frames, block_frames):
            if CANCELLED.is_set():
                raise InterruptedError("Narration cancelled")
            source.seek(start)
            raw = source.read(block_frames, dtype="float32", always_2d=True)
            mono = resample_mono(raw, source.samplerate)
            total_16k += len(mono)
            if samples_blocks is not None:
                samples_blocks.append(mono)
            if pending.size:
                mono = np.concatenate((pending, mono), dtype=np.float32)
            full = len(mono) - len(mono) % 512
            body, pending = mono[:full], mono[full:].copy()
            for offset in range(0, len(body), 512):
                probs.append(vad._infer(body[offset:offset + 512]))
                last_valid = 512
        if pending.size:
            last_valid = len(pending)
            frame = np.pad(pending, (0, 512 - last_valid))
            probs.append(vad._infer(frame))
    probs_arr = np.asarray(probs, dtype=np.float32)
    _VAD_PROBS_CACHE = (key, probs_arr, last_valid, total, total_16k)
    samples = (np.concatenate(samples_blocks, dtype=np.float32) if samples_blocks else np.empty(0, dtype=np.float32)) if collect_samples else None
    return probs_arr, last_valid, total, total_16k, samples


def _detect_speech_regions(path, args, threshold=0.5):
    """Scan at most one 30-second block at a time with the reused CPU VAD."""
    model_path = getattr(args, "models", args.pack) / "vad/model.onnx"
    if StreamVAD is not _DEFAULT_STREAM_VAD:
        spans = []
        with sf.SoundFile(path) as source:
            total = source.frames / source.samplerate
            block_frames = TRANSCRIBE_WINDOW_SECONDS * source.samplerate
            vad = StreamVAD(model_path, threshold=threshold,
                            negative_threshold=max(threshold - 0.15, 0.01))
            for start in range(0, source.frames, block_frames):
                progress("Detecting speech", start / max(1, source.frames))
                source.seek(start)
                raw = source.read(block_frames, dtype="float32", always_2d=True)
                samples = resample_mono(raw, source.samplerate)
                spans.extend(vad.feed(samples, start / source.samplerate, cancelled=CANCELLED.is_set))
                if CANCELLED.is_set():
                    raise InterruptedError("Narration cancelled")
            spans.extend(vad.finish(total))
            progress("Detecting speech", 1)
        return merge_speech_regions(spans, total)
    progress("Detecting speech", 0)
    probs, last_valid, total, _, _ = _raw_vad_probabilities(path, args, collect_samples=False)
    compiled = _get_vad_model(model_path)
    vad = StreamVAD(model_path, compiled_model=compiled, threshold=threshold,
                    negative_threshold=max(threshold - 0.15, 0.01))
    vad.next_sample = 0
    spans = []
    last_index = len(probs) - 1
    for index, prob in enumerate(probs):
        if CANCELLED.is_set():
            raise InterruptedError("Narration cancelled")
        valid = last_valid if index == last_index else 512
        frame_start = vad.next_sample / 16000
        vad.next_sample += valid
        frame_end = vad.next_sample / 16000
        span = vad._consume(float(prob), frame_start, frame_end)
        if span is not None:
            spans.append(span)
    spans.extend(vad.finish(total))
    progress("Detecting speech", 1)
    return merge_speech_regions(spans, total)


def _resolve_vad_input(request):
    if "vadInput" not in request:
        return request["input"]
    value = request["vadInput"]
    if not isinstance(value, str) or not value.strip():
        raise ValueError("vadInput must be a nonempty audio path")
    vad_path = value.strip()
    try:
        with sf.SoundFile(request["input"]) as asr_source, sf.SoundFile(vad_path) as vad_source:
            asr_duration = asr_source.frames / asr_source.samplerate
            vad_duration = vad_source.frames / vad_source.samplerate
            tolerance = max(VAD_DURATION_TOLERANCE_SECONDS,
                            1 / asr_source.samplerate, 1 / vad_source.samplerate)
    except Exception as error:
        raise ValueError(f"Could not read ASR or vadInput audio: {error}") from error
    if abs(asr_duration - vad_duration) > tolerance:
        raise ValueError(f"vadInput duration mismatch: ASR {asr_duration:.6f}s, VAD {vad_duration:.6f}s")
    return vad_path


def _valid_word_timing(word, crop_duration):
    """Return a model word's untouched timing, or ignore malformed output."""
    try:
        start, end = float(word.start_ts), float(word.end_ts)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None
    if not np.isfinite(start) or not np.isfinite(end) or not 0 <= start < end <= crop_duration:
        return None
    return start, end


def _append_result_words(result, offset, crop_duration, audio_duration, ownership_core, words, seen):
    """Keep model timestamps verbatim, adding only the real crop offset."""
    for word in getattr(result, "words", None) or []:
        timing = _valid_word_timing(word, crop_duration)
        text = getattr(word, "word", None)
        if timing is None or not isinstance(text, str):
            continue
        start, end = timing
        absolute_start, absolute_end = offset + start, offset + end
        if absolute_start < 0 or absolute_end > audio_duration:
            continue
        if ownership_core is not None:
            middle = (absolute_start + absolute_end) / 2
            if middle < ownership_core[0] or middle >= ownership_core[1]:
                continue
        key = (round(absolute_start, 6), round(absolute_end, 6), text)
        if key in seen:
            continue
        seen.add(key)
        words.append(dict(start=absolute_start, end=absolute_end, text=text))


def _valid_result_word_count(result, crop_duration):
    count = 0
    for word in getattr(result, "words", None) or []:
        text = getattr(word, "word", None)
        if _valid_word_timing(word, crop_duration) is not None and isinstance(text, str) and text.strip():
            count += 1
    return count


def _detected_language_token(result, config):
    language = getattr(result, "language", None)
    if not isinstance(language, str):
        return None
    language = language.strip().lower()
    if language.startswith("<|") and language.endswith("|>"):
        language = language[2:-2]
    if not (2 <= len(language) <= 3 and language.isascii() and language.isalpha()):
        return None
    token = f"<|{language}|>"
    if language in {"en", "ru"}:
        return token
    try:
        lang_to_id = config.lang_to_id
    except AttributeError:
        return None
    if isinstance(lang_to_id, dict) and (language in lang_to_id or token in lang_to_id):
        return token
    return None


def _maybe_lock_auto_language(config, requested_language, result, crop_duration):
    if (requested_language != "auto" or getattr(config, "language", None) is not None or
            crop_duration < AUTO_LANGUAGE_MIN_CROP_SECONDS or
            _valid_result_word_count(result, crop_duration) < AUTO_LANGUAGE_MIN_WORDS):
        return
    token = _detected_language_token(result, config)
    if token is not None:
        config.language = token


def _configure_whisper(request, args, device, *, reuse_cache=False):
    global _WHISPER_CACHE
    import openvino_genai as genai
    models_dir = getattr(args, "models", args.pack)
    model_dir = str(models_dir / "whisper")
    if reuse_cache and _WHISPER_CACHE is not None and _WHISPER_CACHE[0] == model_dir and _WHISPER_CACHE[1] in (device, "CPU"):
        pipe = _WHISPER_CACHE[2]
    else:
        cache_dir = _ov_cache_dir(models_dir, "whisper") if device != "CPU" else None

        def build_whisper(target, cache):
            kwargs = {"word_timestamps": True, "PERFORMANCE_HINT": "LATENCY"}
            if cache:
                kwargs["CACHE_DIR"] = cache
            return genai.WhisperPipeline(model_dir, target, **kwargs)

        pipe, used_device = _compile_with_fallback(build_whisper, device, cache_dir)
        if reuse_cache:
            _WHISPER_CACHE = (model_dir, used_device, pipe)
    config = pipe.get_generation_config()
    language = request.get("language", "auto")
    config.language = None if language == "auto" else f"<|{language}|>"
    config.task = "transcribe"
    config.return_timestamps, config.word_timestamps, config.max_new_tokens = True, True, 448
    return pipe, config


def _read_crop(source, start, end):
    first = max(0, min(source.frames, round(start * source.samplerate)))
    last = max(first, min(source.frames, round(end * source.samplerate)))
    source.seek(first)
    raw = source.read(last - first, dtype="float32", always_2d=True)
    return resample_mono(raw, source.samplerate), first / source.samplerate


def _vad_probabilities(path, args):
    """Compute a 100 Hz Silero probability track on bounded 30-second blocks."""
    probs, _, _, total_16k, samples = _raw_vad_probabilities(path, args, collect_samples=True)
    target_len = max(1, (total_16k + 159) // 160)
    if not len(probs):
        return samples, np.zeros(target_len, dtype=np.float32)
    frame_times = (np.arange(len(probs), dtype=np.float64) + 0.5) * 512.0 / 16000.0
    out_times = (np.arange(target_len, dtype=np.float64) + 0.5) * 160.0 / 16000.0
    track = np.interp(out_times, frame_times, np.asarray(probs, dtype=np.float64)).astype(np.float32)
    return samples, track


def detect_main_speaker(request, args, device):
    """Detect whether multiple distinct voices exist and return main-speaker keep spans."""
    speaker_model = request.get("speakerModel")
    if not isinstance(speaker_model, str) or not speaker_model.strip():
        return dict(detected=False, mainSpans=[])
    model_path = Path(speaker_model.strip())
    if not model_path.is_file():
        return dict(detected=False, mainSpans=[])
    try:
        import avatar_speaker
    except Exception:
        return dict(detected=False, mainSpans=[])
    try:
        info = sf.info(request["input"])
        if info.samplerate <= 0 or info.frames / info.samplerate > 7200:
            return dict(detected=False, mainSpans=[])
    except Exception:
        return dict(detected=False, mainSpans=[])
    progress("Checking speakers", 0)
    models_dir = getattr(args, "models", args.pack)
    cache_dir = _ov_cache_dir(models_dir, "speaker") if device != "CPU" else None
    try:
        samples, vad = _vad_probabilities(request["input"], args)
        if len(samples) > 16000 * 7200:
            return dict(detected=False, mainSpans=[])
        gate = avatar_speaker.track(samples, vad, model_path, CANCELLED, device, cache_dir)
    except InterruptedError:
        _clear_vad_probs_cache()
        raise
    except Exception as error:
        print(f"Narration speaker detection skipped: {error}", file=sys.stderr, flush=True)
        return dict(detected=False, mainSpans=[])
    progress("Checking speakers", 1)
    if gate is None:
        return dict(detected=False, mainSpans=[])
    keep = gate >= 0.5
    edges = np.flatnonzero(np.diff(np.r_[False, keep, False]))
    spans = [[round(float(a) * 0.01, 3), round(float(b) * 0.01, 3)]
             for a, b in zip(edges[::2], edges[1::2]) if b > a]
    if not spans:
        return dict(detected=False, mainSpans=[])
    return dict(detected=True, mainSpans=spans)


def _crop_ownership(regions, index):
    current = regions[index]
    previous = regions[index - 1] if index else None
    following = regions[index + 1] if index + 1 < len(regions) else None
    overlaps_previous = previous is not None and current["start"] < previous["end"]
    overlaps_following = following is not None and following["start"] < current["end"]
    if not (overlaps_previous or overlaps_following):
        return None
    speech = current["speech"]
    return speech[0][0], speech[-1][1]


def _append_packed_result_words(result, segments, packed_duration, audio_duration, words, seen):
    for word in getattr(result, "words", None) or []:
        timing = _valid_word_timing(word, packed_duration)
        text = getattr(word, "word", None)
        if timing is None or not isinstance(text, str):
            continue
        word_start, word_end = timing
        middle = (word_start + word_end) / 2
        match = next((segment for segment in segments if segment[0] <= middle < segment[1]), None)
        if match is None:
            continue
        seg_start, seg_end, orig_offset, ownership_core = match
        clamped_start = max(seg_start, word_start)
        clamped_end = min(seg_end, word_end)
        if clamped_end <= clamped_start:
            continue
        absolute_start = orig_offset + (clamped_start - seg_start)
        absolute_end = orig_offset + (clamped_end - seg_start)
        if absolute_start < 0 or absolute_end > audio_duration:
            continue
        if ownership_core is not None:
            abs_mid = (absolute_start + absolute_end) / 2
            if abs_mid < ownership_core[0] or abs_mid >= ownership_core[1]:
                continue
        key = (round(absolute_start, 6), round(absolute_end, 6), text)
        if key in seen:
            continue
        seen.add(key)
        words.append(dict(start=absolute_start, end=absolute_end, text=text))


def _decode_packed_batch(pipe, config, requested_language, source, batch, regions, total, words, seen):
    if len(batch) == 1:
        index, region = batch[0]
        samples, offset = _read_crop(source, region["start"], region["end"])
        result = pipe.generate(samples, generation_config=config)
        crop_duration = len(samples) / 16000
        _maybe_lock_auto_language(config, requested_language, result, crop_duration)
        _append_result_words(result, offset, crop_duration, total,
                             _crop_ownership(regions, index), words, seen)
        return
    max_samples = MAX_REGION_SECONDS * 16000
    gap = np.zeros(round(WHISPER_PACK_GAP_SECONDS * 16000), dtype=np.float32)
    chunks, segments, cursor = [], [], 0

    def flush():
        if not chunks:
            return
        if len(segments) == 1:
            packed = chunks[0]
            packed_duration = len(packed) / 16000
            result = pipe.generate(packed, generation_config=config)
            _maybe_lock_auto_language(config, requested_language, result, packed_duration)
            _append_result_words(result, segments[0][2], packed_duration, total,
                                 segments[0][3], words, seen)
        else:
            packed = np.concatenate(chunks, dtype=np.float32)
            packed_duration = len(packed) / 16000
            result = pipe.generate(packed, generation_config=config)
            _maybe_lock_auto_language(config, requested_language, result, packed_duration)
            _append_packed_result_words(result, segments, packed_duration, total, words, seen)
        chunks.clear()
        segments.clear()

    for index, region in batch:
        samples, offset = _read_crop(source, region["start"], region["end"])
        if chunks and cursor + len(gap) + len(samples) > max_samples:
            flush()
            cursor = 0
        if chunks:
            chunks.append(gap)
            cursor += len(gap)
        seg_start = cursor / 16000
        chunks.append(samples)
        cursor += len(samples)
        segments.append((seg_start, cursor / 16000, offset, _crop_ownership(regions, index)))
    flush()


def transcribe(request, args, device, *, reuse_cache=False):
    speech_detection = request.get("speechDetection", True)
    if not isinstance(speech_detection, bool):
        raise ValueError("speechDetection must be a boolean")
    if not speech_detection and "vadInput" in request:
        raise ValueError("vadInput requires speechDetection")
    vad_threshold = request.get("vadThreshold", 0.5)
    if (isinstance(vad_threshold, bool) or not isinstance(vad_threshold, (int, float)) or
            not np.isfinite(vad_threshold) or not any(abs(vad_threshold - allowed) < 1e-9
                                                      for allowed in (0.35, 0.5, 0.7))):
        raise ValueError("vadThreshold must be 0.35, 0.5, or 0.7")
    words, seen = [], set()
    if speech_detection:
        vad_input = _resolve_vad_input(request)
        regions = _detect_speech_regions(vad_input, args, float(vad_threshold))
        progress("Transcribing speech", 0)
        if not regions:
            progress("Transcribing speech", 1)
            return words
        pipe, config = _configure_whisper(request, args, device, reuse_cache=reuse_cache)
        requested_language = request.get("language", "auto")
        processed = 0
        with sf.SoundFile(request["input"]) as source:
            total = source.frames / source.samplerate
            for batch in pack_whisper_regions(regions):
                if CANCELLED.is_set():
                    raise InterruptedError("Narration cancelled")
                _decode_packed_batch(pipe, config, requested_language, source, batch, regions, total, words, seen)
                processed += len(batch)
                progress("Transcribing speech", processed / len(regions))
        return words

    # Legacy fixed-window decoding remains available for comparison, but it
    # deliberately performs no acoustic timestamp repair or singleton pruning.
    progress("Transcribing speech", 0)
    pipe, config = _configure_whisper(request, args, device, reuse_cache=reuse_cache)
    requested_language = request.get("language", "auto")
    with sf.SoundFile(request["input"]) as source:
        total = source.frames / source.samplerate
        for start in range(0, max(1, int(np.ceil(total))), LEGACY_STEP_SECONDS):
            source.seek(round(start * source.samplerate))
            raw = source.read(TRANSCRIBE_WINDOW_SECONDS * source.samplerate,
                              dtype="float32", always_2d=True)
            samples = resample_mono(raw, source.samplerate)
            result = pipe.generate(samples, generation_config=config)
            crop_duration = len(samples) / 16000
            _maybe_lock_auto_language(config, requested_language, result, crop_duration)
            for word in getattr(result, "words", None) or []:
                timing = _valid_word_timing(word, crop_duration)
                text = getattr(word, "word", None)
                if timing is None or not isinstance(text, str):
                    continue
                word_start, word_end = timing
                if start + word_start < 0 or start + word_end > total:
                    continue
                middle = (word_start + word_end) / 2
                if start and middle < 1:
                    continue
                if start + TRANSCRIBE_WINDOW_SECONDS < total and middle >= TRANSCRIBE_WINDOW_SECONDS - 1:
                    continue
                words.append(dict(start=start + word_start, end=start + word_end, text=text))
            progress("Transcribing speech", min(1, (start + LEGACY_STEP_SECONDS) / total))
    return words


def rewrite(request, args, device, *, reuse_cache=False):
    global _REWRITE_CACHE
    import openvino_genai as genai
    progress("Improving transcript", 0)
    models_dir = getattr(args, "models", args.pack)
    model_dir = str(models_dir / "cleanup")
    if reuse_cache and _REWRITE_CACHE is not None and _REWRITE_CACHE[0] == model_dir and _REWRITE_CACHE[1] in (device, "CPU"):
        pipe = _REWRITE_CACHE[2]
    else:
        cache_dir = _ov_cache_dir(models_dir, "cleanup") if device != "CPU" else None

        def build_vlm(target, cache):
            kwargs = {"PERFORMANCE_HINT": "LATENCY"}
            if cache:
                kwargs["CACHE_DIR"] = cache
            return genai.VLMPipeline(model_dir, target, **kwargs)

        pipe, used_device = _compile_with_fallback(build_vlm, device, cache_dir)
        if reuse_cache:
            _REWRITE_CACHE = (model_dir, used_device, pipe)
    config = genai.GenerationConfig()
    config.max_new_tokens, config.do_sample, config.apply_chat_template = 2048, False, False
    # Constrain decoding to JSON; the TypeScript parser still enforces content and IDs.
    config.structured_output_config = genai.StructuredOutputConfig(json_schema='{"type":"object"}')
    results = []
    for index, messages in enumerate(request["batches"]):
        if CANCELLED.is_set():
            raise InterruptedError("Narration cancelled")
        prompt = pipe.get_tokenizer().apply_chat_template(messages, True, extra_context={"enable_thinking": False})
        result = pipe.generate(prompt, generation_config=config)
        results.append(result.texts[0])
        progress("Improving transcript", (index + 1) / len(request["batches"]))
    return results


def trim_generated_voice(path, args):
    """Remove only outer model padding, retaining quiet consonants and all internal pauses."""
    trimmed = path.with_name(path.name + ".trim.wav")
    credentials = dict(user=args.uid, group=args.gid, extra_groups=[]) if os.geteuid() == 0 else {}
    edge = "silenceremove=start_periods=1:start_duration=0.01:start_threshold=-50dB:start_silence=0.04"
    try:
        subprocess.run([args.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", str(path),
                        "-af", f"{edge},areverse,{edge},areverse", "-c:a", "pcm_f32le", "-n", str(trimmed)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **credentials)
        frames = sf.info(trimmed).frames
        if not frames:
            raise ValueError("Voice model returned only silence")
        os.replace(trimmed, path)
        return frames
    finally:
        trimmed.unlink(missing_ok=True)


def design_voice(request, args, device):
    prompt = _sanitize_voice_prompt(request.get("prompt"))
    seed = request.get("seed", 42)
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0 or seed > 0xFFFFFFFF:
        raise ValueError("Invalid custom voice seed")
    sample_raw = request.get("sampleText", DESIGN_VOICE_SAMPLE_TEXT)
    if not isinstance(sample_raw, str):
        raise ValueError("Invalid custom voice sample text")
    sample_text = " ".join("".join(ch for ch in sample_raw if ord(ch) >= 32 and ord(ch) != 127).split()).strip()
    if not sample_text or len(sample_text) > 300:
        raise ValueError("Invalid custom voice sample text")
    output = Path(request["output"])
    if output.exists():
        cached = sf.info(output)
        if cached.samplerate == 48000 and 0 < cached.frames < 90 * 48000:
            return cached.frames / 48000
        raise ValueError("Incomplete cached custom voice")
    if CANCELLED.is_set():
        raise InterruptedError("Narration cancelled")
    progress("Designing voice", 0)
    np.random.seed(seed)
    model = _get_voice_model(args, device)
    temporary = output.with_name(output.name + f".{os.getpid()}.part.wav")
    samples = 0
    try:
        with AudioWriter(str(temporary), 1, args, trim=True) as sink:
            for chunk in model.generate_streaming(f"({prompt}){sample_text}", reference_wav_path=None,
                                                  cfg_value=2.1, inference_timesteps=10, max_len=240,
                                                  streaming_prefix_len=STREAMING_PREFIX_LEN,
                                                  streaming_block_len=VAE_BLOCK_PATCHES):
                if CANCELLED.is_set():
                    raise InterruptedError("Narration cancelled")
                samples += chunk.size
                if samples >= 90 * 48000:
                    raise ValueError("Custom voice preview exceeded length limit")
                sink.write(chunk)
        if not samples:
            raise ValueError("Voice model returned empty audio")
        frames = sf.info(temporary).frames
        if not frames:
            raise ValueError("Voice model returned only silence")
        os.replace(temporary, output)
        progress("Designing voice", 1)
        return frames / 48000
    finally:
        temporary.unlink(missing_ok=True)


def _punctuated_phrase(text):
    stripped = text.rstrip()
    if not stripped or stripped[-1] in ".!?…":
        return text
    return stripped + "."


def _synthesize_phrase_attempt(model, text, reference, conditioning, temporary, args, *, seed, trim):
    """Synthesize one phrase attempt into temporary and return (frames, raw_samples, peak)."""
    np.random.seed(seed)
    samples = 0
    peak = 0.0
    with AudioWriter(str(temporary), 1, args, trim=trim) as sink:
        for chunk in model.generate_streaming(text, reference_wav_path=reference, **conditioning,
                                              inference_timesteps=10, max_len=1125,
                                              streaming_prefix_len=STREAMING_PREFIX_LEN,
                                              streaming_block_len=VAE_BLOCK_PATCHES):
            if CANCELLED.is_set():
                raise InterruptedError("Narration cancelled")
            samples += chunk.size
            if samples >= 90 * 48000:
                raise ValueError("A sentence exceeded the voice model's limit; shorten its reviewed text")
            if chunk.size:
                chunk_peak = float(np.max(np.abs(chunk)))
                if chunk_peak > peak:
                    peak = chunk_peak
            sink.write(chunk)
    if not samples:
        return 0, 0, 0.0
    return sf.info(temporary).frames, samples, peak


def synthesize(request, args, device):
    styles = {"original": "", "conversational": "natural conversational narration, relaxed pacing and gently varied intonation",
              "cosy": "warm, cosy, gentle and reassuring tone",
              "calm": "calm, relaxed and steady delivery", "professional": "clear, confident professional narration",
              "energetic": "lively, enthusiastic and energetic delivery"}
    style = request.get("voiceStyle", "original")
    if not isinstance(style, str) or style not in styles:
        raise ValueError("Invalid narration voice style")
    progress("Recreating narration", 0)
    model = None
    durations = []
    for index, phrase in enumerate(request["phrases"]):
        if CANCELLED.is_set():
            raise InterruptedError("Narration cancelled")
        output = Path(phrase["output"])
        if output.exists():
            cached = sf.info(output)
            if cached.samplerate == 48000 and 0 < cached.frames < 90 * 48000:
                durations.append(cached.frames / 48000)
                progress("Recreating narration", (index + 1) / len(request["phrases"]))
                continue
            raise ValueError("Incomplete cached narration; analyze the selection again")
        if model is None:
            model = _get_voice_model(args, device)
        # Main selects the reviewed shared original-speaker reference. The
        # high-fidelity path uses that same clip as speaker and continuation prompt.
        # Explicit styles use the upstream controllable-cloning path: retain
        # speaker timbre without a continuation prompt overriding the requested tone.
        conditioning = {} if style != "original" else dict(prompt_wav_path=phrase["reference"],
                                                          prompt_text=phrase["referenceText"].rstrip() + " ")
        raw_text = phrase["text"]
        punctuated_text = _punctuated_phrase(raw_text)
        attempts = (
            (42, raw_text, True),
            (43, punctuated_text, True),
            (44, punctuated_text, False),
        )
        # Sentence length is independent of the short voice reference. Decode
        # bounded streaming chunks, not a full sentence-sized VAE activation.
        temporary = output.with_name(output.name + f".{os.getpid()}.part.wav")
        frames = 0
        any_samples = False
        try:
            for seed, candidate, trim in attempts:
                if CANCELLED.is_set():
                    raise InterruptedError("Narration cancelled")
                temporary.unlink(missing_ok=True)
                attempt_text = candidate if style == "original" else f"({styles[style]}){candidate}"
                attempt_frames, raw_samples, peak = _synthesize_phrase_attempt(
                    model, attempt_text, phrase["reference"], conditioning, temporary, args, seed=seed, trim=trim
                )
                if raw_samples:
                    any_samples = True
                if attempt_frames > 0 and (trim or peak >= 1e-6):
                    frames = attempt_frames
                    break
                temporary.unlink(missing_ok=True)
            if not any_samples:
                raise ValueError("Voice model returned empty audio")
            if not frames:
                raise ValueError("Voice model returned only silence")
            os.replace(temporary, output)
        finally:
            temporary.unlink(missing_ok=True)
        durations.append(frames / 48000)
        progress("Recreating narration", (index + 1) / len(request["phrases"]))
    return durations


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pack", type=Path, required=True)
    parser.add_argument("--models", type=Path)
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--uid", type=int, required=True)
    parser.add_argument("--gid", type=int, required=True)
    parser.add_argument("--cpu", action="store_true")
    args = parser.parse_args()
    args.models = args.models or args.pack
    import openvino as ov
    core = ov.Core()
    device = _select_intel_discrete_device(core, force_cpu=args.cpu)
    emit(dict(ready=True, hardware="dGPU" if device != "CPU" else "CPU"))
    actions = dict(separate=separate, detect_main_speaker=detect_main_speaker, transcribe=transcribe,
                   rewrite=rewrite, design_voice=design_voice, synthesize=synthesize)
    requests = queue.Queue(maxsize=1)

    def receive():
        while True:
            line = sys.stdin.buffer.readline(4_000_001)
            if not line:
                CANCELLED.set()
                requests.put(None)
                return
            if len(line) > 4_000_000 or not line.endswith(b"\n"):
                CANCELLED.set()
                requests.put(None)
                return
            requests.put(line)

    threading.Thread(target=receive, daemon=True).start()
    try:
        while not CANCELLED.is_set():
            line = requests.get()
            if line is None:
                break
            request = json.loads(line)
            action_name = request.get("action")
            if action_name == "close":
                break
            if action_name != "transcribe":
                _clear_whisper_cache()
            if action_name not in ("detect_main_speaker", "transcribe"):
                _clear_vad_probs_cache()
            if action_name != "rewrite":
                _clear_rewrite_cache()
            if action_name not in ("design_voice", "synthesize"):
                _clear_voice_cache()
            try:
                # Helpers may print compilation diagnostics: never mix those with
                # the machine-readable response channel.
                with contextlib.redirect_stdout(sys.stderr):
                    action = actions[action_name]
                    result = (action(request, args, device, reuse_cache=True)
                              if action_name in ("transcribe", "rewrite") else action(request, args, device))
                gc.collect()
                emit(dict(result=result))
            except Exception as error:
                _clear_whisper_cache()
                _clear_vad_probs_cache()
                _clear_rewrite_cache()
                _clear_voice_cache()
                gc.collect()
                emit(dict(error=str(error)))
    finally:
        _clear_whisper_cache()
        _clear_vad_probs_cache()
        _clear_rewrite_cache()
        _clear_voice_cache()


if __name__ == "__main__":
    main()
