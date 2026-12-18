"""
Portaria Prime · serviço privado de OCR (PaddleOCR em CPU) para etiquetas de encomendas.

Contrato (entre serviços, nunca exposto ao navegador):
  GET  /healthz   processo vivo (sempre 200 se o HTTP responde)
  GET  /readyz    200 só depois de: pesos conferidos (models.lock.json) + aquecimento concluído
  GET  /v1/stats  CPU/RAM do processo e contadores (autenticado)
  POST /v1/read   corpo = bytes da imagem (image/jpeg|png|webp), autenticado
       Cabeçalhos: Authorization: Bearer <OCR_SERVICE_TOKEN>, X-Request-Id (opaco), X-Deadline-Ms (tempo restante),
                   X-Second-Pass: auto|off
       Resposta: regiões (texto, caixa normalizada, confiança bruta), códigos de barras, qualidade, segunda passagem,
                 tempos por etapa e versão do leitor.

Segurança e privacidade:
  - Não recebe URL (só bytes), não tem chave do Supabase, de moradores nem do Gemini.
  - Limites de bytes, pixels e lado; decodificação protegida contra bomba de descompressão.
  - Nada é gravado em disco; logs só com tempos, contagens e hash curto do id da requisição (nunca texto lido).
"""
from __future__ import annotations

import hashlib
import hmac
import io
import json
import os
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

SERVICE_VERSION = "pp-ocr-service/1.1.0"
DET_MODEL = os.environ.get("OCR_DET_MODEL", "PP-OCRv5_mobile_det")
REC_MODEL = os.environ.get("OCR_REC_MODEL", "latin_PP-OCRv5_mobile_rec")  # latino: inclui português (acentos, ç)
# Variante B (homologada na Oracle ARM64 em 17/12/2026): reconhecedor no ONNX Runtime com os pesos ONNX OFICIAIS
# (latin_PP-OCRv5_mobile_rec_onnx), mesma detecção/orientação e mesmo lote de 16. Texto idêntico ao Paddle em 453/453 linhas.
REC_ENGINE = os.environ.get("OCR_REC_ENGINE", "paddle")
REC_ONNX_DIR = os.environ.get("OCR_REC_ONNX_DIR", "")
if REC_ENGINE not in ("paddle", "onnxruntime") or (REC_ENGINE == "onnxruntime" and not REC_ONNX_DIR):
    raise SystemExit("OCR_REC_ENGINE inválido ou OCR_REC_ONNX_DIR ausente.")
TEXTLINE_MODEL = "PP-LCNet_x0_25_textline_ori"                              # linha de cabeça para baixo (etiqueta invertida)

HOST = os.environ.get("OCR_HOST", "127.0.0.1")
PORT = int(os.environ.get("OCR_PORT", "8765"))
TOKEN = os.environ.get("OCR_SERVICE_TOKEN", "")
WORKERS = max(1, int(os.environ.get("OCR_WORKERS", "1")))
QUEUE_MAX = max(0, int(os.environ.get("OCR_QUEUE_MAX", "8")))
CPU_THREADS = max(1, int(os.environ.get("OCR_CPU_THREADS", "2")))
MAX_BYTES = int(os.environ.get("OCR_MAX_BYTES", str(6 * 1024 * 1024)))
MAX_PIXELS = int(os.environ.get("OCR_MAX_PIXELS", str(24_000_000)))
MAX_SIDE = int(os.environ.get("OCR_MAX_SIDE", "1600"))        # maior lado enviado ao detector (a foto original é preservada)
MAX_DEADLINE_MS = 10_000
SECOND_PASS_MIN_SCORE = float(os.environ.get("OCR_SECOND_PASS_MIN_SCORE", "0.80"))
LOCK_FILE = Path(__file__).with_name("models.lock.json")
ALLOWED_MIME = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}

Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # Pillow recusa (DecompressionBombError) acima disso


