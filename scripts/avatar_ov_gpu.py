"""Intel discrete GPU OpenVINO discovery and safe compilation helpers."""
import ctypes
import os
from pathlib import Path
import stat
import sys


def preload_opencl():
    """Scope OpenCL to Intel's ICD and prefer system ocl-icd over CUDA's stub."""
    if sys.platform != "linux":
        return
    os.environ["OCL_ICD_VENDORS"] = "/etc/OpenCL/vendors/intel.icd"
    os.environ["CUDA_VISIBLE_DEVICES"] = ""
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


def ov_cache_dir(models_dir):
    """Return a private OpenVINO blob cache owned by the current effective UID."""
    try:
        euid = os.geteuid() if hasattr(os, "geteuid") else None
        if euid == 0:
            parent = Path.home() / ".cache"
            base = parent / "otc-avatar-ov"
        else:
            parent = Path(models_dir)
            base = parent / "ov-cache"
        for ancestor in (parent, base):
            if ancestor.is_symlink():
                return None
        base.mkdir(parents=True, exist_ok=True, mode=0o700)
        st = os.lstat(base)
        if not stat.S_ISDIR(st.st_mode):
            return None
        if euid is not None and (st.st_uid != euid or (st.st_mode & 0o022) != 0):
            return None
        return str(base)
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
