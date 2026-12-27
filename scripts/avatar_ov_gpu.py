"""Intel discrete GPU OpenVINO discovery and safe compilation helpers."""
import ctypes
import gc
import os
from pathlib import Path
import stat
import sys
import traceback


_SYSTEM_INTEL_ICDS = (
    "/etc/OpenCL/vendors/intel.icd",
    "/usr/share/OpenCL/vendors/intel.icd",
)


def _intel_icd_library(icd_path="/etc/OpenCL/vendors/intel.icd"):
    """Return the first non-empty ICD library path from intel.icd if it is a regular file."""
    try:
        st = os.lstat(icd_path)
        if not stat.S_ISREG(st.st_mode):
            return None
        with open(icd_path, "r", encoding="utf-8") as handle:
            for line in handle:
                candidate = line.strip()
                if candidate:
                    return candidate
    except OSError:
        pass
    return None


def preload_opencl(icd_path=None):
    """Scope OpenCL to Intel's ICD on both ocl-icd and Khronos loaders and prefer system ocl-icd."""
    if sys.platform != "linux":
        return
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    if icd_path is not None:
        chosen_icd = icd_path
        chosen_lib = _intel_icd_library(icd_path)
        os.environ["OCL_ICD_VENDORS"] = chosen_icd
        if chosen_lib:
            os.environ["OCL_ICD_FILENAMES"] = chosen_lib
    else:
        for candidate in _SYSTEM_INTEL_ICDS:
            chosen_lib = _intel_icd_library(candidate)
            if chosen_lib:
                os.environ["OCL_ICD_VENDORS"] = candidate
                os.environ["OCL_ICD_FILENAMES"] = chosen_lib
                break
    for path in ("/usr/lib/x86_64-linux-gnu/libOpenCL.so.1", "/usr/lib64/libOpenCL.so.1"):
        if os.path.isfile(path):
            try:
                ctypes.CDLL(path, mode=ctypes.RTLD_GLOBAL)
            except OSError:
                pass
            break


def select_device(core, force_cpu=False):
    """Select an Intel discrete GPU when present; keep slow integrated GPUs on CPU."""
    if force_cpu:
        return "CPU"
    for name in getattr(core, "available_devices", ()):
        if not str(name).startswith("GPU"):
            continue
        try:
            full_name = str(core.get_property(name, "FULL_DEVICE_NAME")).upper()
            dev_type = str(core.get_property(name, "DEVICE_TYPE")).upper()
        except Exception:
            continue
        if "INTEL" in full_name and "DISCRETE" in dev_type:
            return str(name)
    return "CPU"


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


def ov_cache_dir(models_dir, *, root_cache_base=Path("/var/cache/one-track-cat/ov-cache")):
    """Return a private 0700 OpenVINO blob cache owned by the current effective UID."""
    try:
        euid = os.geteuid() if hasattr(os, "geteuid") else None
        if euid == 0:
            base = Path(root_cache_base)
            return _ensure_private_dirs(base.parent.parent, (base.parent.name, base.name, "avatar"), euid)
        return _ensure_private_dirs(Path(models_dir), ("ov-cache",), euid)
    except OSError:
        return None


def _load_shaped_model(core, model_or_path, shape):
    if shape is not None:
        model = (
            core.read_model(str(model_or_path))
            if isinstance(model_or_path, (str, Path))
            else model_or_path
        )
        model.reshape({model.inputs[0].any_name: shape})
        return model
    return str(model_or_path) if isinstance(model_or_path, (str, Path)) else model_or_path


def _gpu_compile_candidates(static_shape, cache_dir, fallback_static_shape=None):
    """Build ordered (shape, cache_dir) GPU compile attempts before falling back to CPU."""
    attempts = [(static_shape, cache_dir)]
    if fallback_static_shape is not None and fallback_static_shape != static_shape:
        attempts.append((fallback_static_shape, cache_dir))
        if cache_dir:
            attempts.append((fallback_static_shape, None))
    elif cache_dir:
        attempts.append((static_shape, None))
    return attempts


def compile_batched_model(
    core,
    model_or_path,
    device,
    *,
    batched_shape,
    single_shape,
    gpu_precision="f32",
    cpu_threads=None,
    cache_dir=None,
):
    """Compile batched GPU -> single GPU (cached then uncached) -> variable CPU.

    Returns ``(compiled, used_gpu, batch_size)`` where ``batch_size`` is 0 on CPU.
    """
    if device != "CPU":
        last_err = ""
        for shape, attempt_cache in _gpu_compile_candidates(batched_shape, cache_dir, single_shape):
            gpu_cfg = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_PRECISION_HINT": gpu_precision}
            if attempt_cache:
                gpu_cfg["CACHE_DIR"] = str(attempt_cache)
            try:
                compiled = core.compile_model(_load_shaped_model(core, model_or_path, shape), device, gpu_cfg)
                return compiled, True, int(shape[0])
            except Exception as err:
                last_err = str(err)
                traceback.clear_frames(err.__traceback__)
            gc.collect()
        print(f"Avatar GPU compile fallback to CPU: {last_err}", file=sys.stderr, flush=True)

    cpu_cfg = {"PERFORMANCE_HINT": "LATENCY"}
    if cpu_threads is not None:
        cpu_cfg["INFERENCE_NUM_THREADS"] = int(cpu_threads)
    return core.compile_model(_load_shaped_model(core, model_or_path, None), "CPU", cpu_cfg), False, 0


def compile_model(
    core,
    model_or_path,
    device,
    *,
    gpu_precision="f32",
    cpu_threads=None,
    cache_dir=None,
    static_shape=None,
):
    """Compile on discrete Intel GPU with cache retry and automatic CPU fallback."""
    if device != "CPU":
        last_err = ""
        for shape, attempt_cache in _gpu_compile_candidates(static_shape, cache_dir):
            gpu_cfg = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_PRECISION_HINT": gpu_precision}
            if attempt_cache:
                gpu_cfg["CACHE_DIR"] = str(attempt_cache)
            try:
                return core.compile_model(_load_shaped_model(core, model_or_path, shape), device, gpu_cfg), True
            except Exception as err:
                last_err = str(err)
                traceback.clear_frames(err.__traceback__)
            gc.collect()
        print(f"Avatar GPU compile fallback to CPU: {last_err}", file=sys.stderr, flush=True)

    cpu_cfg = {"PERFORMANCE_HINT": "LATENCY"}
    if cpu_threads is not None:
        cpu_cfg["INFERENCE_NUM_THREADS"] = int(cpu_threads)
    return core.compile_model(_load_shaped_model(core, model_or_path, None), "CPU", cpu_cfg), False
