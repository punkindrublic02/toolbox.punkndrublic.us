from __future__ import annotations

import os
import time
from pathlib import Path
from threading import Lock
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

try:
    import openvino_genai as ov_genai
except Exception as exc:  # pragma: no cover - startup diagnostics
    ov_genai = None
    OPENVINO_IMPORT_ERROR = exc
else:
    OPENVINO_IMPORT_ERROR = None


DEFAULT_MODEL_DIR = Path(__file__).resolve().parent / "models" / "stfc-assist"


class ChatRequest(BaseModel):
    prompt: str | None = None
    messages: list[dict[str, Any]] | None = None
    max_new_tokens: int | None = Field(default=None, ge=1, le=4096)
    max_tokens: int | None = Field(default=None, ge=1, le=4096)
    temperature: float | None = Field(default=0.2, ge=0.0, le=2.0)


class ChatResponse(BaseModel):
    answer: str
    response: str
    source: str
    model_dir: str
    device: str
    elapsed_ms: int


app = FastAPI(title="STFC Local AI Assist", version="1.0.0")
pipeline_lock = Lock()
generation_lock = Lock()
pipeline: Any | None = None
pipeline_error: str | None = None


def env_int(name: str, fallback: int, lower: int, upper: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return fallback
    try:
        value = int(raw)
    except ValueError:
        return fallback
    return max(lower, min(value, upper))


def model_dir() -> Path:
    return Path(os.getenv("LOCAL_AI_MODEL_DIR") or os.getenv("STFC_LOCAL_AI_MODEL_DIR") or DEFAULT_MODEL_DIR)


def device_name() -> str:
    return os.getenv("LOCAL_AI_DEVICE") or os.getenv("STFC_LOCAL_AI_DEVICE") or "NPU"


def max_prompt_len() -> int:
    return env_int("LOCAL_AI_MAX_PROMPT_LEN", 4096, 1024, 32768)


def max_new_tokens(request: ChatRequest) -> int:
    requested = request.max_new_tokens or request.max_tokens or env_int("LOCAL_AI_MAX_NEW_TOKENS", 500, 64, 4096)
    return max(64, min(int(requested), env_int("LOCAL_AI_MAX_NEW_TOKENS_HARD", 700, 128, 4096)))


def request_prompt(request: ChatRequest) -> str:
    if request.prompt and request.prompt.strip():
        return request.prompt.strip()
    if request.messages:
        parts: list[str] = []
        for message in request.messages:
            role = str(message.get("role") or "user")
            content = str(message.get("content") or "").strip()
            if content:
                parts.append(f"{role.upper()}:\n{content}")
        if parts:
            return "\n\n".join(parts)
    raise HTTPException(status_code=400, detail="prompt or messages required")


def load_pipeline() -> Any:
    global pipeline, pipeline_error
    if pipeline is not None:
        return pipeline
    with pipeline_lock:
        if pipeline is not None:
            return pipeline
        if OPENVINO_IMPORT_ERROR is not None:
            pipeline_error = f"openvino_genai import failed: {OPENVINO_IMPORT_ERROR}"
            raise HTTPException(status_code=503, detail=pipeline_error)

        path = model_dir()
        if not path.exists():
            pipeline_error = f"Converted OpenVINO model directory not found: {path}"
            raise HTTPException(status_code=503, detail=pipeline_error)

        device = device_name()
        properties = {
            "MAX_PROMPT_LEN": max_prompt_len(),
            "CACHE_DIR": str(path.parent / ".ov-cache"),
        }

        errors: list[str] = []
        constructors = (
            lambda: ov_genai.LLMPipeline(str(path), device, properties),
            lambda: ov_genai.LLMPipeline(str(path), device, **properties),
            lambda: ov_genai.LLMPipeline(str(path), device),
        )
        for create in constructors:
            try:
                pipeline = create()
                pipeline_error = None
                return pipeline
            except TypeError as exc:
                errors.append(str(exc))
                continue
            except Exception as exc:
                errors.append(str(exc))
                break

        pipeline_error = "; ".join(errors[-3:]) or "failed to load OpenVINO GenAI pipeline"
        raise HTTPException(status_code=503, detail=pipeline_error)


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": pipeline is not None and pipeline_error is None and model_dir().exists(),
        "source": "local-openvino-genai",
        "model_dir": str(model_dir()),
        "model_exists": model_dir().exists(),
        "device": device_name(),
        "max_prompt_len": max_prompt_len(),
        "loaded": pipeline is not None,
        "error": pipeline_error,
    }


@app.post("/chat", response_model=ChatResponse)
def chat(request: ChatRequest) -> ChatResponse:
    prompt = request_prompt(request)
    llm = load_pipeline()
    started = time.perf_counter()
    generation_config = {
        "max_new_tokens": max_new_tokens(request),
        "temperature": request.temperature if request.temperature is not None else 0.2,
        "do_sample": (request.temperature or 0) > 0,
    }
    if not generation_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Local NPU model is already generating. Try again in a moment.")
    try:
        try:
            result = llm.generate(prompt, **generation_config)
        except TypeError:
            result = llm.generate(prompt)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        generation_lock.release()

    text = str(result).strip()
    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return ChatResponse(
        answer=text,
        response=text,
        source="local-openvino-genai",
        model_dir=str(model_dir()),
        device=device_name(),
        elapsed_ms=elapsed_ms,
    )
