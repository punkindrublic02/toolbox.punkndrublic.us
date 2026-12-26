param(
    [string]$HostName = "127.0.0.1",
    [int]$Port = 8082,
    [string]$Device = $env:LOCAL_AI_DEVICE,
    [string]$ModelDir = $env:LOCAL_AI_MODEL_DIR,
    [int]$MaxPromptLen = 4096
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "$PSScriptRoot\.."
$localAiDir = Join-Path $repoRoot "local-ai"
$pythonExe = Join-Path $localAiDir ".venv\Scripts\python.exe"

if (-not (Test-Path $pythonExe)) {
    throw "Local AI virtual environment is missing. Run .\scripts\setup-openvino-genai-npu.ps1 first."
}

if (-not $Device) {
    $Device = "NPU"
}
if (-not $ModelDir) {
    $ModelDir = Join-Path $localAiDir "models\stfc-assist"
}

$env:LOCAL_AI_DEVICE = $Device
$env:LOCAL_AI_MODEL_DIR = $ModelDir
$env:LOCAL_AI_MAX_PROMPT_LEN = [string]$MaxPromptLen

Write-Host "Starting STFC Local AI Assist on http://$HostName`:$Port"
Write-Host "Model: $ModelDir"
Write-Host "Device: $Device"
Write-Host "Max prompt length: $MaxPromptLen"

& $pythonExe -m uvicorn app:app --host $HostName --port $Port --app-dir $localAiDir
