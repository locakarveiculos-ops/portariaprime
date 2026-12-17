# Sobe o serviço local de OCR no Windows (desenvolvimento). Uso:
#   powershell -ExecutionPolicy Bypass -File ocr-service\start.ps1 -Workers 2 -Threads 4
param([int]$Workers = 2, [int]$Threads = 4, [int]$Port = 8765)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$tokenFile = Join-Path $env:TEMP 'pp-ocr-token.txt'
if (-not (Test-Path $tokenFile) -or (Get-Item $tokenFile).Length -lt 32) {
  $bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { $_.ToString('x2') }) | Set-Content -NoNewline -Encoding ascii $tokenFile
}
$env:OCR_SERVICE_TOKEN = (Get-Content -Raw $tokenFile).Trim()
$env:PADDLE_PDX_CACHE_HOME = Join-Path $env:LOCALAPPDATA 'pp-stack\paddlex'
$env:PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK = 'True'
$env:OCR_WORKERS = "$Workers"; $env:OCR_CPU_THREADS = "$Threads"; $env:OCR_PORT = "$Port"
& .\.venv\Scripts\python.exe server.py
