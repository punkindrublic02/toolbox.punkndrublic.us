# STFC Local AI Assist

This service gives the website a local `/chat` endpoint at `http://127.0.0.1:8082/chat`.

The website still uses `local-sync` first. `local-sync` builds the STFC evidence packet from the database, then this local OpenVINO GenAI service turns that evidence into a normal player-facing answer.

For actual STFC-specific training, see [TRAINING.md](TRAINING.md). The short version: generate supervised examples from the SQLite database, fine-tune a small instruct model with those examples, then export the trained model back to OpenVINO for NPU inference.

## Setup

From the repo root:

```powershell
.\scripts\setup-openvino-genai-npu.ps1
```

That creates `local-ai\.venv`, installs OpenVINO GenAI packages, and can export a Hugging Face instruct model to OpenVINO format.

Default model:

```text
Qwen/Qwen2.5-1.5B-Instruct
```

Default exported model folder:

```text
local-ai\models\stfc-assist
```

## Start

```powershell
.\scripts\start-local-ai.ps1
```

Health check:

```text
http://127.0.0.1:8082/health
```

## Environment

Useful `.env` values:

```text
LOCAL_AI_CHAT_URL=http://127.0.0.1:8082/chat
LOCAL_AI_MODEL_DIR=local-ai\models\stfc-assist
LOCAL_AI_DEVICE=NPU
LOCAL_AI_MAX_PROMPT_LEN=4096
LOCAL_AI_MAX_NEW_TOKENS=500
LOCAL_AI_MAX_NEW_TOKENS_HARD=700
STFC_LOCAL_AI_TIMEOUT_MS=35000
STFC_LOCAL_AI_CONTEXT_CHARS=1400
STFC_AI_ALLOW_SWATBOT_FALLBACK=false
```

If the NPU still reports a prompt length error, keep `STFC_LOCAL_AI_CONTEXT_CHARS` lower and only raise `LOCAL_AI_MAX_PROMPT_LEN` if the model/device supports it.

Note: `optimum-intel==1.25.2` currently requires `transformers` below `4.54`, so this repo pins `transformers==4.53.3` even if copied setup notes mention `5.0.0`.
