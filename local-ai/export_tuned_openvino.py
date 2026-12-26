from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL = ROOT / "local-ai" / "models" / "stfc-assist-hf-tuned"
DEFAULT_OUT = ROOT / "local-ai" / "models" / "stfc-assist-openvino-tuned"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Export tuned STFC model to OpenVINO.")
    parser.add_argument("--model-dir", default=str(DEFAULT_MODEL))
    parser.add_argument("--output-dir", default=str(DEFAULT_OUT))
    parser.add_argument("--task", default="text-generation-with-past")
    parser.add_argument("--weight-format", default="int4")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    model_dir = Path(args.model_dir)
    output_dir = Path(args.output_dir)
    if not model_dir.exists():
        raise FileNotFoundError(f"Merged tuned model not found: {model_dir}")

    if output_dir.exists():
        shutil.rmtree(output_dir)

    command = [
        sys.executable,
        "-m",
        "optimum.exporters.openvino",
        "--model",
        str(model_dir),
        "--task",
        args.task,
        "--weight-format",
        args.weight_format,
        str(output_dir),
    ]
    print("Running:", " ".join(command), flush=True)
    subprocess.check_call(command)
    print(f"Exported OpenVINO model to {output_dir}", flush=True)


if __name__ == "__main__":
    main()
