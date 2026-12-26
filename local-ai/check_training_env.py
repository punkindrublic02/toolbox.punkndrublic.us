import sys


print("python", sys.version)

for name in [
    "torch",
    "transformers",
    "datasets",
    "peft",
    "trl",
    "accelerate",
    "optimum",
    "openvino",
    "nncf",
]:
    try:
        module = __import__(name)
        print(name, getattr(module, "__version__", "ok"))
    except Exception as exc:
        print(name, "MISSING", str(exc).splitlines()[0])

try:
    import torch

    print("cuda_available", torch.cuda.is_available())
    print("cuda_version", getattr(torch.version, "cuda", None))
    print("device_count", torch.cuda.device_count())
    if torch.cuda.is_available():
        print("device_name", torch.cuda.get_device_name(0))
except Exception as exc:
    print("torch_check_failed", exc)
