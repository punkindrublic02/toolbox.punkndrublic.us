param()

$ErrorActionPreference = "Stop"

$root = "$PSScriptRoot\..\alliance-bot"
$port = 8082

function Import-DotEnv {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        return
    }

    foreach ($rawLine in Get-Content -LiteralPath $Path) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) {
            continue
        }

        $eq = $line.IndexOf("=")
        if ($eq -lt 1) {
            continue
        }

        $key = $line.Substring(0, $eq).Trim()
        $value = $line.Substring($eq + 1).Trim()
        if (
            ($value.StartsWith('"') -and $value.EndsWith('"')) -or
            ($value.StartsWith("'") -and $value.EndsWith("'"))
        ) {
            $value = $value.Substring(1, $value.Length - 2)
        }

        [Environment]::SetEnvironmentVariable($key, $value, "Process")
    }
}

$connection = Get-NetTCPConnection `
    -LocalAddress "127.0.0.1" `
    -LocalPort $port `
    -State Listen `
    -ErrorAction SilentlyContinue |
    Select-Object -First 1

if ($connection) {
    Stop-Process -Id $connection.OwningProcess -Force
    Start-Sleep -Seconds 2
}

Import-DotEnv (Join-Path $root ".env")

if ([string]::IsNullOrWhiteSpace($env:STFC_LOCAL_AI_DEVICE)) {
    $env:STFC_LOCAL_AI_DEVICE = "NPU"
}

$python = Join-Path $root "openvino_env\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $python)) {
    $python = "python"
}

Start-Process `
    -FilePath $python `
    -ArgumentList (Join-Path $root "local_stfc_ai.py") `
    -WorkingDirectory $root `
    -RedirectStandardOutput (Join-Path $root "local-ai.stdout.log") `
    -RedirectStandardError (Join-Path $root "local-ai.stderr.log") `
    -WindowStyle Hidden

for ($attempt = 1; $attempt -le 12; $attempt++) {
    Start-Sleep -Seconds 5
    try {
        Invoke-WebRequest `
            -UseBasicParsing `
            -Uri "http://127.0.0.1:$port/health" `
            -TimeoutSec 5 |
            Select-Object -ExpandProperty Content
        exit 0
    }
    catch {
        if ($attempt -eq 12) {
            throw
        }
    }
}
