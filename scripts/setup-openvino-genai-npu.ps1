param(
    [string]$ModelId = "Qwen/Qwen2.5-1.5B-Instruct",
    [string]$ModelDir = "$PSScriptRoot\..\local-ai\models\stfc-assist",
    [switch]$SkipModelExport,
    [switch]$PreRelease
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path "$PSScriptRoot\.."
$localAiDir = Join-Path $repoRoot "local-ai"
$venvDir = Join-Path $localAiDir ".venv"
$pythonExe = Join-Path $venvDir "Scripts\python.exe"
$pipExe = Join-Path $venvDir "Scripts\pip.exe"
$optimumExe = Join-Path $venvDir "Scripts\optimum-cli.exe"

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(ValueFromRemainingArguments = $true)][string[]]$Arguments
    )
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$FilePath exited with code $LASTEXITCODE"
    }
}

if (-not (Test-Path $venvDir)) {
    python -m venv $venvDir
    if ($LASTEXITCODE -ne 0) {
        throw "python -m venv exited with code $LASTEXITCODE"
    }
}

Invoke-Native $pythonExe -m pip install --upgrade pip setuptools wheel

if ($PreRelease) {
    Invoke-Native $pipExe install --pre openvino openvino-tokenizers openvino-genai --extra-index-url https://storage.openvinotoolkit.org/simple/wheels/nightly
    Invoke-Native $pipExe install fastapi "uvicorn[standard]" pydantic nncf==2.18.0 onnx==1.18.0 optimum-intel==1.25.2 transformers==4.53.3
} else {
    Invoke-Native $pipExe install -r (Join-Path $localAiDir "requirements.txt")
}

if ($SkipModelExport) {
    Write-Host "Skipped model export. Set LOCAL_AI_MODEL_DIR to an existing OpenVINO GenAI model folder before starting."
    exit 0
}

New-Item -ItemType Directory -Force -Path $ModelDir | Out-Null
Write-Host "Exporting $ModelId to $ModelDir"
if (-not (Test-Path $optimumExe)) {
    throw "optimum-cli.exe was not found after install. Check the local-ai Python environment."
}
Invoke-Native $optimumExe export openvino --model $ModelId --task text-generation-with-past --weight-format int4 $ModelDir

Write-Host ""
Write-Host "Local AI setup complete."
Write-Host "Start it with: .\scripts\start-local-ai.ps1"
