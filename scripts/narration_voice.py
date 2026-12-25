"""Load the reviewed VoxCPM2 OpenVINO adapter, shared by runtime and probes."""
import atexit
import hashlib
import importlib.util
import os
import shutil
import sys
import tempfile
from functools import lru_cache
from pathlib import Path

import numpy as np


# The causal VAE needs five preceding four-frame patches plus the current one
# when decoding a streaming chunk. Batching 16 newly predicted patches per VAE
# call cuts decoder launches 16x while keeping bounded memory and left context.
STREAMING_PREFIX_LEN = 6
VAE_BLOCK_PATCHES = 16
# The adapter compiles a static-shape VAE decoder for each latent width in its VAE_STREAM_WIDTHS (4, 8, 12, 16: one to
# four patches of four frames). A block decode holds the left context plus the new patches, and a phrase has at least
# min_len + 2 = 4 patches (its stop rule is `i > min_len`), so a decode is never narrower than 16; 16 itself occurs for a
# four-patch phrase without continuation context (styled and designed voices). Compiling only that one keeps every decode
# on the graph it used before and skips three compiles and their device memory on each voice model load.
REACHABLE_VAE_STREAM_WIDTHS = (16,)


def cache_encoded_wav(model):
    """Cache two stable per-model VAE prompt encodings.

    The upstream encoder can reuse its inference output buffer, so retain a
    copy and return a fresh copy to keep callers from mutating the cache.
    """
    encode_wav = model.encode_wav

    @lru_cache(maxsize=2)
    def cached(wav_path, padding_mode, stamp):
        return np.array(encode_wav(wav_path, padding_mode), copy=True)

    def encode(wav_path, padding_mode="right"):
        # A restored/replaced reference may keep its path; do not reuse old audio.
        try:
            info = Path(wav_path).stat()
            stamp = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        except OSError:
            stamp = None
        return cached(wav_path, padding_mode, stamp).copy()

    model.encode_wav = encode
    return model


@lru_cache(maxsize=1)
def use_private_numba_cache():
    """Give numba a private scratch directory outside the voice pack, removed at exit.

    The adapter's librosa declares cache=True numba functions; without NUMBA_CACHE_DIR numba creates __pycache__
    beside their sources, inside the pack and as root when the worker is elevated. pkexec clears the environment,
    so the worker sets the variable itself. librosa.load compiles none of those functions, so the directory only
    ever holds empty folders: nothing is worth keeping between runs.
    """
    path = tempfile.mkdtemp(prefix="otc-numba-")
    atexit.register(shutil.rmtree, path, ignore_errors=True)
    os.environ["NUMBA_CACHE_DIR"] = path


def load_voxcpm_helper(path):
    expected = "8dcaf5e9964f876921d24362fea2e2db7117a6facfcaa2c0082cc4600d2d243f"
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError("VoxCPM2 OpenVINO helper does not match the reviewed upstream revision")
    spec = importlib.util.spec_from_file_location("voxcpm2_tts_helper", path)
    if spec is None or spec.loader is None:
        raise ValueError("Could not load the pinned VoxCPM2 adapter")
    # Before the adapter imports librosa: numba picks the cache directory when librosa declares its functions.
    use_private_numba_cache()
    helper = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = helper
    spec.loader.exec_module(helper)
    helper.VAE_STREAM_WIDTHS = REACHABLE_VAE_STREAM_WIDTHS
    return helper
