"""Intel discrete GPU OpenVINO discovery and safe compilation helpers."""
import ctypes
import os
from pathlib import Path
import stat
import sys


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


def preload_opencl(icd_path="/etc/OpenCL/vendors/intel.icd"):
    """Scope OpenCL to Intel's ICD on both ocl-icd and Khronos loaders and prefer system ocl-icd."""
    if sys.platform != "linux":
        return
    os.environ["OCL_ICD_VENDORS"] = icd_path
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
    icd_lib = _intel_icd_library(icd_path)
    if icd_lib:
        os.environ["OCL_ICD_FILENAMES"] = icd_lib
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
    """Compile on discrete Intel GPU with cache and automatic CPU fallback."""
    def load_model(use_static):
        if use_static and static_shape is not None:
            model = (
                core.read_model(str(model_or_path))
                if isinstance(model_or_path, (str, Path))
                else model_or_path
            )
            model.reshape({model.inputs[0].any_name: static_shape})
            return model
        return str(model_or_path) if isinstance(model_or_path, (str, Path)) else model_or_path

    if device != "CPU":
        gpu_cfg = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_PRECISION_HINT": gpu_precision}
        if cache_dir:
            gpu_cfg["CACHE_DIR"] = str(cache_dir)
        try:
            return core.compile_model(load_model(True), device, gpu_cfg), True
        except Exception as err:
            print(f"Avatar GPU compile fallback to CPU: {err}", file=sys.stderr, flush=True)

    cpu_cfg = {"PERFORMANCE_HINT": "LATENCY"}
    if cpu_threads is not None:
        cpu_cfg["INFERENCE_NUM_THREADS"] = int(cpu_threads)
    return core.compile_model(load_model(False), "CPU", cpu_cfg), False
