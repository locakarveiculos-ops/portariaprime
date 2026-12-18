#!/usr/bin/env python3
"""
Verificador SOMENTE LEITURA das requisições do Tubarão (Cloudflare Analytics da API que chega à VM), usado pelo protetor.
Compara a janela [agora-20min, agora-5min] com a MESMA janela 24 h antes: volume, 5xx, 52x (timeout/origem) e p95 da origem.
Imprime uma linha JSON: {"verdict": "ok"|"insufficient"|"degraded"|"telemetry_error", ...}. Não gera tráfego no Tubarão.
Ambiente (/etc/pp-ocr/guard.env, root 600): TUBARAO_CF_ANALYTICS_TOKEN (Zone/Analytics/Read só na zona do Tubarão),
TUB_ZONE (padrão tubaraoemprestimo.com.br), TUB_HOST (padrão app-api.tubaraoemprestimo.com.br).
"""
import json, os, sys, urllib.request
from datetime import datetime, timedelta, timezone

TOKEN = os.environ.get("TUBARAO_CF_ANALYTICS_TOKEN", "")
ZONE = os.environ.get("TUB_ZONE", "tubaraoemprestimo.com.br")
HOST = os.environ.get("TUB_HOST", "app-api.tubaraoemprestimo.com.br")
MIN_REQ = int(os.environ.get("TUB_MIN_REQ", "20"))


def call(url, body=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


def window(zone_id, start, end):
    q = """query($z: String!, $s: Time!, $e: Time!, $h: String!) { viewer { zones(filter: { zoneTag: $z }) {
      httpRequestsAdaptiveGroups(limit: 500, filter: { datetime_geq: $s, datetime_lt: $e, clientRequestHTTPHost: $h }) {
        count dimensions { edgeResponseStatus } quantiles { originResponseDurationMsP95 } } } } }"""
    j = call("https://api.cloudflare.com/client/v4/graphql", {"query": q, "variables": {"z": zone_id, "s": start.isoformat().replace("+00:00", "Z"),
                                                                                       "e": end.isoformat().replace("+00:00", "Z"), "h": HOST}})
    if j.get("errors"):
        raise RuntimeError("graphql")
    rows = j["data"]["viewer"]["zones"][0]["httpRequestsAdaptiveGroups"]
    n = sum(x["count"] for x in rows)
    e5 = sum(x["count"] for x in rows if x["dimensions"]["edgeResponseStatus"] >= 500)
    e52x = sum(x["count"] for x in rows if 520 <= x["dimensions"]["edgeResponseStatus"] <= 524)
    ok = [x for x in rows if x["dimensions"]["edgeResponseStatus"] < 500 and x["count"] >= 5 and x["quantiles"]["originResponseDurationMsP95"] is not None]
    p95 = max((x["quantiles"]["originResponseDurationMsP95"] for x in ok), default=None)
    return {"n": n, "e5": e5, "e52x": e52x, "p95": p95}


def main():
    if not TOKEN:
        print(json.dumps({"verdict": "telemetry_error", "reason": "sem_token"})); return
    try:
        z = call(f"https://api.cloudflare.com/client/v4/zones?name={ZONE}")
        zone_id = z["result"][0]["id"]
        now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
        end, start = now - timedelta(minutes=5), now - timedelta(minutes=20)
        cur = window(zone_id, start, end)
        base = window(zone_id, start - timedelta(days=1), end - timedelta(days=1))
    except Exception as e:  # noqa: BLE001 — qualquer falha de leitura é perda de telemetria
        print(json.dumps({"verdict": "telemetry_error", "reason": type(e).__name__})); return
    out = {"host": HOST, "cur": cur, "base": base}
    if cur["n"] < MIN_REQ or base["n"] < MIN_REQ:
        out["verdict"] = "insufficient"
    elif (cur["e5"] >= 3 and cur["e5"] > 2 * base["e5"]) or (cur["e52x"] >= 2 and cur["e52x"] > base["e52x"]):
        out["verdict"], out["reason"] = "degraded", "erros"
    elif cur["p95"] is not None and base["p95"] is not None and cur["p95"] > 1.2 * base["p95"] and cur["p95"] - base["p95"] > 50:
        out["verdict"], out["reason"] = "degraded", "p95"
    else:
        out["verdict"] = "ok"
    print(json.dumps(out))


if __name__ == "__main__":
    sys.exit(main())
