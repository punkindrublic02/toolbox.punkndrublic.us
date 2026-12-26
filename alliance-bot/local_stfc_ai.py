import os
import re
from pathlib import Path
from threading import Lock

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

try:
    import openvino_genai as ov_genai
except ImportError as exc:
    raise RuntimeError(
        "openvino-genai is required. Install it in openvino_env before starting this service."
    ) from exc


MODEL_PATH = Path(
    os.getenv("STFC_LOCAL_AI_MODEL", str(Path(__file__).parent / "qwen2_5_npu"))
)
PREFERRED_DEVICE = os.getenv("STFC_LOCAL_AI_DEVICE", "NPU").upper()
PORT = int(os.getenv("STFC_LOCAL_AI_PORT", "8082"))
MAX_FACT_CHARS = int(os.getenv("STFC_LOCAL_AI_MAX_FACT_CHARS", "1200"))
MAX_NEW_TOKENS = int(os.getenv("STFC_LOCAL_AI_MAX_NEW_TOKENS", "500"))
MAX_NEW_TOKENS_HARD = int(os.getenv("STFC_LOCAL_AI_MAX_NEW_TOKENS_HARD", "700"))
MAX_PROMPT_LEN = int(os.getenv("STFC_LOCAL_AI_MAX_PROMPT_LEN", "2048"))
USE_RULES_FALLBACK = os.getenv("STFC_LOCAL_AI_RULES_FALLBACK", "false").lower() in {"1", "true", "yes", "on"}

app = FastAPI(title="STFC AI Assist Local STFC AI")
generation_lock = Lock()
pipeline = None
active_device = ""

SYSTEM_PROMPT = """You are STFC AI Assist, a concise STFC assistant connected to live MCP facts.

Rules:
- Use only supplied facts for STFC claims and preserve names, ids, units, and winners.
- Do not claim causation or rate a number without a supplied comparison or rule.
- Mitigation is damage prevented; exchange ratio is damage dealt divided by player damage taken.
- Never describe damage, repair, hull, or shield values as currency or credits.
- Treat n=1 as one observation, honor quality warnings, and do not invent missing facts.
- For ordinary conversation, answer naturally without pretending to have live facts not supplied.
Stay under 900 characters."""


class ChatRequest(BaseModel):
    prompt: str
    facts: str = ""
    max_new_tokens: int | None = None
    max_tokens: int | None = None
    temperature: float | None = None


def parse_fields(line: str) -> dict[str, str]:
    fields: dict[str, str] = {}
    for part in line.split("|"):
        part = part.strip()
        if "=" not in part:
            continue
        key, value = part.split("=", 1)
        fields[key.strip()] = value.strip()
    return fields


def evidence_battle_answer(question: str, facts: str) -> str | None:
    lines = [line.strip() for line in facts.splitlines() if line.strip().startswith("battle=")]
    if not lines:
        return None

    requested = re.search(r"\b(?:battle|event|#)\s*#?\s*(\d{3,})\b", question, re.I)
    selected = lines[0]
    if requested:
        event_id = requested.group(1)
        selected = next((line for line in lines if line.startswith(f"battle={event_id} ")), selected)

    row = parse_fields(selected)
    battle_id = row.get("battle", "unknown")
    quality = row.get("quality", "unknown")
    warnings = row.get("warnings", "")
    evidence_note = row.get("evidence_note", "")

    if "do not use as evidence" in evidence_note.lower() or quality.lower().startswith("bad"):
        details = []
        if quality != "unknown":
            details.append(f"quality is {quality}")
        if warnings:
            details.append(f"warnings: {warnings.rstrip(';')}")
        reason = "; ".join(details) if details else "the evidence packet rejects it"
        return (
            f"Conclusion: Do not use battle {battle_id} to judge the build.\n"
            f"Evidence:\n- {reason}.\n"
            f"Limits: Re-parse the battle or use a good-quality battle with attack events and identified ships."
        )

    winner = row.get("winner", "unknown")
    dealt = row.get("dealt", "n/a")
    taken = row.get("player_taken", "n/a")
    exchange = row.get("exchange", "n/a")
    mitigation = row.get("mitigation", "n/a")
    hull = row.get("player_hull", "n/a")
    target_hull = row.get("target_hull", "n/a")
    repaired = row.get("repaired", "n/a")

    asks_why = bool(re.search(r"\b(why|cause|reason)\b", question, re.I))
    conclusion = f"Battle {battle_id} records {winner} as the winner."
    limits = (
        "Limits: This single battle shows the result, but it does not prove which crew, buff, or mechanic caused it."
        if asks_why
        else ""
    )

    evidence = [
        f"Damage dealt {dealt}; player damage taken {taken}; exchange ratio {exchange}.",
        f"Player mitigation {mitigation}; hull {hull}; repaired {repaired}.",
        f"Target hull {target_hull}; evidence quality {quality}.",
    ]
    return "\n".join(
        [f"Conclusion: {conclusion}", "Evidence:", *(f"- {item}" for item in evidence), limits]
    ).strip()