def log(event: str, **kw):
    sys.stdout.write(json.dumps({"t": round(time.time(), 3), "event": event, **kw}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


# ---------------------------------------------------------------------------------------------------------------------
# Modelos: pastas oficiais do PaddleX, conferência de hash e aquecimento
# ---------------------------------------------------------------------------------------------------------------------
def model_dirs() -> list[Path]:
    base = Path(os.environ.get("PADDLE_PDX_CACHE_HOME", Path.home() / ".paddlex")) / "official_models"
    return [base / DET_MODEL, base / REC_MODEL, base / TEXTLINE_MODEL]


def hash_models() -> dict[str, str]:
    out: dict[str, str] = {}
    for d in model_dirs():
        if not d.is_dir():
            continue
        for f in sorted(d.rglob("*")):
            # Metadados do download (.cache) mudam entre máquinas; conferimos só pesos e configurações oficiais.
            if f.is_file() and ".cache" not in f.relative_to(d).parts:
                out[f"{d.name}/{f.relative_to(d).as_posix()}"] = hashlib.sha256(f.read_bytes()).hexdigest()
    return out


def verify_models() -> tuple[bool, str]:
    """Pesos iguais aos registrados em models.lock.json (gerado uma vez com --write-lock a partir do download oficial)."""
    if not LOCK_FILE.exists():
        return False, "models.lock.json ausente: rode `python server.py --write-lock` após o download oficial"
    lock = json.loads(LOCK_FILE.read_text("utf-8"))
    current = hash_models()
    expected = lock.get("files", {})
    if not expected:
        return False, "lock sem arquivos"
    missing = [k for k in expected if k not in current]
    changed = [k for k, v in expected.items() if current.get(k) not in (None, v)]
    if missing or changed:
        return False, f"pesos divergentes: {len(missing)} ausentes, {len(changed)} alterados"
    if REC_ENGINE == "onnxruntime":   # variante B: o arquivo ONNX oficial também precisa bater com o lock
        want = (lock.get("onnx") or {}).get(f"{REC_MODEL}_onnx/inference.onnx")
        f = Path(REC_ONNX_DIR) / "inference.onnx"
        got = hashlib.sha256(f.read_bytes()).hexdigest() if f.exists() else None
        if not want or got != want:
            return False, "pesos ONNX ausentes ou divergentes do lock"
        return True, f"{len(expected) + 1} arquivos conferidos (reconhecedor ONNX)"
    return True, f"{len(expected)} arquivos conferidos"


DET_SIDE = int(os.environ.get("OCR_DET_SIDE", "960"))


class LabelPipeline:
    """Mesmos modelos oficiais do pipeline PP-OCRv5, montados por etapa para escolher o executor de cada um:
    detecção SEM oneDNN (no Paddle 3.3.1 o executor PIR+oneDNN não suporta um atributo do detector — falha medida),
    orientação de linha e reconhecimento COM oneDNN (32 ms/linha × ~600 ms/linha sem). Ver docs/OCR_BENCHMARK.md."""

    def __init__(self):
        from paddleocr import TextDetection, TextLineOrientationClassification, TextRecognition  # import pesado: só aqui
        det_mkldnn = os.environ.get("OCR_DET_MKLDNN", "0") == "1"
        rec_mkldnn = os.environ.get("OCR_REC_MKLDNN", "1") == "1"
        self.det = TextDetection(model_name=DET_MODEL, device="cpu", enable_mkldnn=det_mkldnn, cpu_threads=CPU_THREADS,
                                 limit_side_len=DET_SIDE, limit_type="max")
        self.ori = TextLineOrientationClassification(model_name=TEXTLINE_MODEL, device="cpu", enable_mkldnn=rec_mkldnn, cpu_threads=CPU_THREADS)
        if REC_ENGINE == "onnxruntime":
            self.rec = TextRecognition(model_name=REC_MODEL, model_dir=REC_ONNX_DIR, device="cpu", engine="onnxruntime",
                                       engine_config={"intra_op_num_threads": CPU_THREADS, "inter_op_num_threads": 1})
        else:
            self.rec = TextRecognition(model_name=REC_MODEL, device="cpu", enable_mkldnn=rec_mkldnn, cpu_threads=CPU_THREADS)

    @staticmethod
    def crop(img: np.ndarray, poly: np.ndarray) -> np.ndarray:
        import cv2
        pts = np.asarray(poly, dtype=np.float32)
        w = int(max(np.linalg.norm(pts[0] - pts[1]), np.linalg.norm(pts[2] - pts[3])))
        h = int(max(np.linalg.norm(pts[0] - pts[3]), np.linalg.norm(pts[1] - pts[2])))
        w, h = max(w, 2), max(h, 2)
        M = cv2.getPerspectiveTransform(pts, np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
        out = cv2.warpPerspective(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE, flags=cv2.INTER_CUBIC)
        if h / w >= 1.5:
            out = np.rot90(out)
        return out

    def predict(self, img: np.ndarray) -> list[dict]:
        t0 = time.perf_counter()
        det = list(self.det.predict(img))[0]
        polys = [np.asarray(p) for p in det["dt_polys"]]
        self.last = {"det": (time.perf_counter() - t0) * 1000, "lines": len(polys)}
        if not polys:
            return []
        t1 = time.perf_counter()
        crops = [self.crop(img, p) for p in polys]
        oris = list(self.ori.predict(crops, batch_size=16))
        flips = ["180" in str(o["label_names"][0]) for o in oris]
        crops = [np.ascontiguousarray(np.rot90(c, 2)) if fl else c for c, fl in zip(crops, flips)]
        self.last["rot180_ratio"] = sum(flips) / len(flips)
        self.last["orientation"] = (time.perf_counter() - t1) * 1000
        t2 = time.perf_counter()
        recs = list(self.rec.predict(crops, batch_size=16))
        self.last["recognition"] = (time.perf_counter() - t2) * 1000
        return [{"rec_texts": [r["rec_text"] for r in recs], "rec_scores": [float(r["rec_score"]) for r in recs], "rec_polys": polys}]


def new_pipeline():
    return LabelPipeline()


class Engine:
    def __init__(self):
        self.ready = False
        self.reason = "carregando"
        self.pool: list = []
        self.free: list = []
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.waiting = 0
        self.stats = {"requests": 0, "ok": 0, "busy": 0, "deadline": 0, "bad_request": 0, "errors": 0, "second_pass": 0}
        self.load_ms = None
        self.warmup_ms = None

    def load(self):
        t0 = time.perf_counter()
        try:
            self.pool = [new_pipeline() for _ in range(WORKERS)]
            self.load_ms = round((time.perf_counter() - t0) * 1000)
            ok, why = verify_models()
            if not ok:
                self.reason = why
                log("models_unverified", reason=why)
                return
            t1 = time.perf_counter()
            warm = synthetic_warmup_image()
            for p in self.pool:
                for _ in range(2):
                    run_ocr(p, warm)
            self.warmup_ms = round((time.perf_counter() - t1) * 1000)
            self.free = list(self.pool)
            self.ready, self.reason = True, why
            log("ready", workers=WORKERS, cpu_threads=CPU_THREADS, load_ms=self.load_ms, warmup_ms=self.warmup_ms, det=DET_MODEL, rec=REC_MODEL)
        except Exception as e:  # falha de carga dos pesos: processo vivo, mas nunca "pronto"
            self.reason = f"falha ao carregar modelos: {type(e).__name__}"
            log("load_failed", error=type(e).__name__, detail=str(e)[:200])

    def acquire(self, deadline: float):
        with self.cond:
            if not self.free and self.waiting >= QUEUE_MAX:
                return None, "busy"
            self.waiting += 1
            try:
                while not self.free:
                    left = deadline - time.monotonic()
                    if left <= 0:
                        return None, "deadline"
                    self.cond.wait(left)
                return self.free.pop(), None
            finally:
                self.waiting -= 1

    def release(self, p):
        with self.cond:
            self.free.append(p)
            self.cond.notify()


ENGINE = Engine()


def synthetic_warmup_image() -> np.ndarray:
    from PIL import ImageDraw
    img = Image.new("RGB", (900, 400), "white")
    d = ImageDraw.Draw(img)
    for i, line in enumerate(["DESTINATARIO", "Maria Teste", "Rua Exemplo 100 Bloco 1 Apto 11", "CEP 01000-000"]):
        d.text((30, 30 + i * 80), line, fill="black")
    return np.asarray(img)


# ---------------------------------------------------------------------------------------------------------------------
# Leitura
# ---------------------------------------------------------------------------------------------------------------------
def decode(body: bytes, mime: str) -> Image.Image:
    if mime not in ALLOWED_MIME:
        raise ValueError("tipo não suportado")
    if not body or len(body) > MAX_BYTES:
        raise ValueError("tamanho inválido")
    im = Image.open(io.BytesIO(body))
    if im.format != ALLOWED_MIME[mime]:
        raise ValueError("conteúdo não corresponde ao tipo")
    w, h = im.size
    if w < 64 or h < 64 or w * h > MAX_PIXELS:
        raise ValueError("dimensões inválidas")
    im.load()
    im = ImageOps.exif_transpose(im)  # orientação EXIF da câmera
    return im.convert("RGB")


def quality(gray: np.ndarray) -> dict:
    import cv2
    blur = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    bright = float(gray.mean())
    contrast = float(gray.std())
    glare = float((gray >= 250).mean())
    warnings = []
    if blur < 60:
        warnings.append("blur")
    if bright < 70:
        warnings.append("dark")
    if contrast < 35:
        warnings.append("low_contrast")
    # Etiqueta é branca: pixel estourado só indica reflexo numa FOTO com fundo (brilho médio menor). Heurística fraca,
    # documentada; o motivo real de dúvida vem da confiança baixa na região do endereço.
    if glare > 0.08 and bright < 200:
        warnings.append("glare")
    return {"blur": round(blur, 1), "brightness": round(bright, 1), "contrast": round(contrast, 1), "glare": round(glare, 4), "warnings": warnings}


def read_barcodes(gray: np.ndarray, W: int, H: int) -> list[dict]:
    import zxingcpp
    out = []
    try:
        for b in zxingcpp.read_barcodes(gray):
            pos = b.position
            xs = [pos.top_left.x, pos.top_right.x, pos.bottom_left.x, pos.bottom_right.x]
            ys = [pos.top_left.y, pos.top_right.y, pos.bottom_left.y, pos.bottom_right.y]
            out.append({"format": str(b.format).split(".")[-1], "text": b.text[:120],
                        "box": [round(min(xs) / W, 4), round(min(ys) / H, 4), round(max(xs) / W, 4), round(max(ys) / H, 4)]})
    except Exception as e:
        log("barcode_error", error=type(e).__name__)
    return out[:12]


def run_ocr(pipeline, arr: np.ndarray) -> list[dict]:
    res = pipeline.predict(arr)
    regions = []
    for r in res:
        texts, scores, polys = r["rec_texts"], r["rec_scores"], r["rec_polys"]
        for text, score, poly in zip(texts, scores, polys):
            if not text or not str(text).strip():
                continue
            p = np.asarray(poly)
            regions.append({"text": str(text), "score": float(score), "poly": p.astype(float).tolist(),
                            "px": [float(p[:, 0].min()), float(p[:, 1].min()), float(p[:, 0].max()), float(p[:, 1].max())]})
    return regions


def layout_boxes(regions: list[dict], arr_w: int, arr_h: int, rot180: bool) -> tuple[list[list[float]], dict]:
    """Caixas normalizadas no referencial da ETIQUETA (não da foto): corrige a inclinação pelo ângulo mediano das linhas
    e espelha quando a maioria das linhas veio de cabeça para baixo. Só geometria; o texto lido não muda.
    Medido: com giro de 7° as linhas se misturavam no agrupamento; com 180° destinatário e remetente trocavam de lugar."""
    import math
    angles = []
    for r in regions:
        p = np.asarray(r.get("poly") or [])
        if p.shape == (4, 2):
            dx, dy = p[1][0] - p[0][0], p[1][1] - p[0][1]
            if abs(dx) > 2 * abs(dy) and abs(dx) > 20:
                a = math.degrees(math.atan2(dy, dx))
                angles.append(a - 180 if a > 90 else a + 180 if a < -90 else a)
    ang = float(np.median(angles)) if angles else 0.0
    cx, cy = arr_w / 2, arr_h / 2
    th = math.radians(-ang) if abs(ang) >= 1.0 else 0.0
    c, s_ = math.cos(th), math.sin(th)
    out = []
    for r in regions:
        p = np.asarray(r.get("poly") or [[r["px"][0], r["px"][1]], [r["px"][2], r["px"][3]]], dtype=float)
        x = (p[:, 0] - cx) * c - (p[:, 1] - cy) * s_ + cx
        y = (p[:, 0] - cx) * s_ + (p[:, 1] - cy) * c + cy
        b = [x.min() / arr_w, y.min() / arr_h, x.max() / arr_w, y.max() / arr_h]
        if rot180:
            b = [1 - b[2], 1 - b[3], 1 - b[0], 1 - b[1]]
        out.append([round(min(1.0, max(0.0, v)), 4) for v in b])
    return out, {"deskew_deg": round(ang, 2) if th else 0.0, "rot180": rot180}


def scale_for_det(im: Image.Image) -> tuple[np.ndarray, float]:
    w, h = im.size
    f = min(1.0, MAX_SIDE / max(w, h))
    if f < 1.0:
        im = im.resize((round(w * f), round(h * f)), Image.Resampling.LANCZOS)
    return np.asarray(im), f


def second_pass(pipeline, original: Image.Image, f: float, regions: list[dict]) -> tuple[list[dict], dict]:
    """No máximo UMA variante (contraste local adaptativo + redução leve de ruído) só nas regiões duvidosas.
    A foto original nunca é alterada; a variante vive só em memória."""
    import cv2
    weak = [r for r in regions if r["score"] < SECOND_PASS_MIN_SCORE]
    if not weak:
        return regions, {"applied": False}
    x1 = min(r["px"][0] for r in weak) / f; y1 = min(r["px"][1] for r in weak) / f
    x2 = max(r["px"][2] for r in weak) / f; y2 = max(r["px"][3] for r in weak) / f
    pad = 0.15 * max(x2 - x1, y2 - y1, 40)
    W, H = original.size
    box = (max(0, int(x1 - pad)), max(0, int(y1 - pad)), min(W, int(x2 + pad)), min(H, int(y2 + pad)))
    crop = np.asarray(original.crop(box).convert("L"))
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(crop)
    variant = cv2.fastNlMeansDenoising(clahe, None, h=7, templateWindowSize=7, searchWindowSize=15)
    variant_rgb = cv2.cvtColor(variant, cv2.COLOR_GRAY2RGB)
    again = run_ocr(pipeline, variant_rgb)
    replaced = 0
    merged = []
    for r in regions:
        if r["score"] >= SECOND_PASS_MIN_SCORE:
            merged.append(r); continue
        # Mesma região na variante: maior sobreposição com a caixa original (coordenadas convertidas).
        rx1, ry1, rx2, ry2 = (r["px"][0] / f - box[0], r["px"][1] / f - box[1], r["px"][2] / f - box[0], r["px"][3] / f - box[1])
        best, best_iou = None, 0.0
        for a in again:
            ax1, ay1, ax2, ay2 = a["px"]
            ix = max(0, min(rx2, ax2) - max(rx1, ax1)); iy = max(0, min(ry2, ay2) - max(ry1, ay1))
            inter = ix * iy
            union = (rx2 - rx1) * (ry2 - ry1) + (ax2 - ax1) * (ay2 - ay1) - inter
            iou = inter / union if union > 0 else 0
            if iou > best_iou:
                best, best_iou = a, iou
        # Nunca substitui a leitura original: a variante vira leitura ALTERNATIVA (origem registrada). Se divergir,
        # quem interpreta mantém a dúvida; se concordar, reforça. (Medido: a variante leu "23 12" como "97".)
        if best and best_iou >= 0.3:
            merged.append({**r, "alt": {"text": best["text"], "score": best["score"], "source": "variant_clahe"}}); replaced += 1
        else:
            merged.append(r)
    return merged, {"applied": True, "variant": "clahe+denoise", "weak_regions": len(weak), "alternatives": replaced}


def handle_read(body: bytes, mime: str, deadline: float, allow_second: bool) -> dict:
    t = {}
    t0 = time.perf_counter()
    im = decode(body, mime)
    W, H = im.size
    t["decode"] = (time.perf_counter() - t0) * 1000
    t1 = time.perf_counter()
    gray = np.asarray(im.convert("L"))
    q = quality(gray)
    t["quality"] = (time.perf_counter() - t1) * 1000
    t2 = time.perf_counter()
    barcodes = read_barcodes(gray, W, H)  # imagem ORIGINAL (resolução cheia) para os códigos
    t["barcode"] = (time.perf_counter() - t2) * 1000
    pipeline, why = ENGINE.acquire(deadline)
    if pipeline is None:
        raise BusyError(why or "busy")
    try:
        t3 = time.perf_counter()
        arr, f = scale_for_det(im)
        regions = run_ocr(pipeline, arr)
        t["ocr"] = (time.perf_counter() - t3) * 1000
        last = dict(getattr(pipeline, "last", {}))   # lido antes de devolver o processador (outra leitura sobrescreve)
        rot_ratio = last.pop("rot180_ratio", 0)
        for k, v in last.items():
            t[f"ocr_{k}"] = v
        sp = {"applied": False}
        # Segunda passagem só com dúvida concreta e tempo útil (estimativa: metade do tempo da primeira).
        if allow_second and time.monotonic() + (t["ocr"] / 1000) * 0.6 < deadline:
            t4 = time.perf_counter()
            regions, sp = second_pass(pipeline, im, f, regions)
            if sp.get("applied"):
                t["second_pass"] = (time.perf_counter() - t4) * 1000
                ENGINE.stats["second_pass"] += 1
        elif allow_second:
            sp = {"applied": False, "skipped": "deadline"}
    finally:
        ENGINE.release(pipeline)
    t["total"] = (time.perf_counter() - t0) * 1000
    rot180 = rot_ratio > 0.5
    boxes, layout = layout_boxes(regions, arr.shape[1], arr.shape[0], rot180)
    out_regions = [{"text": r["text"][:200], "score": round(r["score"], 4), "box": b,
                    **({"alt": {"text": r["alt"]["text"][:200], "score": round(r["alt"]["score"], 4), "source": r["alt"]["source"]}} if r.get("alt") else {})}
                   for r, b in zip(regions, boxes)][:300]
    return {
        "version": {"service": SERVICE_VERSION, "det": DET_MODEL, "rec": REC_MODEL, "rec_engine": REC_ENGINE, "paddleocr": paddle_version()},
        "image": {"width": W, "height": H},
        "regions": out_regions,
        "barcodes": barcodes,
        "quality": q,
        "second_pass": sp,
        "layout": layout,
        "timings_ms": {k: round(v, 1) for k, v in t.items()},
        "deadline_exceeded": time.monotonic() > deadline,
    }


_PV = None
def paddle_version():
    global _PV
    if _PV is None:
        try:
            import paddleocr
            _PV = paddleocr.__version__
        except Exception:
            _PV = "unknown"
    return _PV


class BusyError(Exception):
    pass


def process_stats() -> dict:
    try:
        import psutil
        p = psutil.Process()
        ct = p.cpu_times()
        return {"rss_mb": round(p.memory_info().rss / 2**20, 1), "cpu_user_s": round(ct.user, 2), "cpu_system_s": round(ct.system, 2),
                "threads": p.num_threads(), "cpu_count": psutil.cpu_count()}
    except Exception:
        return {"rss_mb": None}


class Handler(BaseHTTPRequestHandler):
    server_version = "pp-ocr"
    sys_version = ""

    def log_message(self, *_):  # sem log padrão (poderia conter caminho/cabeçalhos)
        pass

    def send(self, code: int, payload: dict):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def crop(self):
        """Recorte da região do destino (coordenadas normalizadas) para a reserva: só o necessário, em memória."""
        try:
            length = int(self.headers.get("Content-Length", "0"))
            box = [float(v) for v in (self.headers.get("X-Crop-Box") or "").split(",")]
            if length <= 0 or length > MAX_BYTES or len(box) != 4 or not all(0 <= v <= 1 for v in box) or box[2] <= box[0] or box[3] <= box[1]:
                raise ValueError("pedido inválido")
            body = self.rfile.read(length)
            im = decode(body, (self.headers.get("Content-Type") or "").split(";")[0].strip().lower())
            W, H = im.size
            c = im.crop((int(box[0] * W), int(box[1] * H), int(box[2] * W), int(box[3] * H)))
            c.thumbnail((1024, 1024))
            buf = io.BytesIO()
            c.save(buf, "JPEG", quality=88)
            data = buf.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, Image.DecompressionBombError, Image.UnidentifiedImageError, OSError) as e:
            return self.send(422, {"error": "invalid_image", "detail": type(e).__name__})

    def discard_body(self):
        """Lê e descarta o corpo (limitado a MAX_BYTES) antes de responder com erro. Sem isso, quem está na frente
        (túnel/proxy) vê a conexão reiniciada e devolve 502 no lugar do status real. Corpo acima do limite: fecha."""
        try:
            n = int(self.headers.get("Content-Length", "0") or 0)
        except ValueError:
            n = 0
        if 0 < n <= MAX_BYTES:
            self.rfile.read(n)
        elif n > MAX_BYTES:
            self.close_connection = True

    def authorized(self) -> bool:
        got = self.headers.get("Authorization", "")
        return bool(TOKEN) and hmac.compare_digest(got.encode(), f"Bearer {TOKEN}".encode())

    def do_GET(self):
        if self.path == "/healthz":
            return self.send(200, {"ok": True, "service": SERVICE_VERSION})
        if self.path == "/readyz":
            return self.send(200 if ENGINE.ready else 503, {"ready": ENGINE.ready, "reason": ENGINE.reason,
                                                            "load_ms": ENGINE.load_ms, "warmup_ms": ENGINE.warmup_ms})
        if self.path == "/v1/stats":
            if not self.authorized():
                return self.send(401, {"error": "unauthorized"})
            return self.send(200, {**process_stats(), **ENGINE.stats, "workers": WORKERS, "cpu_threads": CPU_THREADS,
                                   "queue_max": QUEUE_MAX, "waiting": ENGINE.waiting})
        return self.send(404, {"error": "not_found"})

    def do_POST(self):
        if self.path not in ("/v1/read", "/v1/crop"):
            self.discard_body()
            return self.send(404, {"error": "not_found"})
        if not self.authorized():
            self.discard_body()
            return self.send(401, {"error": "unauthorized"})
        if self.path == "/v1/crop":
            return self.crop()
        ENGINE.stats["requests"] += 1
        rid = self.headers.get("X-Request-Id", "")[:80]
        rid_h = hashlib.sha256(rid.encode()).hexdigest()[:10] if rid else None
        if not ENGINE.ready:
            self.discard_body()
            return self.send(503, {"error": "not_ready", "reason": ENGINE.reason})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if length <= 0 or length > MAX_BYTES:
            ENGINE.stats["bad_request"] += 1
            self.discard_body()
            return self.send(413 if length > MAX_BYTES else 400, {"error": "invalid_size"})
        mime = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        try:
            deadline_ms = min(MAX_DEADLINE_MS, max(200, int(self.headers.get("X-Deadline-Ms", "6000"))))
        except ValueError:
            deadline_ms = 6000
        deadline = time.monotonic() + deadline_ms / 1000
        body = self.rfile.read(length)
        try:
            out = handle_read(body, mime, deadline, self.headers.get("X-Second-Pass", "auto") != "off")
            ENGINE.stats["ok"] += 1
            log("read", rid=rid_h, regions=len(out["regions"]), barcodes=len(out["barcodes"]), ms=out["timings_ms"],
                second_pass=out["second_pass"].get("applied"), warnings=out["quality"]["warnings"])
            return self.send(200, out)
        except BusyError as e:
            key = "deadline" if str(e) == "deadline" else "busy"
            ENGINE.stats[key] += 1
            log("rejected", rid=rid_h, why=key)
            return self.send(503, {"error": key})
        except (ValueError, Image.DecompressionBombError, Image.UnidentifiedImageError, OSError) as e:
            ENGINE.stats["bad_request"] += 1
            return self.send(422, {"error": "invalid_image", "detail": str(e)[:80] if isinstance(e, ValueError) else type(e).__name__})
        except Exception as e:
            ENGINE.stats["errors"] += 1
            log("error", rid=rid_h, error=type(e).__name__, trace=traceback.format_exc(limit=2)[-300:])
            return self.send(500, {"error": "internal"})
        finally:
            del body


def main():
    if "--write-lock" in sys.argv:
        new_pipeline()  # garante o download oficial dos pesos (PaddleX/BOS) antes de registrar os hashes
        files = hash_models()
        LOCK_FILE.write_text(json.dumps({"det": DET_MODEL, "rec": REC_MODEL, "textline": TEXTLINE_MODEL,
                                         "paddleocr": paddle_version(), "files": files}, indent=2), "utf-8")
        print(f"models.lock.json: {len(files)} arquivos")
        return
    if len(TOKEN) < 32:
        print("OCR_SERVICE_TOKEN ausente ou curto (mín. 32 caracteres).", file=sys.stderr)
        sys.exit(2)
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    httpd.daemon_threads = True
    threading.Thread(target=ENGINE.load, daemon=True).start()
    log("listening", host=HOST, port=PORT, workers=WORKERS, queue_max=QUEUE_MAX)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
