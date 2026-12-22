"""Conservative main speaker tracking on 16 kHz PCM and a 100 Hz Silero track."""
import gc

import numpy as np

import avatar_ov_gpu

BATCH = 8


def windows(vad):
    """Separate short pauses, then sample overlapping views even inside continuous speech."""
    edges = np.flatnonzero(np.diff(np.r_[False, vad > 0.35, False]))
    if not edges.size:
        return
    starts, ends = edges[::2], edges[1::2]
    gaps = starts[1:] - ends[:-1] > 12
    for a, b in zip(starts[np.r_[True, gaps]], ends[np.r_[gaps, True]]):
        if b - a < 16:
            continue
        width = min(145, b - a)
        offsets = np.linspace(a, b - width, 1 + (b - a - width + 49) // 50).round().astype(int)
        for i, start in enumerate(offsets):
            left = a if i == 0 else (offsets[i - 1] + start + width) // 2
            right = b if i + 1 == len(offsets) else (start + offsets[i + 1] + width) // 2
            yield start, start + width, left, right


def mel_filters():
    freq = np.log1p(np.arange(257) * (16000 / 512 / 700))
    bins = np.linspace(np.log1p(20 / 700), freq[-1], 82)
    return np.maximum(0, 1 - np.abs(freq[:, None] - bins[1:-1]) / (bins[1] - bins[0])).astype('f')


def fbank(pcm, bank, window):
    # Kaldi snip-edges, no dither, per-frame DC removal, pre-emphasis and Povey window.
    x = np.lib.stride_tricks.sliding_window_view(pcm, 400)[::160]
    x = (x - x.mean(axis=1, keepdims=True)) * 32768
    x[:, 1:] -= 0.97 * x[:, :-1]
    x[:, 0] *= 0.03
    power = np.abs(np.fft.rfft(x * window, 512)) ** 2
    return np.log(np.maximum(power @ bank, np.finfo(np.float32).eps))


def _fill_encode_batch(batch, samples, group, bank, window, speed):
    for row, (a, b, _, _) in zip(batch, group):
        pcm = samples[a * 160:b * 160]
        if speed != 1:
            pcm = np.interp(np.arange(0, len(pcm), speed), np.arange(len(pcm)), pcm).astype('f')
        feats = fbank(pcm, bank, window)
        # The CAM pooling kernel requires 100 frames after stride 2.
        row[:] = (feats - feats.mean(axis=0))[np.arange(200) % len(feats)]
    if len(group) < len(batch):
        batch[len(group):] = 0.0


def encode(samples, spans, compiled, cancelled, speed=1.0, *, use_async=False):
    bank = mel_filters()
    window = (np.hanning(400) ** 0.85).astype('f')
    vectors = np.empty((len(spans), 192), dtype='f')
    request = None
    if use_async and hasattr(compiled, "create_infer_request"):
        candidate = compiled.create_infer_request()
        if hasattr(candidate, "start_async") and hasattr(candidate, "wait"):
            request = candidate
    if request is None:
        batch = np.zeros((BATCH, 200, 80), dtype='f')
        for pos in range(0, len(spans), BATCH):
            if cancelled.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            group = spans[pos:pos + BATCH]
            _fill_encode_batch(batch, samples, group, bank, window, speed)
            vectors[pos:pos + len(group)] = compiled([batch])[0][:len(group)]
        return vectors

    # Double-buffer input batches so host filterbank prep overlaps dGPU CAM++ inference.
    buffers = (np.zeros((BATCH, 200, 80), dtype='f'), np.zeros((BATCH, 200, 80), dtype='f'))
    in_flight = None
    slot = 0
    try:
        for pos in range(0, len(spans), BATCH):
            if cancelled.is_set():
                raise InterruptedError("Avatar AI analysis cancelled")
            group = spans[pos:pos + BATCH]
            buf = buffers[slot]
            _fill_encode_batch(buf, samples, group, bank, window, speed)
            if in_flight is not None:
                prev_pos, prev_count = in_flight
                in_flight = None
                request.wait()
                vectors[prev_pos:prev_pos + prev_count] = np.array(
                    request.get_output_tensor(0).data[:prev_count], copy=True
                )
            request.start_async({0: buf})
            in_flight = (pos, len(group))
            slot ^= 1
        if in_flight is not None:
            prev_pos, prev_count = in_flight
            in_flight = None
            request.wait()
            vectors[prev_pos:prev_pos + prev_count] = np.array(
                request.get_output_tensor(0).data[:prev_count], copy=True
            )
    finally:
        if in_flight is not None:
            try:
                request.wait()
            except Exception:
                pass
    return vectors


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-8)