def observed_crew_answer(question: str, facts: str) -> str | None:
    if "Observed crew performance rows" not in facts:
        return None

    rows = []
    for line in facts.splitlines():
        match = re.match(r"^\d+\.\s+(.*?)\s+\|\s+(.*)$", line.strip())
        if not match:
            continue
        rows.append((match.group(1).strip(), parse_fields(match.group(2))))

    if not rows:
        return None

    crew, top = rows[0]
    sample = top.get("n", "n/a")
    damage = top.get("dmg_round", "n/a")
    exchange = top.get("exchange", "n/a")
    sample_number = int(sample) if sample.isdigit() else 0

    if sample_number < 3:
        conclusion = f"{crew} is the top observed row, but it is not proven best."
        limits = f"Limits: Its sample size is only n={sample}; collect at least several comparable battles."
    else:
        conclusion = f"{crew} ranks first in the supplied comparable-battle results."
        limits = "Limits: This is an observed ranking for the supplied filters, not a universal best crew."

    evidence = f"n={sample}; damage per round {damage}; exchange ratio {exchange}."
    if len(rows) > 1:
        second_crew, second = rows[1]
        evidence += (
            f" Next: {second_crew}, n={second.get('n', 'n/a')}, "
            f"damage per round {second.get('dmg_round', 'n/a')}, "
            f"exchange {second.get('exchange', 'n/a')}."
        )

    return f"Conclusion: {conclusion}\nEvidence:\n- {evidence}\n{limits}"


def observed_officer_answer(question: str, facts: str) -> str | None:
    if "Officer observed impact rows" not in facts:
        return None

    lines = [line.strip() for line in facts.splitlines() if re.match(r"^\d+\.", line.strip())]
    if not lines:
        return None

    match = re.match(r"^\d+\.\s+(.*?)\s+\|\s+(.*)$", lines[0])
    if not match:
        return None

    officer = match.group(1).strip()
    row = parse_fields(match.group(2))
    sample = row.get("n", "n/a")
    return (
        f"Conclusion: {officer} has the strongest observed row in the supplied comparison, "
        "but this does not by itself prove the officer caused the result.\n"
        "Evidence:\n"
        f"- role {row.get('role', 'unknown')}; n={sample}; trigger average "
        f"{row.get('trigger_avg', 'n/a')}; damage per round {row.get('dmg_round', 'n/a')}; "
        f"exchange ratio {row.get('exchange', 'n/a')}; mitigation {row.get('mit', 'n/a')}.\n"
        f"Limits: Confidence depends on comparable filters and sample size n={sample}."
    )


