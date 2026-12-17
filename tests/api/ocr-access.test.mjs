// Caminho autenticado Vercel → Cloudflare Access → túnel → OCR: credencial só no host HTTPS exato, sem seguir
// redirecionamento, falhas mapeadas sem repetição; sonda com etiqueta fictícia sem efeitos; comparação sem efeito operacional.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessHeaders, httpLocalReader, LocalOcrError } from '../../api/_lib/ocr/local-client.ts';
import { ocrProbe } from '../../api/_lib/ocr/probe.ts';
import { runShadow, SHADOW_RPCS } from '../../api/_lib/ocr/shadow-worker.ts';

const OK = { version: { service: 'pp-ocr-service/1.1.0', rec: 'latin_PP-OCRv5_mobile_rec', rec_engine: 'onnxruntime' }, regions: [], barcodes: [], quality: { warnings: [] }, timings_ms: { total: 4200 } };
function withEnv(vars, fn) {
  const old = {}; for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  return Promise.resolve(fn()).finally(() => { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });
}
function fakeFetch(reply) {
  const calls = [], orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init, headers: new Headers(init.headers) }); return reply(String(url), init); };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
const ACCESS = { OCR_ACCESS_CLIENT_ID: 'id-ficticio.access', OCR_ACCESS_CLIENT_SECRET: 'segredo-ficticio' };

test('Access: cabeçalhos só para o host HTTPS exato do OCR; sem variáveis, nada é enviado', async () => {
  const base = new URL('https://ocr.exemplo.invalid');
  assert.deepEqual(accessHeaders(new URL('/v1/read', base), base, undefined, undefined), {});
  assert.deepEqual(Object.keys(accessHeaders(new URL('/v1/read', base), base, 'a', 'b')), ['CF-Access-Client-Id', 'CF-Access-Client-Secret']);
  assert.throws(() => accessHeaders(new URL('http://ocr.exemplo.invalid/v1/read'), new URL('http://ocr.exemplo.invalid'), 'a', 'b'), LocalOcrError, 'http nunca');
  assert.throws(() => accessHeaders(new URL('https://outro.invalid/v1/read'), base, 'a', 'b'), LocalOcrError, 'outro host nunca');
});

test('cliente: envia Access + token do app ao host certo, não segue redirecionamento, mapeia 401/403/503/timeout sem repetir', async () => {
  await withEnv({ ...ACCESS, OCR_SERVICE_URL: 'https://ocr.exemplo.invalid', OCR_SERVICE_TOKEN: 't'.repeat(64) }, async () => {
    const reader = httpLocalReader();
    let f = fakeFetch(() => Response.json(OK));
    try {
      await reader.read(Buffer.from('img'), 'image/jpeg', { deadlineMs: 5000, requestId: 'op-1' });
      const c = f.calls[0];
      assert.equal(new URL(c.url).host, 'ocr.exemplo.invalid');
      assert.equal(c.init.redirect, 'manual', 'redirecionamento nunca é seguido');
      assert.equal(c.headers.get('cf-access-client-id'), 'id-ficticio.access');
      assert.equal(c.headers.get('authorization'), `Bearer ${'t'.repeat(64)}`, 'autenticação interna preservada');
    } finally { f.restore(); }
    for (const [status, why] of [[302, /redirecionamento/], [403, /credencial recusada/], [401, /credencial recusada/], [503, /busy/]]) {
      f = fakeFetch(() => new Response('', { status, headers: status === 302 ? { location: 'https://login.invalid' } : {} }));
      try {
        await assert.rejects(reader.read(Buffer.from('img'), 'image/jpeg', { deadlineMs: 5000, requestId: 'op-2' }), (e) => e instanceof LocalOcrError && why.test(e.message));
        assert.equal(f.calls.length, 1, `HTTP ${status}: uma única tentativa`);
      } finally { f.restore(); }
    }
    f = fakeFetch(() => { throw Object.assign(new Error('demorou'), { name: 'TimeoutError' }); });
    try { await assert.rejects(reader.read(Buffer.from('img'), 'image/jpeg', { deadlineMs: 300, requestId: 'op-3' }), (e) => e.kind === 'timeout'); }
    finally { f.restore(); }
  });
});