def _opening_cluster(spans, margin, reliable, weights):
    """Identify the speaker holding the earliest confident turn in the opening 30 seconds."""
    early = reliable & (np.abs(margin) > 0.25) & (spans[:, 0] < 3000)
    if not early.any():
        return None
    indices = np.flatnonzero(early)
    opener_side = 0 if margin[indices[0]] >= 0 else 1
    side_mask = early & ((margin >= 0) if opener_side == 0 else (margin < 0))
    return opener_side if weights[side_mask].sum() >= 100 else None


def split(vectors, spans, vad, level, prefer_opener=True):
    """Propose two modes, accepting only recurring, well-separated foreground/background speech."""
    a, b, left, right = spans.T
    reliable = b - a >= 85
    if reliable.sum() < 16 or not (np.isfinite(vectors).all() and np.isfinite(level).all()):
        return None
    x = unit(vectors)
    z = x[reliable]
    # PCA seed on 192x192 covariance, never a clip-length squared affinity matrix.
    centered = z - z.mean(0)
    axis = np.linalg.eigh(centered.T @ centered)[1][:, -1]
    group = centered @ axis > 0
    for _ in range(20):
        if min(group.sum(), (~group).sum()) < 6:
            return None
        centers = unit(np.stack([z[~group].mean(0), z[group].mean(0)]))
        updated = z @ (centers[1] - centers[0]) > 0
        if np.array_equal(updated, group):
            break
        group = updated
    else:
        return None
    if centers[0] @ centers[1] > 0.40:
        return None

    sims = x @ centers.T
    margin = sims[:, 0] - sims[:, 1]
    # Only disjoint owned frames count toward duration, even for overlapping views.
    cumulative = np.r_[0, np.cumsum(vad, dtype=np.float64)]
    weights = cumulative[right] - cumulative[left]
    duration, foreground = [], []
    for i, side in enumerate((margin >= 0, margin < 0)):
        members = reliable & side
        if np.median(sims[members, i]) < 0.50 or np.median(abs(margin[members])) < 0.30:
            return None
        confident = members & (abs(margin) > 0.25)
        if weights[confident].sum() < max(600, weights.sum() * 0.08):
            return None
        duration.append(weights[side].sum())
        foreground.append(np.median(level[confident]))
    # A single inserted line or a contiguous change of recording conditions is insufficient.
    labels = margin[reliable & (abs(margin) > 0.25)] > 0
    if np.count_nonzero(np.diff(labels)) < 4:
        return None
    dominant = int(np.argmax(duration))
    opener = _opening_cluster(spans, margin, reliable, weights) if prefer_opener else None
    total_duration = duration[0] + duration[1]
    if (opener is not None and opener != dominant and total_duration > 0 and
            duration[opener] >= 0.35 * total_duration and
            foreground[dominant] - foreground[opener] <= 9):
        main = opener
    else:
        main = dominant
        if duration[main] < 1.2 * duration[1 - main] or foreground[main] - foreground[1 - main] < 5:
            return None
    return sims[:, [main, 1 - main]]


def periodicity(samples, spans):
    """Require actual periodic speech on both sides. Whisper and noise can cluster very tightly."""
    voiced = []
    for a, b, _, _ in spans:
        frames = np.lib.stride_tricks.sliding_window_view(samples[a * 160:b * 160], 800)[::800, ::2]
        frames = frames - frames.mean(1, keepdims=True)
        ac = np.fft.irfft(abs(np.fft.rfft(frames, 640)) ** 2)
        voiced.append(np.mean(ac[:, 18:110].max(1) > 0.5 * (ac[:, 0] + 1e-9)))
    return np.mean(voiced)


def envelope(reject):
    # Debounce 10 ms decisions, then fade over 80 ms on the kept side of a handoff.
    mask = np.convolve(np.pad(reject, 7, mode="edge"), np.ones(15), "valid") >= 8
    distance = np.arange(len(mask))
    previous = np.maximum.accumulate(np.where(mask, distance, -8))
    upcoming = np.minimum.accumulate(np.where(mask, distance, len(mask) + 8)[::-1])[::-1]
    t = np.minimum(1, np.minimum(distance - previous, upcoming - distance) / 8)
    return (t * t * (3 - 2 * t)).astype(np.float32)


