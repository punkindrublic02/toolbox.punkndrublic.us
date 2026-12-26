from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from datasets import load_dataset
from peft import LoraConfig, PeftModel, get_peft_model
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    DataCollatorForLanguageModeling,
    Trainer,
    TrainingArguments,
)


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BASE_MODEL = "Qwen/Qwen2.5-1.5B-Instruct"
DEFAULT_TRAIN = ROOT / "local-ai" / "training" / "stfc-ai-assist-sft.jsonl"
DEFAULT_EVAL = ROOT / "local-ai" / "training" / "stfc-ai-assist-eval.jsonl"
DEFAULT_OUT = ROOT / "local-ai" / "models" / "stfc-assist-lora"
DEFAULT_MERGED = ROOT / "local-ai" / "models" / "stfc-assist-hf-tuned"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fine-tune STFC AI Assist with LoRA.")
    parser.add_argument("--base-model", default=DEFAULT_BASE_MODEL)
    parser.add_argument("--train-file", default=str(DEFAULT_TRAIN))
    parser.add_argument("--eval-file", default=str(DEFAULT_EVAL))
    parser.add_argument("--output-dir", default=str(DEFAULT_OUT))
    parser.add_argument("--merged-dir", default=str(DEFAULT_MERGED))
    parser.add_argument("--max-length", type=int, default=1536)
    parser.add_argument("--max-steps", type=int, default=120)
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--skip-merge", action="store_true")
    return parser.parse_args()


def format_chat(tokenizer: AutoTokenizer, messages: list[dict[str, str]]) -> str:
    if hasattr(tokenizer, "apply_chat_template"):
        return tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=False,
        )
    parts: list[str] = []
    for message in messages:
        role = message.get("role", "user").upper()
        content = message.get("content", "").strip()
        if content:
            parts.append(f"{role}:\n{content}")
    return "\n\n".join(parts)


def main() -> None:
    args = parse_args()
    train_file = Path(args.train_file)
    eval_file = Path(args.eval_file)
    output_dir = Path(args.output_dir)
    merged_dir = Path(args.merged_dir)

    if not train_file.exists():
        raise FileNotFoundError(f"Training file not found: {train_file}")

    tokenizer = AutoTokenizer.from_pretrained(args.base_model, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    data_files = {"train": str(train_file)}
    if eval_file.exists() and eval_file.stat().st_size > 0:
        data_files["eval"] = str(eval_file)

    dataset = load_dataset("json", data_files=data_files)

    def tokenize(row: dict) -> dict:
        text = format_chat(tokenizer, row["messages"])
        encoded = tokenizer(
            text,
            truncation=True,
            max_length=args.max_length,
            padding=False,
        )
        encoded["labels"] = encoded["input_ids"].copy()
        return encoded

    tokenized = dataset.map(
        tokenize,
        remove_columns=dataset["train"].column_names,
        desc="Tokenizing STFC examples",
    )

    dtype = torch.bfloat16 if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else torch.float16
    model = AutoModelForCausalLM.from_pretrained(
        args.base_model,
        torch_dtype=dtype if torch.cuda.is_available() else torch.float32,
        device_map="auto" if torch.cuda.is_available() else None,
        trust_remote_code=True,
    )
    model.config.use_cache = False
    if hasattr(model, "gradient_checkpointing_enable"):
        model.gradient_checkpointing_enable()

    lora_config = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=[
            "q_proj",
            "k_proj",
            "v_proj",
            "o_proj",
            "gate_proj",
            "up_proj",
            "down_proj",
        ],
    )
    model = get_peft_model(model, lora_config)
    model.print_trainable_parameters()

    training_args = TrainingArguments(
        output_dir=str(output_dir),
        overwrite_output_dir=True,
        max_steps=args.max_steps,
        num_train_epochs=args.epochs,
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=args.learning_rate,
        warmup_ratio=0.05,
        logging_steps=5,
        save_steps=max(25, args.max_steps // 2),
        eval_strategy="steps" if "eval" in tokenized else "no",
        eval_steps=max(25, args.max_steps // 2),
        save_total_limit=2,
        bf16=(dtype is torch.bfloat16),
        fp16=(dtype is torch.float16 and torch.cuda.is_available()),
        gradient_checkpointing=True,
        report_to=[],
        dataloader_num_workers=0,
    )

    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=tokenized["train"],
        eval_dataset=tokenized.get("eval"),
        data_collator=DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False),
    )
    trainer.train()
    trainer.save_model(str(output_dir))
    tokenizer.save_pretrained(str(output_dir))

    summary = {
        "base_model": args.base_model,
        "train_file": str(train_file),
        "eval_file": str(eval_file) if eval_file.exists() else None,
        "output_dir": str(output_dir),
        "merged_dir": str(merged_dir),
        "max_steps": args.max_steps,
        "max_length": args.max_length,
        "dtype": "bf16" if dtype is torch.bfloat16 else "fp16" if dtype is torch.float16 else "fp32",
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "stfc_training_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    if args.skip_merge:
        return

    del trainer
    del model
    if torch.cuda.is_available():
        torch.cuda.empty_cache()

    base = AutoModelForCausalLM.from_pretrained(
        args.base_model,
        torch_dtype=dtype if torch.cuda.is_available() else torch.float32,
        device_map="auto" if torch.cuda.is_available() else None,
        trust_remote_code=True,
    )
    merged = PeftModel.from_pretrained(base, str(output_dir))
    merged = merged.merge_and_unload()
    merged_dir.mkdir(parents=True, exist_ok=True)
    merged.save_pretrained(str(merged_dir), safe_serialization=True)
    tokenizer.save_pretrained(str(merged_dir))
    (merged_dir / "stfc_training_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