def build_difference_answer(question: str, facts: str) -> str | None:
    if "Build difference rows" not in facts:
        return None

    line = next((line.strip() for line in facts.splitlines() if line.strip().startswith("battle=")), None)
    if not line:
        return None

    row = parse_fields(line)
    exchange_delta = row.get("exchange_delta", "n/a")
    return (
        f"Conclusion: Battle {row.get('battle', 'unknown')} differs from its comparable cohort; "
        "the deltas below describe the difference but do not identify a cause.\n"
        "Evidence:\n"
        f"- comparable n={row.get('comparable_n', 'n/a')}; damage/round delta "
        f"{row.get('dmg_round_delta', 'n/a')}; damage-taken/round delta "
        f"{row.get('taken_round_delta', 'n/a')}; exchange-ratio delta {exchange_delta}; "
        f"crit-rate delta {row.get('crit_delta', 'n/a')}.\n"
        "Limits: Use crew, officer-trigger, buff, and build facts before attributing these deltas."
    )


def deterministic_answer(question: str, facts: str) -> str | None:
    return (
        evidence_battle_answer(question, facts)
        or observed_crew_answer(question, facts)
        or observed_officer_answer(question, facts)
        or build_difference_answer(question, facts)
    )


def load_pipeline():
    global pipeline, active_device

    if not MODEL_PATH.exists():
        raise RuntimeError(f"Local model directory does not exist: {MODEL_PATH}")

    candidates = [PREFERRED_DEVICE]
    if PREFERRED_DEVICE != "CPU":
        candidates.append("CPU")

    errors = []
    for device in candidates:
        try:
            try:
                pipeline = ov_genai.LLMPipeline(str(MODEL_PATH), device, MAX_PROMPT_LEN=MAX_PROMPT_LEN)
            except TypeError:
                pipeline = ov_genai.LLMPipeline(str(MODEL_PATH), device)
            active_device = device
            print(f"[local-ai] Loaded {MODEL_PATH.name} on {device}.", flush=True)
            return
        except Exception as exc:
            errors.append(f"{device}: {exc}")

    raise RuntimeError("Unable to load local model. " + " | ".join(errors))


def build_user_prompt(question: str, facts: str) -> str:
    grounded_facts = facts[:MAX_FACT_CHARS] if facts else "No MCP facts were supplied."
    return f"""Question:
{question}

MCP facts:
{grounded_facts}

Answer only from those facts.
"""


@app.on_event("startup")
def startup():
    load_pipeline()


@app.get("/health")
def health():
    return {
        "ok": pipeline is not None,
        "model": MODEL_PATH.name,
        "device": active_device,
        "rules_fallback": USE_RULES_FALLBACK,
        "max_new_tokens": MAX_NEW_TOKENS,
        "max_prompt_len": MAX_PROMPT_LEN,
    }


@app.post("/chat")
def chat(request: ChatRequest):
    if pipeline is None:
        raise HTTPException(status_code=503, detail="Local model is not loaded.")

    deterministic = deterministic_answer(request.prompt, request.facts) if USE_RULES_FALLBACK else None
    if deterministic:
        return {
            "source": "local-grounded-rules",
            "response": deterministic,
        }

    prompt = build_user_prompt(request.prompt, request.facts)
    formatted_prompt = (
        f"<|im_start|>system\n{SYSTEM_PROMPT}<|im_end|>\n"
        f"<|im_start|>user\n{prompt}<|im_end|>\n"
        "<|im_start|>assistant\n"
    )
    requested_tokens = request.max_new_tokens or request.max_tokens or MAX_NEW_TOKENS
    max_tokens = max(64, min(int(requested_tokens), MAX_NEW_TOKENS_HARD))
    if not generation_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Local NPU model is already generating. Try again in a moment.")
    try:
        response = pipeline.generate(
            formatted_prompt,
            max_new_tokens=max_tokens,
            do_sample=False,
            repetition_penalty=1.08,
            stop_strings={"<|im_end|>"},
        )
    except Exception as exc:
        print(f"[local-ai] Generation failed: {exc}", flush=True)
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        generation_lock.release()

    return {
        "source": f"local-openvino-{active_device.lower()}",
        "response": str(response).strip(),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=PORT)
