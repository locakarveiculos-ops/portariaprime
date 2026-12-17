// Benchmark REAL do serviço local PaddleOCR sobre etiquetas sintéticas (gen_labels.py), com gabarito.
//   node node_modules/tsx/dist/cli.mjs ocr-bench/bench.mjs --data %LOCALAPPDATA%/pp-stack/ocr-bench/synthetic --out <dir>
// Mede (relógio monotônico): HTTP de ponta a ponta até o serviço, etapas do serviço (decodificação, qualidade, código
// de barras, detecção, orientação, reconhecimento, 2ª passagem), interpretação + hipóteses, conferência no cadastro
// (PGlite local — NÃO representa a latência de rede do Supabase), CPU/RAM do processo do serviço, vazão por
// concorrência e taxa de acerto por campo. Gemini: SÓ simulado (contagem de quando seria chamado; sem tempo inventado).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createDb } from '../tests/db/harness.mjs';
import { httpLocalReader } from '../api/_lib/ocr/local-client.ts';
import { runLabelPipeline } from '../api/_lib/ocr/pipeline.ts';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DATA = arg('data', `${process.env.LOCALAPPDATA}/pp-stack/ocr-bench/synthetic`);
const OUT = arg('out', `${process.env.LOCALAPPDATA}/pp-stack/ocr-bench/results`);
const URL_ = process.env.OCR_SERVICE_URL || 'http://127.0.0.1:8765';
const TOKEN = process.env.OCR_SERVICE_TOKEN || readFileSync(`${process.env.TEMP}/pp-ocr-token.txt`, 'utf8').trim();
const SCENARIOS = (arg('scenarios', 'single,batch10,batch40,batch100,tenants2')).split(',');
const CONC = (arg('concurrency', '1,2,4')).split(',').map(Number);
const truth = JSON.parse(readFileSync(join(DATA, 'truth.json'), 'utf8'));
const img = (f) => readFileSync(join(DATA, 'img', f));

