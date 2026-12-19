"""
Testes de contrato do serviço de OCR (HTTP real, pipeline SIMULADO — não mede desempenho nem acurácia).
  .venv/Scripts/python -m unittest ocr-service/test_server.py      (ou: cd ocr-service && .venv/Scripts/python -m unittest test_server)
Cobre: autenticação, prontidão, imagem válida/inválida, tipo e tamanho, fila cheia, prazo esgotado, falha ao carregar
pesos e pesos divergentes do lock.
"""
import io
import json
import os
import threading
import time
import unittest
import urllib.request
import urllib.error

os.environ.setdefault("OCR_SERVICE_TOKEN", "t" * 40)
os.environ["OCR_WORKERS"] = "1"
os.environ["OCR_QUEUE_MAX"] = "1"
os.environ["OCR_MAX_BYTES"] = str(400_000)

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
from http.server import ThreadingHTTPServer  # noqa: E402

import server  # noqa: E402

TOKEN = os.environ["OCR_SERVICE_TOKEN"]


class FakePipeline:
    def __init__(self, delay=0.0):
        self.delay = delay

    def predict(self, arr):
        time.sleep(self.delay)
        h, w = arr.shape[:2]
        return [{"rec_texts": ["DESTINATÁRIO", "Maria Teste"], "rec_scores": [0.99, 0.95],
                 "rec_polys": [np.array([[10, 10], [200, 10], [200, 40], [10, 40]]), np.array([[10, 60], [220, 60], [220, 90], [10, 90]])]}]


def jpeg(w=300, h=200):
    buf = io.BytesIO()
    Image.new("RGB", (w, h), "white").save(buf, "JPEG")
    return buf.getvalue()


class ContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # O motor é simulado: não importar o Paddle real na primeira resposta cronometrada.
        cls.previous_version, server._PV = server._PV, 'fake'
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.httpd.daemon_threads = True
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server._PV = cls.previous_version

    def setUp(self):
        e = server.ENGINE
        e.pool = [FakePipeline()]
        e.free = list(e.pool)
        e.ready, e.reason = True, "teste"

    def req(self, path, body=None, headers=None, method=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=body, method=method or ("POST" if body is not None else "GET"))
        for k, v in (headers or {}).items():
            r.add_header(k, v)
        try:
            with urllib.request.urlopen(r, timeout=10) as resp:
                return resp.status, json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read() or b"{}")

    def auth(self, extra=None):
        return {"Authorization": f"Bearer {TOKEN}", "Content-Type": "image/jpeg", **(extra or {})}

    def test_health_and_ready(self):
        self.assertEqual(self.req("/healthz")[0], 200)
        server.ENGINE.ready = False
        self.assertEqual(self.req("/readyz")[0], 503)
        self.assertEqual(self.req("/v1/read", jpeg(), self.auth())[0], 503, "não pronto não lê")

    def test_auth_required(self):
        self.assertEqual(self.req("/v1/read", jpeg(), {"Content-Type": "image/jpeg"})[0], 401)
        self.assertEqual(self.req("/v1/read", jpeg(), {"Authorization": "Bearer errado", "Content-Type": "image/jpeg"})[0], 401)
        self.assertEqual(self.req("/v1/stats")[0], 401)

    def test_valid_image(self):
        code, j = self.req("/v1/read", jpeg(), self.auth({"X-Request-Id": "abc", "X-Second-Pass": "off"}))
        self.assertEqual(code, 200)
        self.assertEqual([r["text"] for r in j["regions"]], ["DESTINATÁRIO", "Maria Teste"])
        self.assertTrue(all(0 <= v <= 1.01 for r in j["regions"] for v in r["box"]))
        self.assertIn("timings_ms", j)
        self.assertEqual(j["version"]["rec"], server.REC_MODEL)

    def test_invalid_inputs(self):
        self.assertEqual(self.req("/v1/read", b"nao-e-imagem" * 10, self.auth())[0], 422)
        self.assertEqual(self.req("/v1/read", jpeg(), self.auth({"Content-Type": "image/gif"}))[0], 422, "tipo fora da lista")
        png = io.BytesIO(); Image.new("RGB", (100, 100)).save(png, "PNG")
        self.assertEqual(self.req("/v1/read", png.getvalue(), self.auth())[0], 422, "conteúdo diferente do tipo declarado")
        self.assertEqual(self.req("/v1/read", jpeg(30, 30), self.auth())[0], 422, "imagem minúscula")
        self.assertEqual(self.req("/v1/read", b"x" * 500_000, self.auth())[0], 413, "acima do limite de bytes")
        self.assertEqual(self.req("/v1/crop", jpeg(), self.auth({"X-Crop-Box": "0.5,0.5,0.1,0.1"}))[0], 422, "recorte inválido")

    def test_queue_full_and_deadline(self):
        e = server.ENGINE
        e.pool = [FakePipeline(delay=1.5)]
        e.free = list(e.pool)
        results = {}
        def slow():
            results["first"] = self.req("/v1/read", jpeg(), self.auth({"X-Deadline-Ms": "5000", "X-Second-Pass": "off"}))[0]
        t1 = threading.Thread(target=slow); t1.start(); time.sleep(0.3)
        # Uma vaga de espera (QUEUE_MAX=1): o segundo espera e estoura o prazo curto.
        t2 = threading.Thread(target=lambda: results.__setitem__("second", self.req("/v1/read", jpeg(), self.auth({"X-Deadline-Ms": "400"}))))
        t2.start(); time.sleep(0.1)
        # Terceiro com a fila cheia: recusado na hora (busy), sem esperar.
        t0 = time.monotonic()
        third = self.req("/v1/read", jpeg(), self.auth({"X-Deadline-Ms": "5000"}))
        self.assertEqual(third[0], 503); self.assertEqual(third[1]["error"], "busy")
        self.assertLess(time.monotonic() - t0, 1.0)
        t1.join(); t2.join()
        self.assertEqual(results["first"], 200)
        self.assertEqual(results["second"][0], 503); self.assertEqual(results["second"][1]["error"], "deadline")

    def test_load_failure_never_ready(self):
        e = server.Engine()
        orig = server.new_pipeline
        server.new_pipeline = lambda: (_ for _ in ()).throw(RuntimeError("pesos corrompidos"))
        try:
            e.load()
        finally:
            server.new_pipeline = orig
        self.assertFalse(e.ready)
        self.assertIn("falha ao carregar", e.reason)

    def test_weights_mismatch_not_ready(self):
        orig_lock, orig_hash = server.LOCK_FILE, server.hash_models
        tmp = server.Path(os.environ.get("TEMP", "/tmp")) / "pp-ocr-lock-test.json"
        tmp.write_text(json.dumps({"files": {"PP-OCRv5_mobile_det/inference.pdiparams": "0" * 64}}), "utf-8")
        server.LOCK_FILE = tmp
        server.hash_models = lambda: {"PP-OCRv5_mobile_det/inference.pdiparams": "f" * 64}
        try:
            ok, why = server.verify_models()
        finally:
            server.LOCK_FILE, server.hash_models = orig_lock, orig_hash
            tmp.unlink(missing_ok=True)
        self.assertFalse(ok)
        self.assertIn("divergentes", why)


class GuardWindowTest(unittest.TestCase):
    def test_p95_only_discount_when_no_overlap_proven(self):
        import runpy
        from pathlib import Path
        check = runpy.run_path(str(Path(__file__).parent / 'deploy' / 'pp-ocr-tubarao-check.py'))
        separate = check['separate_minutes']
        idle = check['idle_window']
        self.assertTrue(idle([], 600, 1500))
        self.assertTrue(idle([{'event': 'read', 't': 1780, 'ms': {'total': 500}}], 600, 1500))
        self.assertFalse(idle([{'event': 'read', 't': 1501, 'ms': {'total': 9000}}], 600, 1500))
        self.assertFalse(idle([{'event': 'ready'}], 600, 1500))
        # Janela [600,1500), leitura de 8 s que cruza o minuto 900. Considerar também a margem de rede.
        events = [{'event': 'read', 't': 902, 'ms': {'total': 8000}}]
        self.assertTrue(separate(events, {720, 1020}, 600, 1500))
        for minutes in [{840}, {900}, set()]:
            self.assertFalse(separate(events, minutes, 600, 1500))
        self.assertFalse(separate([], {780}, 600, 1500))
        for bad in [{'event': 'error'}, {'event': 'rejected'}, {'event': 'read'}, {'event': 'ready'}]:
            self.assertFalse(separate(events + [bad], {720}, 600, 1500))
        self.assertFalse(separate([{'event': 'read', 't': 905, 'ms': {'total': 1000}}], {840}, 600, 1500))


if __name__ == "__main__":
    unittest.main()
