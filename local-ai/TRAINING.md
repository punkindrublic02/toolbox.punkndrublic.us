# Training STFC AI Assist

The website local AI should not be a static formatter. It needs examples that teach the model how to answer STFC questions from database evidence.

The NPU runs inference. Training or LoRA fine-tuning happens separately, then the trained model is exported back to OpenVINO format for NPU serving.

## 1. Build the dataset

From the repo root:

```powershell
npm run local-ai:dataset
```

For a quick test:

```powershell
npm run local-ai:dataset:small
```

Outputs:

```text
local-ai\training\stfc-ai-assist-sft.jsonl
local-ai\training\stfc-ai-assist-eval.jsonl
```

The dataset is generated from the local database and is ignored by git. It includes examples for:

- single battle readouts
- win/loss from the viewer or battle-owner side
- PvP where the owner is not always the initiator
- crew and grinding recommendations from observed rows
- controlled setup changes where FT, CT, exos, ship, and target should stay fixed
- low-confidence or missing-evidence language

## 2. Fine-tune outside the website

Use the generated JSONL as supervised chat data for a small instruct model. A LoRA fine-tune is the practical path.

Recommended shape:

```text
base model -> LoRA fine-tune on stfc-ai-assist-sft.jsonl -> merge or load adapter -> export to OpenVINO -> run local-ai service on NPU
```

Do not train on raw hidden tokens, Discord secrets, or private credentials. The dataset builder only emits compact battle evidence and answer examples.

## 3. Export to OpenVINO

After fine-tuning, export the model into:

```text
local-ai\models\stfc-assist
```

Then start:

```powershell
npm run local-ai:start
```

Health check:

```text
http://127.0.0.1:8082/health
```

## 4. Timeout tuning

The NPU service is intentionally bounded for the website:

```text
STFC_LOCAL_AI_TIMEOUT_MS=35000
STFC_LOCAL_AI_CONTEXT_CHARS=1400
LOCAL_AI_MAX_NEW_TOKENS=500
LOCAL_AI_MAX_NEW_TOKENS_HARD=700
```

If the site times out, first reduce context and output length. Raising these too high can trigger OpenVINO prompt-length errors or Cloudflare/browser disconnects.