const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]); };
const stats = (xs) => ({ n: xs.length, mean: xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: xs.length ? Math.round(Math.max(...xs)) : null });
const norm = (s) => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const svcStats = async () => (await fetch(`${URL_}/v1/stats`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();

// ---------------------------------------------------------------------------------------------------------------
// Cadastro fictício no banco local (mesmas regras de produção: match_recipient + hipóteses)
// ---------------------------------------------------------------------------------------------------------------
const db = await createDb();
await db.sql('update plans set published = true');
const tenants = {}, porters = {}, unitIds = {};
for (const [k, doc] of [['A', '11444777000161'], ['B', '04252011000110']]) {
  const s = await db.createUser(`s${k}@bench.invalid`);
  tenants[k] = (await db.rpc(s, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `Bench ${k}`, p_slug: `bench-${k.toLowerCase()}`,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  porters[k] = await db.createUser(`p${k}@bench.invalid`);
  await db.sql("insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,'porteiro','active')", [tenants[k], porters[k]]);
  let i = 0;
  for (const r of truth.registry[k]) {
    const key = `${k}:${r.block}:${r.unit}`;
    unitIds[key] ??= (await db.sql('insert into units (tenant_id,block,label) values ($1,$2,$3) returning id', [tenants[k], r.block, r.unit]))[0].id;
    const id = await db.createUser(`r${k}${i++}@bench.invalid`, { name: r.name });
    const st = r.inactive ? 'revoked' : 'active';
    await db.sql('insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,$3,$4)', [tenants[k], id, 'morador', st]);
    await db.sql('insert into unit_memberships (tenant_id,unit_id,user_id,status) values ($1,$2,$3,$4)', [tenants[k], unitIds[key], id, st]);
  }
}
const expectedUnit = (t) => (t.expect ? unitIds[`${t.tenant}:${t.expect.block}:${t.expect.unit}`] ?? null : null);

const reader = httpLocalReader(URL_, TOKEN);
let matchMs = [];
async function evaluateOne(t, mode = 'local') {
  const bytes = img(t.file);
  const tm = performance.now();
  const r = await runLabelPipeline({
    reader: { read: async (b, m, o) => { try { const x = await reader.read(b, m, o); t._svc = x.timings_ms; return x; } catch (e) { if (process.env.BENCH_DEBUG) console.log('causa', e.kind, e.message); throw e; } }, crop: reader.crop },
    match: async (name, hyps) => { const a = performance.now(); const x = await db.rpc(porters[t.tenant], 'match_recipient_hypotheses', { p_tenant: tenants[t.tenant], p_name: name, p_hyps: JSON.stringify(hyps) }); matchMs.push(performance.now() - a); return x; },
  }, { bytes, mime: 'image/jpeg', mode, deadlineAt: performance.now() + 60_000, requestId: t.file });
  if (process.env.BENCH_DEBUG) console.log(t.file, r.localError || '', JSON.stringify({ name: r.label.recipientName, comp: r.label.complement, d: r.decision.decision, reasons: r.decision.reasons, match: r.decision.match?.status, people: r.decision.match?.people }));
  return { t, r, wall: performance.now() - tm };
}

function score(rows) {
  const by = (pred) => rows.filter(pred);
  const acc = (xs, f) => ({ n: xs.length, ok: xs.filter(f).length, rate: xs.length ? +(xs.filter(f).length / xs.length * 100).toFixed(1) : null });
  const withName = by(({ t }) => t.recipient), withExp = by(({ t }) => t.expect);
  const out = {
    recipient: acc(withName, ({ t, r }) => norm(r.label.recipientName) === norm(t.recipient)),
    complement_text: acc(rows, ({ t, r }) => norm(r.label.complement) === norm(t.complement)),
    tracking: acc(rows, ({ t, r }) => r.label.trackingCode === t.tracking),
    carrier: acc(rows, ({ t, r }) => r.label.carrier === t.carrier),
    // Destino: unidade correta exibida (sugerida OU candidata em revisão) quando há gabarito.
    destination_shown_correct: acc(withExp, ({ t, r }) => r.decision.unitId === expectedUnit(t)),
    decision_matches_truth: acc(rows, ({ t, r }) => r.decision.decision === t.decision),
    suggested_wrong_unit: by(({ t, r }) => r.decision.decision === 'suggest' && r.decision.unitId !== expectedUnit(t)).length,
    suggested_where_truth_review: by(({ t, r }) => r.decision.decision === 'suggest' && t.decision === 'review').length,
    abstained_where_truth_suggest: by(({ t, r }) => r.decision.decision !== 'suggest' && t.decision === 'suggest').length,
    would_call_gemini: by(({ r }) => r.decision.klass === 'B' && r.decision.decision !== 'suggest').length,
    local_errors: by(({ r }) => r.localError).length,
  };
  return out;
}

async function runPool(items, concurrency) {
  let i = 0; const rows = []; const t0 = performance.now(); let peakRss = 0, stop = false;
  const s0 = await svcStats();
  const sampler = (async () => { while (!stop) { try { const s = await svcStats(); peakRss = Math.max(peakRss, s.rss_mb || 0); } catch {} await new Promise((r) => setTimeout(r, 250)); } })();
  const firstAt = { v: null };
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (i < items.length) { const t = items[i++]; const x = await evaluateOne(t); rows.push(x); firstAt.v ??= performance.now() - t0; }
  }));
  const wall = performance.now() - t0; stop = true; await sampler;
  const s1 = await svcStats();
  const cpuS = (s1.cpu_user_s + s1.cpu_system_s) - (s0.cpu_user_s + s0.cpu_system_s);
  return { rows, wallMs: Math.round(wall), firstResultMs: Math.round(firstAt.v), throughputPerMin: +(items.length / (wall / 60000)).toFixed(1),
    cpuSeconds: +cpuS.toFixed(1), cpuAvgPct: +((cpuS / (wall / 1000)) * 100 / (s1.cpu_count || 1)).toFixed(1), peakRssMb: peakRss, rssEndMb: s1.rss_mb,
    rejected: { busy: s1.busy - s0.busy, deadline: s1.deadline - s0.deadline } };
}

const ready = await (await fetch(`${URL_}/readyz`)).json();
const svc0 = await svcStats();
const result = { when: new Date().toISOString(), service: { ready, workers: svc0.workers, cpu_threads: svc0.cpu_threads, cpu_count: svc0.cpu_count, rss_mb: svc0.rss_mb },
  dataset: { images: truth.items.length, labels: new Set(truth.items.map((x) => x.label_id)).size, seed: truth.seed }, scenarios: {} };
const only = arg('only', ''); const items = truth.items.filter((x) => !only || x.file.startsWith(only)).slice(0, Number(arg('limit', '100000')));
const byVariant = (v) => items.filter((x) => x.variant === v);

if (SCENARIOS.includes('single')) {
  // Leitura individual sequencial (sem fila): todas as imagens uma a uma.
  matchMs = [];
  const run = await runPool(items, 1);
  const rows = run.rows;
  const svcPart = (k) => rows.map(({ t }) => t._svc?.[k]).filter((x) => typeof x === 'number');
  result.scenarios.single = {
    total_http_ms: stats(rows.map((x) => x.r.timings.local)),
    total_with_rules_ms: stats(rows.map((x) => x.wall)),
    by_variant_http_ms: Object.fromEntries([...new Set(items.map((x) => x.variant))].map((v) => [v, stats(rows.filter(({ t }) => t.variant === v).map((x) => x.r.timings.local))])),
    clear_only_http_ms: stats(rows.filter(({ t }) => t.variant === 'clean').map((x) => x.r.timings.local)),
    service_stages_ms: Object.fromEntries(['decode', 'quality', 'barcode', 'ocr_det', 'ocr_orientation', 'ocr_recognition', 'second_pass', 'total'].map((k) => [k, stats(svcPart(k))])),
    second_pass_applied: rows.filter(({ t }) => typeof t._svc?.second_pass === 'number').length,
    match_ms_pglite: stats(matchMs),
    accuracy_all: score(rows),
    accuracy_by_variant: Object.fromEntries([...new Set(items.map((x) => x.variant))].map((v) => [v, score(rows.filter(({ t }) => t.variant === v))])),
    accuracy_required_cases_clean: score(rows.filter(({ t }) => t.group === 'obrigatorio' && t.variant === 'clean')),
    accuracy_partition_test: score(rows.filter(({ t }) => t.partition === 'teste')),
    cpu: { seconds: run.cpuSeconds, avg_pct: run.cpuAvgPct, peak_rss_mb: run.peakRssMb },
    failures: rows.filter(({ t, r }) => r.decision.decision === 'suggest' && r.decision.unitId !== expectedUnit(t)).map(({ t, r }) => ({ file: t.file, case: t.case, reasons: r.decision.reasons })),
    mismatches_sample: rows.filter(({ t, r }) => r.decision.decision !== t.decision).slice(0, 25).map(({ t, r }) => ({ file: t.file, case: t.case, variant: t.variant,
      truth: t.decision, got: r.decision.decision, reasons: r.decision.reasons.slice(0, 2), complement_read: r.label.complement })),
  };
  console.log('single ok');
}
for (const [name, n] of [['batch10', 10], ['batch40', 40], ['batch100', 100]]) {
  if (!SCENARIOS.includes(name)) continue;
  const sample = items.filter((x) => x.partition === 'teste').concat(items.filter((x) => x.partition !== 'teste')).slice(0, n);
  result.scenarios[name] = {};
  for (const c of CONC) {
    const run = await runPool(sample, c);
    result.scenarios[name][`concurrency_${c}`] = { wall_ms: run.wallMs, first_result_ms: run.firstResultMs, throughput_per_min: run.throughputPerMin,
      per_item_http_ms: stats(run.rows.map((x) => x.r.timings.local)), cpu_seconds: run.cpuSeconds, cpu_avg_pct: run.cpuAvgPct,
      peak_rss_mb: run.peakRssMb, rejected: run.rejected, accuracy: { destination_shown_correct: score(run.rows).destination_shown_correct, suggested_wrong_unit: score(run.rows).suggested_wrong_unit } };
    console.log(name, 'conc', c, run.wallMs, 'ms');
  }
}
if (SCENARIOS.includes('tenants2')) {
  // Dois condomínios simultâneos: 40 de A e 40 de B (B reaproveita imagens de A trocando o tenant — só carga).
  const a = items.filter((x) => x.tenant === 'A').slice(0, 40), b = items.filter((x) => x.tenant === 'A').slice(40, 80).map((x) => ({ ...x, tenant: 'B', expect: null, decision: 'review' }));
  const t0 = performance.now();
  const [ra, rb] = await Promise.all([runPool(a, 2), runPool(b, 2)]);
  result.scenarios.tenants2 = { wall_ms: Math.round(performance.now() - t0), A: { wall_ms: ra.wallMs, per_item: stats(ra.rows.map((x) => x.r.timings.local)) },
    B: { wall_ms: rb.wallMs, per_item: stats(rb.rows.map((x) => x.r.timings.local)) }, rejected: { A: ra.rejected, B: rb.rejected } };
  console.log('tenants2 ok');
}
await db.raw.close();
mkdirSync(OUT, { recursive: true });
const file = join(OUT, `bench-${arg('tag', 'run')}-${Date.now()}.json`);
writeFileSync(file, JSON.stringify(result, null, 1));
console.log('resultado:', file);