test('sonda: etiqueta fictícia com gabarito; sem banco, Gemini ou franquia; falha vira estado, não exceção', async () => {
  const seen = [];
  const reader = { read: async (bytes, mime, o) => { seen.push({ size: bytes.length, mime, id: o.requestId, second: o.secondPass });
    return { ...OK, regions: [
      { text: 'DESTINATARIO: Ana Martins', score: 0.98, box: [0.1, 0.30, 0.6, 0.33] },
      { text: 'Bloco 12B Apto 23', score: 0.97, box: [0.1, 0.34, 0.6, 0.37] },
      { text: 'BR7999978035944A', score: 0.99, box: [0.1, 0.80, 0.6, 0.83] }] }; }, crop: async () => Buffer.alloc(0) };
  const f = fakeFetch(() => { throw new Error('nenhuma rede deveria ser usada'); });
  try {
    const r = await ocrProbe(reader);
    assert.equal(r.ok, true); assert.equal(r.synthetic, true);
    assert.equal(r.version.rec_engine, 'onnxruntime');
    assert.equal(r.expected.destination, true);
    assert.ok(seen[0].size > 10_000 && seen[0].mime === 'image/jpeg' && seen[0].id.startsWith('probe:') && seen[0].second === false);
    assert.equal(f.calls.length, 0, 'sonda não chama banco nem Gemini');
    const bad = await ocrProbe({ read: async () => { throw new LocalOcrError('unavailable', 'fora do ar'); }, crop: async () => Buffer.alloc(0) });
    assert.deepEqual([bad.ok, bad.error], [false, 'unavailable']);
  } finally { f.restore(); }
});

test('sonda pelo agendador: exige o segredo do cron e não executa nenhuma outra tarefa', async () => {
  await withEnv({ CRON_SECRET: 'c'.repeat(40), OCR_SERVICE_URL: undefined, OCR_SERVICE_TOKEN: undefined, SUPABASE_URL: 'https://x.invalid', SUPABASE_SERVICE_ROLE_KEY: 'k', APP_URL: 'https://portariaprime.com.br' }, async () => {
    const f = fakeFetch(() => { throw new Error('nenhuma rede'); });
    try {
      const { POST } = await import('../../api/jobs/tick.ts');
      const call = (auth) => POST(new Request('https://portariaprime.com.br/api/jobs/tick?sonda=ocr', { method: 'POST', headers: auth ? { authorization: `Bearer ${auth}` } : {} }));
      assert.equal((await call(null)).status, 401);
      const r = await call('c'.repeat(40));
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.deepEqual(Object.keys(body), ['ocr_probe'], 'só a sonda; nada do agendador roda');
      assert.deepEqual([body.ocr_probe.ok, body.ocr_probe.synthetic, body.ocr_probe.error], [false, true, 'unconfigured']);
      assert.equal(f.calls.length, 0, 'sem chamadas ao banco, fila de avisos ou Gemini');
    } finally { f.restore(); }
  });
});

test('queda da conexão na comparação: job marcado como falho, só RPCs da fila, nenhuma operacional', async () => {
  const used = [];
  const rpc = { rpc: async (fn, args) => { used.push(fn);
    if (fn === 'ocr_shadow_claim') return { data: used.filter((x) => x === 'ocr_shadow_claim').length === 1 ? [{ id: 'j1', tenant_id: 't', item_id: 'i', photo_path: 'p' }] : [], error: null };
    return { data: null, error: null }; } };
  const out = await runShadow(rpc, async () => Buffer.from('foto'), { read: async () => { throw new LocalOcrError('unavailable'); }, crop: async () => Buffer.alloc(0) }, { budgetMs: 10_000 });
  assert.ok(out.done + out.failed >= 1);
  assert.ok(used.every((fn) => SHADOW_RPCS.has(fn)), `somente fila: ${used.join(',')}`);
});
