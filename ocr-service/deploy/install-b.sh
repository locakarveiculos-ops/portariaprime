#!/usr/bin/env bash
# Instala/atualiza a variante B do OCR local na VM ARM64 (Ubuntu, systemd). Idempotente. NÃO liga nada sozinho.
# Pré-requisitos (já existentes desde a homologação de 17/12/2026): venv /opt/portariaprime-ocr/venv (paddlepaddle 3.3.1,
# paddleocr 3.8.0 — requirements.arm64.lock.txt), pesos Paddle em /var/lib/private/pp-ocr/paddlex e /etc/pp-ocr/token.env.
# Uso (como ubuntu, com sudo): bash install-b.sh <pasta com: server.py models.lock.json pp-ocr-b.service
#                                 pp-ocr-guard.sh pp-ocr-guard.service pp-ocr-guard.timer onnx/inference.onnx onnx/inference.yml>
set -euo pipefail
SRC=${1:?pasta de origem}
B=/opt/portariaprime-ocr/b
PY=/opt/portariaprime-ocr/venv/bin/python
ONNX_DIR=/var/lib/private/pp-ocr/paddlex/official_models/latin_PP-OCRv5_mobile_rec_onnx
ONNX_SHA=7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498
ORT_WHEEL=onnxruntime-1.22.1-cp312-cp312-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl
ORT_SHA=984cea2a02fcc5dfea44ade9aca9fe0f7a8a2cd6f77c258fc4388238618f3928   # digest publicado no PyPI

[ "$(uname -m)" = aarch64 ] || { echo "Esperado aarch64"; exit 1; }
test -x "$PY" && test -f /etc/pp-ocr/token.env && sudo -n test -d /var/lib/private/pp-ocr/paddlex/official_models
if systemctl is-active --quiet pp-ocr; then echo "A variante A (pp-ocr) está ativa: pare antes (um motor por vez)."; exit 1; fi
[ "$(sha256sum "$SRC/onnx/inference.onnx" | cut -c1-64)" = "$ONNX_SHA" ] || { echo "ONNX divergente do lock"; exit 1; }

sudo -n install -d -m 755 "$B" "$B/site"
sudo -n install -m 644 "$SRC/server.py" "$SRC/models.lock.json" "$B/"
sudo -n install -m 755 "$SRC/pp-ocr-guard.sh" "$B/"

# ONNX Runtime oficial, só a roda aarch64 cp312 conferida pelo digest; instalada FORA do venv compartilhado.
if ! sudo -n test -d "$B/site/onnxruntime"; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  nice -n 19 ionice -c3 "$PY" -m pip download -q --no-deps --only-binary=:all: --no-cache-dir onnxruntime==1.22.1 -d "$T"
  [ "$(sha256sum "$T/$ORT_WHEEL" | cut -c1-64)" = "$ORT_SHA" ] || { echo "Roda do onnxruntime divergente"; exit 1; }
  sudo -n nice -n 19 ionice -c3 "$PY" -m pip install -q --no-deps --no-index --target "$B/site" "$T/$ORT_WHEEL"
fi

sudo -n install -d -m 755 "$ONNX_DIR"
sudo -n install -m 644 "$SRC/onnx/inference.onnx" "$SRC/onnx/inference.yml" "$ONNX_DIR/"
sudo -n install -m 644 "$SRC/pp-ocr-b.service" "$SRC/pp-ocr-guard.service" "$SRC/pp-ocr-guard.timer" /etc/systemd/system/
sudo -n systemctl daemon-reload
echo "instalado. limites efetivos:"
systemctl show pp-ocr-b -p CPUQuotaPerSecUSec -p MemoryMax -p MemorySwapMax -p TasksMax -p Nice -p IPAddressDeny -p DynamicUser | tr '\n' ' '; echo
echo "nada foi ligado. Para ligar, siga docs/OCR_PILOTO_AZALEIA.md (seção Ativação na Oracle)."
