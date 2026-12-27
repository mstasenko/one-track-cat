"""Torch-free OpenVINO worker for optional 3D Cat Avatar AI speech precision.

Stages run sequentially and release compiled models between passes to keep RSS
bounded:
  0. Optional MossFormer2 FP32 speech separation (reused when voice models exist)
  1. Silero VAD (MIT, 16 kHz, 1 CPU thread) -> 100 Hz voice probability
  1a. Optional CAM++ speaker gate on well-separated, recurring voices
  2. Wav2Vec2-Base-960h FP16 CTC (Apache-2.0) -> 100 Hz visemes + word timestamps
  3. Wav2Vec2-Base-SUPERB-ER FP16 (Apache-2.0) -> 100 Hz voiced emotion priors

Protocol: line-delimited JSON on stdin/stdout; diagnostics go to stderr.
"""
import argparse
from collections import deque
import contextlib
import gc
import json
import os
from pathlib import Path
import queue
import sys
import threading

# Avoid a second thread pool for the small filterbank and viseme matrices.
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np

# The isolated voice-pack Python omits the script directory from sys.path.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import avatar_ov_gpu
import avatar_speaker

avatar_ov_gpu.preload_opencl()


SAMPLE_RATE = 16000
CTC_HOP_SAMPLES = 320
FRAME_RATE = 100
MAX_AUDIO_SECONDS = 7200
CTC_CORE_SECONDS = 8.0
CTC_CONTEXT_SECONDS = 0.5
SER_WINDOW_SECONDS = 3.0
SER_STRIDE_SECONDS = 1.0
SER_BATCH_SIZE = 8
MAX_WORDS = 40_000

PROTOCOL = sys.stdout
CANCELLED = threading.Event()


def emit(value):
    print(json.dumps(value, ensure_ascii=False), file=PROTOCOL, flush=True)


def progress(stage, fraction):
    if CANCELLED.is_set():
        raise InterruptedError("Avatar AI analysis cancelled")
    emit(dict(progress=dict(stage=stage, fraction=max(0.0, min(1.0, float(fraction))))))


def quantize_curve(values):
    """Compact integer encoding (0..1000) to keep IPC JSON small and exact."""
    clipped = np.clip(np.asarray(values, dtype=np.float32), 0.0, 1.0)
    return np.rint(clipped * 1000.0).astype(np.int32).tolist()


def normalize_wave(samples):
    arr = np.asarray(samples, dtype=np.float32)
    if arr.size == 0:
        return arr
    mean = float(np.mean(arr))
    var = float(np.var(arr))
    if var < 1e-10:
        return np.zeros_like(arr)
    return ((arr - mean) / np.sqrt(var + 1e-7)).astype(np.float32)


def load_pcm_f32(path):
    max_samples = MAX_AUDIO_SECONDS * SAMPLE_RATE
    raw = np.fromfile(path, dtype="<f4", count=max_samples)
    np.nan_to_num(raw, copy=False, nan=0.0, posinf=0.0, neginf=0.0)
    return raw if raw.dtype == np.float32 else raw.astype(np.float32)


def run_silero_vad(samples, model_path, total_frames):
    import openvino as ov

    vad = np.zeros(total_frames, dtype=np.float32)
    if samples.size == 0 or not model_path.is_file():
        return vad
    compiled = ov.Core().compile_model(str(model_path), "CPU", {"INFERENCE_NUM_THREADS": 1})
    infer_req = compiled.create_infer_request()
    state = np.zeros((2, 1, 128), dtype=np.float32)
    context = np.zeros((1, 64), dtype=np.float32)
    window = np.empty((1, 576), dtype=np.float32)
    out_prob = compiled.output(0)
    out_state = compiled.output(1)
    chunk_probs = []
    chunk_times = []
    for offset in range(0, samples.size, 512):
        if CANCELLED.is_set():
            raise InterruptedError("Avatar AI analysis cancelled")
        chunk = samples[offset : offset + 512]
        window[:, :64] = context
        if chunk.size < 512:
            window[0, 64 : 64 + chunk.size] = chunk
            window[0, 64 + chunk.size :] = 0.0
        else:
            window[0, 64:] = chunk
        out = infer_req.infer({"input": window, "state": state}, share_outputs=True)
        chunk_probs.append(float(out[out_prob][0, 0]))
        chunk_times.append((offset + 256) / SAMPLE_RATE)
        # Copy out of request-owned output buffers so input and state never alias.
        np.copyto(state, out[out_state])
        np.copyto(context, window[:, -64:])
    if chunk_probs:
        grid = np.arange(total_frames, dtype=np.float32) / FRAME_RATE
        vad = np.interp(grid, chunk_times, chunk_probs).astype(np.float32)
    del infer_req, compiled
    gc.collect()
    return vad


