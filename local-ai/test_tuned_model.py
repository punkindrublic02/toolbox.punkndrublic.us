from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MODEL = ROOT / "local-ai" / "models" / "stfc-assist-hf-tuned"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Test the tuned STFC HF model.")
    parser.add_argument("--model-dir", default=str(DEFAULT_MODEL))
    parser.add_argument(
        "--question",
        default="What should I learn from battle 119197?",
    )
    parser.add_argument(
        "--context",
        default="No local-sync evidence was supplied.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    model_dir = Path(args.model_dir)
    tokenizer = AutoTokenizer.from_pretrained(str(model_dir), trust_remote_code=True)
    model = AutoModelForCausalLM.from_pretrained(
        str(model_dir),
        torch_dtype=torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float16,
        device_map="auto" if torch.cuda.is_available() else None,
        trust_remote_code=True,
    )

    messages = [
        {
            "role": "system",
            "content": (
                "You are STFC AI Assist. Use only the supplied STFC database evidence. "
                "If evidence is missing, say that plainly."
            ),
        },
        {
            "role": "user",
            "content": "\n".join([
                "QUESTION:",
                args.question,
                "",
                "LOCAL_SYNC_CONTEXT:",
                args.context,
            ]),
        },
    ]
    prompt = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
    with torch.no_grad():
        output = model.generate(
            **inputs,
            max_new_tokens=180,
            do_sample=False,
            pad_token_id=tokenizer.eos_token_id,
        )
    generated = output[0][inputs["input_ids"].shape[-1] :]
    print(tokenizer.decode(generated, skip_special_tokens=True).strip())


if __name__ == "__main__":
    main()
