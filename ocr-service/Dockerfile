# Serviço de OCR em contêiner Linux (CPU). NÃO construído nesta entrega: a máquina de desenvolvimento não tem Docker.
# Os tempos medidos em docs/OCR_BENCHMARK.md são do Windows com venv; medir de novo neste contêiner antes de qualquer uso.
#   docker build -t pp-ocr:1.0.0 ocr-service
#   docker run --rm -p 127.0.0.1:8765:8765 -e OCR_SERVICE_TOKEN=... -e OCR_WORKERS=2 -e OCR_CPU_THREADS=4 pp-ocr:1.0.0
FROM python:3.12.10-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PADDLE_PDX_CACHE_HOME=/models PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True \
    OCR_HOST=0.0.0.0 OCR_PORT=8765
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py models.lock.json ./
# Pesos oficiais baixados NO BUILD (nunca por requisição) e conferidos pelo hash do lock ao subir.
RUN OCR_SERVICE_TOKEN=build python -c "import server; server.new_pipeline()"
RUN useradd -r -u 10001 ocr && chown -R ocr /models /app
USER ocr
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8765/readyz',timeout=2)"
CMD ["python", "server.py"]