def build_ctc_viseme_tables(vocab):
    """Map CTC character IDs to viseme weights (seal, open, spread, round)."""
    size = max(vocab.values()) + 1 if vocab else 32
    id2ch = {int(v): str(k) for k, v in vocab.items()}
    seal_w, open_w, spread_w, round_w = (np.zeros(size, dtype=np.float32) for _ in range(4))
    weights = {
        "P": (1.0, 0.0, 0.0, 0.0), "B": (1.0, 0.0, 0.0, 0.0), "M": (1.0, 0.0, 0.0, 0.0),
        "F": (0.35, 0.14, 0.25, 0.0), "V": (0.35, 0.16, 0.25, 0.0),
        "A": (0.0, 0.96, 0.18, 0.06), "E": (0.0, 0.56, 0.84, 0.0), "I": (0.0, 0.38, 0.96, 0.0),
        "O": (0.0, 0.78, 0.0, 0.95), "U": (0.0, 0.50, 0.0, 0.92), "W": (0.0, 0.34, 0.0, 0.96),
        "Y": (0.0, 0.36, 0.72, 0.0), "H": (0.0, 0.44, 0.10, 0.08), "R": (0.0, 0.34, 0.0, 0.38),
        "L": (0.0, 0.36, 0.18, 0.06), "N": (0.0, 0.24, 0.16, 0.0), "D": (0.0, 0.28, 0.20, 0.0),
        "T": (0.0, 0.26, 0.26, 0.0), "K": (0.0, 0.34, 0.14, 0.06), "G": (0.0, 0.34, 0.14, 0.06),
        "C": (0.0, 0.26, 0.34, 0.0), "S": (0.0, 0.18, 0.58, 0.0), "Z": (0.0, 0.18, 0.54, 0.0),
        "J": (0.0, 0.24, 0.22, 0.26), "Q": (0.0, 0.30, 0.0, 0.58), "X": (0.0, 0.22, 0.40, 0.0),
    }
    for idx, ch in id2ch.items():
        if ch in weights:
            seal_w[idx], open_w[idx], spread_w[idx], round_w[idx] = weights[ch]
    return id2ch, int(vocab.get("<pad>", 0)), int(vocab.get("|", 4)), seal_w, open_w, spread_w, round_w


def softmax_last(logits):
    shifted = logits - np.max(logits, axis=-1, keepdims=True)
    ex = np.exp(shifted)
    return ex / np.maximum(np.sum(ex, axis=-1, keepdims=True), 1e-12)


