#!/usr/bin/env bash
# Sobe o serviço local de OCR (desenvolvimento). Token lido de arquivo fora do Git; pesos no cache do usuário.
#   OCR_WORKERS=2 OCR_CPU_THREADS=2 bash ocr-service/start.sh
set -euo pipefail
cd "$(dirname "$0")"
TOKEN_FILE="${OCR_TOKEN_FILE:-${TEMP:-/tmp}/pp-ocr-token.txt}"
[ -s "$TOKEN_FILE" ] || node -e "require('fs').writeFileSync(process.argv[1], require('crypto').randomBytes(32).toString('hex'))" "$TOKEN_FILE"
export OCR_SERVICE_TOKEN="$(cat "$TOKEN_FILE")"
export PADDLE_PDX_CACHE_HOME="${PADDLE_PDX_CACHE_HOME:-${LOCALAPPDATA:-$HOME/.cache}/pp-stack/paddlex}"
export PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True
PY=.venv/Scripts/python; [ -x "$PY" ] || PY=.venv/bin/python
exec "$PY" server.py