def distinct_voices(samples, spans, sims, compiled, cancelled, *, use_async=False):
    # A single voice changing register and gain can produce two confident clusters.
    # Veto a split if modest opposing speed shifts make their timbres match.
    main, other = sims.T
    pairs = []
    for diff in (main - other, other - main):
        confident = spans[(diff > 0.30) & (spans[:, 1] - spans[:, 0] >= 85)]
        if len(confident) < 6 or periodicity(samples, confident) < 0.35:
            return False
        probe = confident[np.linspace(0, len(confident) - 1, 16).round().astype(int)]
        pairs.append([unit(unit(encode(samples, probe, compiled, cancelled, speed, use_async=use_async)
                                if use_async else encode(samples, probe, compiled, cancelled, speed)).mean(0))
                      for speed in (0.85, 1.15)])
    return all(x @ y < 0.60 for x, y in zip(pairs[0], reversed(pairs[1])))


def speaker_gate(samples, vad, spans, sims):
    main, other = sims.T
    # Local energy can refine mixed windows only when both microphones have distinct levels.
    n = len(samples) // 160
    frames = samples[:160 * n].reshape(n, 160)
    power = np.einsum('ij,ij->i', frames, frames) / 160
    db = 10 * np.log10(np.convolve(np.pad(power, (22, 22 + len(vad) - n)), np.ones(45) / 45, 'valid') + 1e-12)
    margin = np.zeros_like(vad)
    for (_, _, left, right), score in zip(spans, main - other):
        margin[left:right] = score
    strong = vad > 0.50
    levels = [db[strong & (side > 0.30)] for side in (margin, -margin)]
    if not all(len(side) for side in levels):
        return None
    near, far = map(np.median, levels)
    reject = np.zeros(len(vad), dtype=bool)
    for (_, _, left, right), m, s in zip(spans, main, other):
        if s > m:
            reject[left:right] = True
        elif near - far >= 9 and m < 0.50:
            reject[left:right] = db[left:right] < far + 3
    # Cover Silero onset lag and release tails without swallowing a neighboring owned turn.
    padded = np.convolve(reject, np.ones(25), 'same') > 0
    return envelope(reject | (padded & (margin == 0)))


def track(samples, vad, model_path, cancelled, device="CPU", cache_dir=None, *, use_async=False):
    if not model_path.is_file() or np.count_nonzero(vad > 0.5) < 1600:
        return None
    spans = np.asarray(list(windows(vad)))
    if len(spans) < 16:
        return None
    import openvino as ov

    level = np.array([10 * np.log10(np.mean(samples[a * 160:b * 160] ** 2) + 1e-12)
                      for a, b, _, _ in spans])
    core = ov.Core()
    model = core.read_model(model_path)
    model.reshape([BATCH, 200, 80])
    compiled, on_gpu = avatar_ov_gpu.compile_model(
        core, model, device, gpu_precision="f16", cpu_threads=8, cache_dir=cache_dir
    )
    del model
    async_gpu = bool(use_async and on_gpu)
    try:
        vectors = (encode(samples, spans, compiled, cancelled, use_async=True)
                   if async_gpu else encode(samples, spans, compiled, cancelled))
        sims = split(vectors, spans, vad, level)
        if sims is None or not (distinct_voices(samples, spans, sims, compiled, cancelled, use_async=True)
                                if async_gpu else distinct_voices(samples, spans, sims, compiled, cancelled)):
            return None
    finally:
        del compiled, core
        gc.collect()
    return speaker_gate(samples, vad, spans, sims)


def main_words(words, gate):
    """Reject straddling words before profanity matching or span merging."""
    if gate is None:
        return words
    # CTC spikes can trail actual onsets and the context may straddle a handoff.
    kept = []
    for word in words:
        start = max(0, int(word["start"] * 100))
        end = max(start + 1, int(np.ceil(word["end"] * 100)))
        if start < len(gate) and np.min(gate[max(0, start - 20):end + 20]) >= 0.8:
            kept.append(word)
    return kept


def mask_audio(samples, gate):
    """Prevent a rejected neighbor coloring a retained three-second emotion window."""
    n = len(samples) // 160
    frames = samples[:160 * n].reshape(n, 160)
    frames *= gate[:n, None]
    if n < len(gate):
        samples[160 * n:] *= gate[n]