def decode_ctc_window(logits, win_start_s, win_dur_s, core_start_s, core_end_s, tables):
    """Extract owned-core 20 ms visemes and word spans from one CTC logit window."""
    id2ch, blank_id, delim_id, seal_w, open_w, spread_w, round_w = tables
    steps = logits.shape[0]
    if steps == 0:
        return [], [], [], [], [], []
    probs = softmax_last(logits.astype(np.float32))
    non_blank = np.clip(1.0 - probs[:, blank_id], 0.0, 1.0)
    # The network emits one logit per 320-sample hop over a 400-sample receptive field; centre each on that field.
    times = win_start_s + (CTC_HOP_SAMPLES * np.arange(steps, dtype=np.float32) + 200.0) / SAMPLE_RATE
    seal = probs @ seal_w
    open_c = probs @ open_w
    spread = probs @ spread_w
    round_c = probs @ round_w
    # Anticipate bilabial closure by 1-2 CTC frames (~20-40 ms) before the acoustic release.
    if steps > 2:
        seal = np.maximum(seal, np.pad(seal[1:], (0, 1)) * 0.85)
        seal = np.maximum(seal, np.pad(seal[2:], (0, 2)) * 0.55)
    # Weight non-seal vowel apertures by speech probability so CTC blanks stay gentle.
    open_c = open_c + non_blank * 0.12 * (1.0 - seal)

    # Greedy word collapse on the full window, then keep words whose midpoint lies in core.
    ids = np.argmax(logits, axis=-1)
    words = []
    letters = []
    word_start = None
    prev = blank_id
    for t_idx, raw_id in enumerate(ids):
        tok = int(raw_id)
        t_sec = win_start_s + CTC_HOP_SAMPLES * t_idx / SAMPLE_RATE
        if tok != prev and tok != blank_id:
            if tok == delim_id:
                if letters:
                    mid = 0.5 * (word_start + t_sec)
                    if core_start_s <= mid < core_end_s:
                        words.append((word_start, t_sec, "".join(letters)))
                    letters = []
                    word_start = None
            else:
                ch = id2ch.get(tok, "")
                if ch and ch not in ("<s>", "</s>", "<unk>"):
                    if word_start is None:
                        word_start = t_sec
                    letters.append(ch)
        prev = tok
    if letters and word_start is not None:
        end_sec = win_start_s + win_dur_s
        mid = 0.5 * (word_start + end_sec)
        if core_start_s <= mid < core_end_s:
            words.append((word_start, end_sec, "".join(letters)))

    mask = (times >= core_start_s - 1e-4) & (times < core_end_s + 1e-4)
    return (
        times[mask].tolist(),
        seal[mask].tolist(),
        open_c[mask].tolist(),
        spread[mask].tolist(),
        round_c[mask].tolist(),
        words,
    )


def _append_ctc_decoded(decoded, all_t, all_seal, all_open, all_spread, all_round, words):
    t_v, s_v, o_v, sp_v, r_v, w_v = decoded
    all_t.extend(t_v)
    all_seal.extend(s_v)
    all_open.extend(o_v)
    all_spread.extend(sp_v)
    all_round.extend(r_v)
    for ws, we, text in w_v:
        if len(words) < MAX_WORDS:
            words.append(dict(start=round(ws, 3), end=round(we, 3), text=text))


def _create_async_requests(compiled, count=2):
    if not hasattr(compiled, "create_infer_request"):
        return None
    reqs = []
    for _ in range(count):
        req = compiled.create_infer_request()
        if not (hasattr(req, "start_async") and hasattr(req, "wait")):
            return None
        reqs.append(req)
    return reqs


