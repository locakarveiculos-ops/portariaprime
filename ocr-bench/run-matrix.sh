#!/usr/bin/env bash
# Matriz de configurações do serviço (Windows/Git Bash): sobe o serviço com WORKERS×THREADS, espera /readyz, roda o
# benchmark e derruba. Uso: bash ocr-bench/run-matrix.sh  (resultados em %LOCALAPPDATA%/pp-stack/ocr-bench/results)
set -u
cd "$(dirname "$0")/.."
stop() { powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { \$_.CommandLine -match 'server\.py' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force }" >/dev/null 2>&1; sleep 2; }
up() {
  stop
  OCR_WORKERS=$1 OCR_CPU_THREADS=$2 OCR_QUEUE_MAX=64 bash ocr-service/start.sh > "$TEMP/ocr-service-$1x$2.log" 2>&1 &
  for i in $(seq 1 180); do curl -s http://127.0.0.1:8765/readyz | grep -q '"ready": true' && return 0; sleep 1; done
  echo "serviço não ficou pronto ($1x$2)"; return 1
}
# Afinidade: restringe o processo do serviço a 1 núcleo lógico (cenário "uma CPU saturada").
pin_one_cpu() { powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { \$_.CommandLine -match 'server\.py' } | ForEach-Object { (Get-Process -Id \$_.ProcessId).ProcessorAffinity = 1 }" >/dev/null 2>&1; }
B="node node_modules/tsx/dist/cli.mjs ocr-bench/bench.mjs"

up 2 4 && $B --tag w2t4-v2 --scenarios single,tenants2 && echo "fim w2t4-v2"
up 1 8 && $B --tag w1t8 --scenarios batch40 --concurrency 1,2 && echo "fim w1t8"
up 2 4 && $B --tag w2t4b --scenarios batch10,batch40,batch100 --concurrency 1,2 && echo "fim w2t4b"
up 4 2 && $B --tag w4t2 --scenarios batch40 --concurrency 4 && echo "fim w4t2"
up 1 1 && pin_one_cpu && $B --tag cpu1 --scenarios batch10 --concurrency 1,2 && echo "fim cpu1"
up 2 4 && echo "serviço de volta em 2x4"