def run_ctc_windows(samples, infer_fn, vocab, total_frames, fixed_samples=0, *, async_requests=None):
    tables = build_ctc_viseme_tables(vocab)
    dur_s = samples.size / SAMPLE_RATE
    all_t, all_seal, all_open, all_spread, all_round = [], [], [], [], []
    words = []
    zero_logits = {}
    free_slots = deque(range(len(async_requests))) if async_requests else deque()
    pending = deque()

    def retire_one():
        entry = pending.popleft()
        if entry[0] == "cached":
            _, win_start, win_dur_s, core_start, core_end, zkey = entry
            logits = zero_logits[zkey]
        else:
            _, slot, req, _host_buf, win_start, win_dur_s, core_start, core_end, cache_zero = entry
            try:
                req.wait()
                logits = np.array(req.get_output_tensor(0).data[0], copy=True)
            finally:
                free_slots.append(slot)
            if cache_zero is not None:
                zero_logits[cache_zero] = np.array(logits, copy=True)
        decoded = decode_ctc_window(logits, win_start, win_dur_s, core_start, core_end, tables)
        _append_ctc_decoded(decoded, all_t, all_seal, all_open, all_spread, all_round, words)
        progress("Analyzing speech phonemes", 0.25 + 0.50 * min(1.0, core_end / max(0.01, dur_s)))

    try:
        core_start = 0.0
        while core_start < dur_s - 1e-4:
            if CANCELLED.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            core_end = min(dur_s, core_start + CTC_CORE_SECONDS)
            win_start = max(0.0, core_start - CTC_CONTEXT_SECONDS)
            win_end = min(dur_s, core_end + CTC_CONTEXT_SECONDS)
            s0 = int(round(win_start * SAMPLE_RATE))
            s1 = int(round(win_end * SAMPLE_RATE))
            seg = samples[s0:s1]
            if seg.size >= 400:
                norm = normalize_wave(seg)
                if fixed_samples > 0 and norm.size != fixed_samples:
                    norm = np.pad(norm, (0, fixed_samples - norm.size)) if norm.size < fixed_samples else norm[:fixed_samples]
                win_dur_s = norm.size / SAMPLE_RATE
                is_zero = not np.any(norm)
                zkey = norm.shape
                if not async_requests:
                    if is_zero:
                        if zkey not in zero_logits:
                            zero_logits[zkey] = np.array(infer_fn(norm[None, :]), copy=True)
                        logits = zero_logits[zkey]
                    else:
                        logits = infer_fn(norm[None, :])
                    decoded = decode_ctc_window(logits, win_start, win_dur_s, core_start, core_end, tables)
                    _append_ctc_decoded(decoded, all_t, all_seal, all_open, all_spread, all_round, words)
                    progress("Analyzing speech phonemes", 0.25 + 0.50 * min(1.0, core_end / max(0.01, dur_s)))
                elif is_zero and zkey in zero_logits:
                    pending.append(("cached", win_start, win_dur_s, core_start, core_end, zkey))
                    if not free_slots or len(pending) >= len(async_requests):
                        retire_one()
                else:
                    if is_zero:
                        # Finish earlier work once for an unseen zero shape so consecutive
                        # silent windows reuse the cached logits without duplicate GPU runs.
                        while pending:
                            retire_one()
                    while not free_slots:
                        retire_one()
                    slot = free_slots.popleft()
                    req = async_requests[slot]
                    host_buf = np.array(norm[None, :], copy=True)
                    try:
                        req.start_async({0: host_buf})
                    except Exception:
                        free_slots.append(slot)
                        raise
                    pending.append(("live", slot, req, host_buf, win_start, win_dur_s, core_start, core_end,
                                    zkey if is_zero else None))
                    if is_zero:
                        retire_one()
            core_start = core_end
            if seg.size < 400:
                progress("Analyzing speech phonemes", 0.25 + 0.50 * min(1.0, core_start / max(0.01, dur_s)))
        while pending:
            retire_one()
    finally:
        while pending:
            entry = pending.popleft()
            if entry[0] == "live":
                try:
                    entry[2].wait()
                except Exception:
                    pass

    grid = np.arange(total_frames, dtype=np.float32) / FRAME_RATE
    if not all_t:
        zeros = np.zeros(total_frames, dtype=np.float32)
        return zeros, zeros.copy(), zeros.copy(), zeros.copy(), words
    order = np.argsort(all_t)
    ts = np.asarray(all_t, dtype=np.float32)[order]
    seal = np.interp(grid, ts, np.asarray(all_seal, dtype=np.float32)[order]).astype(np.float32)
    open_c = np.interp(grid, ts, np.asarray(all_open, dtype=np.float32)[order]).astype(np.float32)
    spread = np.interp(grid, ts, np.asarray(all_spread, dtype=np.float32)[order]).astype(np.float32)
    round_c = np.interp(grid, ts, np.asarray(all_round, dtype=np.float32)[order]).astype(np.float32)
    return seal, open_c, spread, round_c, words


def _select_ser_windows(samples, vad, total_frames):
    dur_s = samples.size / SAMPLE_RATE
    centers, voiced = [], []
    if dur_s < 0.8:
        return centers, voiced
    start = 0.0
    while start < dur_s - 0.5:
        if CANCELLED.is_set():
            raise InterruptedError("Avatar AI analysis cancelled")
        end = min(dur_s, start + SER_WINDOW_SECONDS)
        if end - start >= 0.8:
            f0 = int(start * FRAME_RATE)
            f1 = min(total_frames, int(end * FRAME_RATE))
            voiced_ratio = float(np.mean(vad[f0:f1])) if f1 > f0 else 0.0
            center = 0.5 * (start + end)
            center_idx = len(centers)
            centers.append(center)
            if voiced_ratio >= 0.40:
                voiced.append((center_idx, start, end))
        start += SER_STRIDE_SECONDS
    return centers, voiced


def _prepare_ser_segment(samples, start, end, fixed_samples):
    norm = normalize_wave(samples[int(start * SAMPLE_RATE) : int(end * SAMPLE_RATE)])
    if fixed_samples > 0 and norm.size != fixed_samples:
        return np.pad(norm, (0, fixed_samples - norm.size)) if norm.size < fixed_samples else norm[:fixed_samples]
    return norm


def run_ser_windows(samples, vad, infer_fn, id2label, total_frames, fixed_samples=0,
                    *, batch_size=1, infer_batch_fn=None):
    """Run SUPERB emotion priors only on voiced windows (mean VAD >= 0.40)."""
    zeros = lambda: np.zeros(total_frames, dtype=np.float32)
    centers, voiced = _select_ser_windows(samples, vad, total_frames)
    if not centers:
        return zeros(), zeros(), zeros()
    if not voiced:
        progress("Analyzing speech emotion", 0.98)
        return zeros(), zeros(), zeros()
    label_idx = {str(v).lower(): int(k) for k, v in id2label.items()}
    hap_i, ang_i, sad_i = label_idx.get("hap", 1), label_idx.get("ang", 2), label_idx.get("sad", 3)
    h_vals, a_vals, s_vals = [0.0] * len(centers), [0.0] * len(centers), [0.0] * len(centers)
    dur_s = max(0.01, samples.size / SAMPLE_RATE)

    def store(center_idx, probs):
        h_vals[center_idx] = float(probs[hap_i]) if hap_i < probs.size else 0.0
        a_vals[center_idx] = float(probs[ang_i]) if ang_i < probs.size else 0.0
        s_vals[center_idx] = float(probs[sad_i]) if sad_i < probs.size else 0.0

    if batch_size > 1 and infer_batch_fn is not None and fixed_samples > 0:
        batch = np.zeros((batch_size, fixed_samples), dtype=np.float32)
        for pos in range(0, len(voiced), batch_size):
            if CANCELLED.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            group = voiced[pos : pos + batch_size]
            for row_idx, (_, start, end) in enumerate(group):
                batch[row_idx] = _prepare_ser_segment(samples, start, end, fixed_samples)
            if len(group) < batch_size:
                batch[len(group) :] = 0.0
            logits_batch = np.asarray(infer_batch_fn(batch), dtype=np.float32)
            if logits_batch.ndim != 2 or logits_batch.shape[0] < len(group):
                raise RuntimeError("SER batched output shape mismatch")
            for (center_idx, _, _), probs in zip(group, softmax_last(logits_batch[: len(group)])):
                store(center_idx, probs)
            progress("Analyzing speech emotion", 0.78 + 0.20 * min(1.0, group[-1][2] / dur_s))
    else:
        for center_idx, start, end in voiced:
            if CANCELLED.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            norm = _prepare_ser_segment(samples, start, end, fixed_samples)
            store(center_idx, softmax_last(infer_fn(norm[None, :]).astype(np.float32)))
            progress("Analyzing speech emotion", 0.78 + 0.20 * min(1.0, end / dur_s))
    grid = np.arange(total_frames, dtype=np.float32) / FRAME_RATE
    return tuple(np.interp(grid, centers, vals).astype(np.float32) for vals in (h_vals, a_vals, s_vals))


def _make_infer_fn(compiled, *, batched=False):
    if hasattr(compiled, "create_infer_request"):
        req = compiled.create_infer_request()

        def infer(batch):
            req.infer({0: batch})
            out = req.get_output_tensor(0).data
            return np.array(out, copy=True) if batched else out[0]

        return infer
    return (lambda batch: np.asarray(compiled([batch])[0], dtype=np.float32)) if batched else (lambda batch: compiled([batch])[0][0])


def separate_with_module(samples, mod, infer, *, submit=None, wait=None):
    """Stream MossFormer2 chunked separation at 48 kHz with O(1) working memory."""
    from scipy.signal import resample_poly

    total_16k = int(samples.size)
    if total_16k <= 0:
        return np.zeros(0, dtype=np.float32)
    total_48k, chunk_len, stride = total_16k * 3, int(mod.CHUNK), int(mod.STRIDE)
    overlap, ctx_48, ctx_16 = chunk_len - stride, 96, 32
    window = np.minimum(np.arange(1, chunk_len + 1), np.arange(chunk_len, 0, -1)).astype(np.float32)
    window /= max(float(window.max()), 1e-6)
    pending, weights = np.zeros(chunk_len, dtype=np.float32), np.zeros(chunk_len, dtype=np.float32)
    out_16k, out_pos, ds_buf = np.zeros(total_16k, dtype=np.float32), 0, np.zeros(ctx_48, dtype=np.float32)
    use_async, in_flight = submit is not None and wait is not None, None

    def upsample_slice(offset_48, count_48):
        start_16, end_16 = offset_48 // 3, (offset_48 + count_48 + 2) // 3
        c0, c1 = max(0, start_16 - ctx_16), min(total_16k, end_16 + ctx_16)
        pad_l, pad_r = ctx_16 - (start_16 - c0), ctx_16 - (c1 - end_16)
        seg16 = samples[c0:c1]
        if pad_l > 0 or pad_r > 0:
            seg16 = np.pad(seg16, (pad_l, pad_r))
        rel = ctx_48 + (offset_48 % 3)
        return resample_poly(seg16, 3, 1).astype(np.float32)[rel : rel + count_48]

    def emit_48k(block):
        nonlocal ds_buf, out_pos
        if block.size == 0:
            return
        ds_buf = np.concatenate((ds_buf, block))
        n48 = ((ds_buf.size - 2 * ctx_48) // 3) * 3
        if n48 > 0:
            down = resample_poly(ds_buf[: ctx_48 + n48 + ctx_48], 1, 3).astype(np.float32)
            n16 = min(n48 // 3, total_16k - out_pos)
            out_16k[out_pos : out_pos + n16] = down[ctx_16 : ctx_16 + n16]
            out_pos, ds_buf = out_pos + n16, ds_buf[n48:]

    def retire(item_offset, item_count, item_padded, item_mask):
        if item_mask is None:
            est = np.zeros(chunk_len, dtype=np.float32)
        else:
            est = mod.masked_audio(item_padded[:, None], item_mask[0] if item_mask.ndim == 3 else item_mask)[:, 0]
        pending[:item_count] += est[:item_count] * window[:item_count]
        weights[:item_count] += window[:item_count]
        is_last = item_offset + stride >= total_48k
        emitted = item_count if is_last else min(stride, item_count)
        emit_48k(pending[:emitted] / np.maximum(weights[:emitted], 1e-4))
        if not is_last:
            pending[:overlap], pending[overlap:] = pending[stride:], 0.0
            weights[:overlap], weights[overlap:] = weights[stride:], 0.0

    def wait_in_flight():
        nonlocal in_flight
        prev, in_flight = in_flight, None
        return prev, np.array(wait(), dtype=np.float32, copy=True)

    try:
        for offset in range(0, total_48k, stride):
            if CANCELLED.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            count = min(chunk_len, total_48k - offset)
            seg = upsample_slice(offset, count)
            padded = np.pad(seg, (0, chunk_len - count)) if count < chunk_len else seg
            if not use_async:
                mask = np.asarray(infer(mod.features(padded)), dtype=np.float32) if np.any(padded) else None
                retire(offset, count, padded, mask)
                continue
            if not np.any(padded):
                if in_flight is not None:
                    prev, prev_mask = wait_in_flight()
                    retire(*prev, prev_mask)
                retire(offset, count, padded, None)
                continue
            feats = mod.features(padded)
            if in_flight is not None:
                prev, prev_mask = wait_in_flight()
                submit(feats)
                in_flight = (offset, count, padded)
                retire(*prev, prev_mask)
            else:
                submit(feats)
                in_flight = (offset, count, padded)
        if in_flight is not None:
            prev, prev_mask = wait_in_flight()
            retire(*prev, prev_mask)
    finally:
        if in_flight is not None and wait is not None:
            with contextlib.suppress(Exception):
                wait()
    if out_pos < total_16k:
        down = resample_poly(np.concatenate((ds_buf, np.zeros(ctx_48, dtype=np.float32))), 1, 3).astype(np.float32)
        out_16k[out_pos:] = down[ctx_16 : ctx_16 + (total_16k - out_pos)]
    return out_16k


def maybe_separate_speech(samples, separator_xml, pack_dir, device="CPU", cache_dir=None):
    """Optionally reuse OTC's MossFormer2 FP32 separator when already installed."""
    if not separator_xml or not Path(separator_xml).is_file():
        return samples, False
    sep_script = Path(pack_dir) / "narration_separator.py"
    if not sep_script.is_file():
        return samples, False
    import importlib.util
    import openvino as ov

    spec = importlib.util.spec_from_file_location("narration_separator", sep_script)
    if spec is None or spec.loader is None:
        return samples, False
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    compiled, _ = avatar_ov_gpu.compile_model(
        ov.Core(), separator_xml, device, gpu_precision="f32", cache_dir=cache_dir
    )
    try:
        if hasattr(compiled, "create_infer_request"):
            infer_request = compiled.create_infer_request()

            def submit(value):
                infer_request.start_async({0: value})

            def wait():
                infer_request.wait()
                return infer_request.get_output_tensor(0).data

            cleaned_16k = separate_with_module(
                samples, mod, lambda feats: compiled([feats])[0], submit=submit, wait=wait
            )
        else:
            cleaned_16k = separate_with_module(samples, mod, lambda feats: compiled([feats])[0])
    finally:
        del compiled
        gc.collect()
    return cleaned_16k, True


def analyze_request(request, args, device="CPU"):
    import openvino as ov

    audio_path = Path(request["audioPath"])
    models_dir = Path(request.get("modelsDir") or args.models)
    use_ser = bool(request.get("enableEmotion", True))
    use_sep = bool(request.get("enableSeparator", False))
    separator_xml = request.get("separatorXml")
    cache_dir = avatar_ov_gpu.ov_cache_dir(models_dir) if device != "CPU" else None

    samples = load_pcm_f32(audio_path)
    total_frames = max(1, int(np.floor((samples.size / SAMPLE_RATE) * FRAME_RATE - 1e-6)) + 1)
    separated = False
    if use_sep and separator_xml:
        progress("Separating speech", 0.05)
        samples, separated = maybe_separate_speech(samples, separator_xml, args.pack, device, cache_dir)

    progress("Detecting voice activity", 0.12)
    vad = run_silero_vad(samples, models_dir / "vad/model.onnx", total_frames)

    progress("Identifying main voice", 0.20)
    try:
        gate = avatar_speaker.track(samples, vad, models_dir / "speaker/model_fp16.onnx",
                                    CANCELLED, device, cache_dir, use_async=True)
    except InterruptedError:
        raise
    except Exception as err:
        print(f"Avatar speaker tracking skipped: {err}", file=sys.stderr, flush=True)
        gate = None
    if gate is not None:
        vad *= gate

    ctc_path, vocab_path = models_dir / "ctc/model_fp16.onnx", models_dir / "ctc/vocab.json"
    if not ctc_path.is_file() or not vocab_path.is_file():
        raise FileNotFoundError("Avatar AI speech model is not installed")
    vocab = json.loads(vocab_path.read_text(encoding="utf-8"))
    core = ov.Core()
    ctc_samples = int(round((CTC_CORE_SECONDS + 2.0 * CTC_CONTEXT_SECONDS) * SAMPLE_RATE))
    ctc_model, ctc_gpu = avatar_ov_gpu.compile_model(
        core, ctc_path, device, gpu_precision="f32", cache_dir=cache_dir, static_shape=[1, ctc_samples]
    )
    try:
        ctc_async = _create_async_requests(ctc_model, 2) if ctc_gpu else None
        seal, open_c, spread, round_c, words = run_ctc_windows(
            samples, _make_infer_fn(ctc_model), vocab, total_frames,
            ctc_samples if ctc_gpu else 0, async_requests=ctc_async
        )
    finally:
        del ctc_model
        gc.collect()

    if gate is not None:
        avatar_speaker.mask_audio(samples, gate)
        for curve in (seal, open_c, spread, round_c):
            curve *= gate
        words = avatar_speaker.main_words(words, gate)
    hap, ang, sad = (np.zeros_like(vad) for _ in range(3))
    ser_path, ser_cfg = models_dir / "ser/model_fp16.onnx", models_dir / "ser/config.json"
    ser_gpu = False
    if use_ser and ser_path.is_file() and ser_cfg.is_file():
        _, voiced_ser = _select_ser_windows(samples, vad, total_frames)
        if voiced_ser:
            id2label = json.loads(ser_cfg.read_text(encoding="utf-8")).get("id2label", {})
            ser_samples = int(round(SER_WINDOW_SECONDS * SAMPLE_RATE))
            ser_model, ser_batch = None, 0
            try:
                if device != "CPU" and len(voiced_ser) >= 4:
                    # Batched GPU, else the single-window GPU or CPU model compile_batched_model fell back to.
                    ser_model, ser_gpu, ser_batch = avatar_ov_gpu.compile_batched_model(
                        core, ser_path, device, batched_shape=[SER_BATCH_SIZE, ser_samples],
                        single_shape=[1, ser_samples], gpu_precision="f16", cache_dir=cache_dir
                    )
                if ser_batch > 1:
                    try:
                        hap, ang, sad = run_ser_windows(
                            samples, vad, None, id2label, total_frames, ser_samples,
                            batch_size=ser_batch, infer_batch_fn=_make_infer_fn(ser_model, batched=True)
                        )
                    except InterruptedError:
                        raise
                    except Exception as err:
                        print(f"Avatar SER batched fallback to B1: {err}", file=sys.stderr, flush=True)
                        ser_model, ser_batch = None, 0
                        gc.collect()
                if ser_batch <= 1:
                    if ser_model is None:
                        ser_model, ser_gpu = avatar_ov_gpu.compile_model(
                            core, ser_path, device, gpu_precision="f16", cache_dir=cache_dir, static_shape=[1, ser_samples]
                        )
                    hap, ang, sad = run_ser_windows(
                        samples, vad, _make_infer_fn(ser_model), id2label, total_frames,
                        ser_samples if ser_gpu else 0
                    )
            finally:
                ser_model = None
                gc.collect()
            if gate is not None:
                for curve in (hap, ang, sad):
                    curve *= gate
        else:
            progress("Analyzing speech emotion", 0.98)

    progress("Finalizing avatar speech track", 1.0)
    return dict(
        frameRate=FRAME_RATE,
        hardware="dGPU" if (ctc_gpu or ser_gpu) else "CPU",
        separated=separated,
        **({"mainVoice": quantize_curve(gate)} if gate is not None else {}),
        vad=quantize_curve(vad),
        seal=quantize_curve(seal),
        open=quantize_curve(open_c),
        spread=quantize_curve(spread),
        round=quantize_curve(round_c),
        hap=quantize_curve(hap),
        ang=quantize_curve(ang),
        sad=quantize_curve(sad),
        words=words,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pack", type=Path, required=True)
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--cpu", action="store_true")
    args = parser.parse_args()
    import openvino as ov

    device = avatar_ov_gpu.select_device(ov.Core(), force_cpu=args.cpu)
    emit(dict(ready=True, hardware="dGPU" if device != "CPU" else "CPU"))
    requests = queue.Queue(maxsize=1)

    def receive():
        while True:
            line = sys.stdin.buffer.readline(4_000_001)
            if not line or len(line) > 4_000_000 or not line.endswith(b"\n"):
                CANCELLED.set()
                requests.put(None)
                return
            requests.put(line)

    threading.Thread(target=receive, daemon=True).start()
    while not CANCELLED.is_set():
        line = requests.get()
        if line is None:
            break
        request = json.loads(line)
        if request.get("action") == "close":
            break
        try:
            with contextlib.redirect_stdout(sys.stderr):
                if request.get("action") != "analyze":
                    raise ValueError(f"Unsupported avatar AI action: {request.get('action')}")
                result = analyze_request(request, args, device)
            gc.collect()
            emit(dict(result=result))
        except Exception as error:
            gc.collect()
            emit(dict(error=str(error) or type(error).__name__))


if __name__ == "__main__":
    main()
