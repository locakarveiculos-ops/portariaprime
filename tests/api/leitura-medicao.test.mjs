// M08 · medição da leitura em cada caminho: só o atual (Gemini), só o leitor próprio (Paddle), híbrido, demora, falha dos dois, etiqueta
// falhada e as duas ordens do endereço ("12B apto 23" e "23 12B"). Provedores simulados por fetch. A medição nunca muda a resposta.
// SNAP=<arquivo> grava só as respostas, para comparar com outra versão do código.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';

const IMG = `data:image/jpeg;base64,${Buffer.from('foto-ficticia').toString('base64')}`, TENANT = '22222222-2222-4222-8222-222222222222', SNAP = {};
Object.assign(process.env, { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', GEMINI_API_KEY: 'chave-ficticia', OCR_SERVICE_URL: 'http://ocr.test', OCR_SERVICE_TOKEN: 'k'.repeat(40), APP_URL: 'https://portariaprime.com.br', OCR_NEW_PATHS: 'on' });
const { POST } = await import('../../api/ocr/analyze-label.ts');
const read = (address, { score = 0.98, name = 'Ana Martins' } = {}) => ({ version: { rec: 'ficticio' }, barcodes: [], quality: { warnings: score < 0.5 ? ['low_contrast'] : [] }, regions: ['CORREIOS', 'DESTINATÁRIO', name, 'Rua das Acácias, 250', address, 'CEP 01234-567 São Paulo/SP', 'REMETENTE', 'Loja Exemplo Ltda'].filter(Boolean).map((text, i) => ({ text, score, box: [0.05, 0.05 + i * 0.06, 0.9, 0.09 + i * 0.06] })) });

/** Cadastro fictício: só existe o apartamento 23 do bloco 12B. O servidor confere cada hipótese de endereço, na ordem recebida. */
const registry = (body, match) => Object.values(body).find(Array.isArray).map((h, idx) => { const yes = match === 'matched' && String(h.block).toUpperCase() === '12B' && String(h.unit) === '23'; return { idx, unit_exists: yes, match: { status: yes ? 'matched' : 'not_found', unit_id: yes ? 'unit-1' : null, alerts: [] } }; });
/** local: resposta do leitor próprio, 'fora' ou 'demora'. gemini: {block, unit}, 'erro' ou 'demora'. log: 'ok', 'erro' ou 'preso'. */
async function run(name, { policy = 'current', local = 'fora', gemini = { block: '12B', unit: '23' }, log = 'ok', match = 'matched' }, body = {}) {
  const calls = [], hits = { local: 0, gemini: 0, debito: 0 }, fetch0 = globalThis.fetch, t0 = Date.now();
  globalThis.fetch = async (url, init) => {
    const u = String(url), rpc = /\/rest\/v1\/rpc\/([a-z_]+)/.exec(u)?.[1]; if (u.includes('/auth/v1/user')) return Response.json({ id: '11111111-1111-4111-8111-111111111111', email: 'p@e2e.invalid' });
    if (rpc === 'ai_calls_log') { if (log === 'preso') return new Promise(() => {}); if (log === 'erro') return Response.json({ message: 'fora' }, { status: 500 }); calls.push(...JSON.parse(init.body).p_calls); return Response.json(1); }
    if (rpc) { if (/^consume_ocr/.test(rpc)) hits.debito++; const m = { ocr_policy_for: { mode: policy, ui_deadline_ms: 8000, hybrid_pct: 100 }, consume_ocr: true, consume_ocr_op: true, match_recipient: { status: match, unit_id: match === 'matched' ? 'unit-1' : null, alerts: [] }, match_recipient_hypotheses: rpc === 'match_recipient_hypotheses' ? registry(JSON.parse(init.body), match) : null, ocr_d_check: { enabled: false }, ocr_external_reserve: { id: 'res-1' }, ocr_shadow_enqueue: 'unavailable' }; return Response.json(m[rpc] ?? null); }
    if (u.startsWith('http://ocr.test')) { hits.local++; if (local === 'fora') throw new TypeError('fetch failed'); if (local === 'demora') throw new DOMException('Prazo local', 'TimeoutError'); return Response.json(local); }
    if (u.includes('generativelanguage')) { hits.gemini++; if (gemini === 'erro') return Response.json({ error: { code: 503, message: 'indisponível' } }, { status: 503 }); if (gemini === 'demora') throw new DOMException('Prazo', 'TimeoutError'); return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ carrier: 'Correios', recipientName: 'Ana Martins', confidence: 92, ...gemini }) }] } }], usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, thoughtsTokenCount: 40 } }); }
    throw new Error(`rede inesperada: ${u}`);
  };
  try {
    const r = await POST(new Request('https://x.test/api/ocr/analyze-label', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer pessoa' }, body: JSON.stringify({ tenantId: TENANT, imageBase64: IMG, opId: '33333333-3333-4333-8333-333333333333', ...body }) })), b = await r.json();
    const answer = { status: r.status, body: JSON.parse(JSON.stringify(b, (k, v) => (/(^|_)(ms|timings?|elapsed\w*|version)$/i.test(k) ? undefined : v))) }; if (name) SNAP[name] = { ...answer, hits }; return { ...answer, hits, calls, ms: Date.now() - t0 };
  } finally { globalThis.fetch = fetch0; }
}
const brief = (r) => r.calls.map((c) => [c.engine, c.status, c.reason]);

test('só o leitor externo (atual): uma foto, uma chamada, tokens medidos', async () => {
  const r = await run('atual', {}); assert.equal(r.status, 200); assert.deepEqual(r.hits, { local: 0, gemini: 1, debito: 1 }); assert.deepEqual(brief(r), [['gemini', 'ok', null]]); const c = r.calls[0]; assert.deepEqual([c.flow, c.in, c.out, c.think, c.tenant], ['individual', 1200, 80, 40, TENANT]); assert.match(c.hash, /^[0-9a-f]{32}$/);
  for (const x of ['Ana', 'Martins', '12B', 'Correios', 'Acácias']) assert.ok(!JSON.stringify(r.calls).includes(x), `${x} fora da medição`); assert.equal((await run('', {})).calls[0].hash, c.hash, 'mesma foto, mesma impressão');
});
test('só o leitor próprio: foto clara não gasta o externo nos modos local e híbrido', async () => { for (const policy of ['local', 'hybrid']) { const r = await run(`proprio-${policy}`, { policy, local: read('Bloco 12B Apto 23') }); assert.equal(r.status, 200); assert.deepEqual(r.hits, { local: 1, gemini: 0, debito: 1 }, policy); assert.deepEqual(brief(r), [['local', 'ok', null]]); } });
test('12B apto 23 e 23 12B: lidos, medidos uma vez e sem trocar bloco com apartamento', async () => {
  for (const [name, text] of [['normal', '12B apto 23'], ['invertido', '23 12B']]) { const r = await run(`endereco-${name}`, { policy: 'hybrid', local: read(text) }); assert.equal(r.status, 200); assert.equal(r.calls.filter((c) => c.engine === 'local').length, 1); assert.ok(r.hits.gemini <= 1); assert.deepEqual([r.body.block, r.body.unit, r.body.match.unit_id], ['12B', '23', 'unit-1'], `${text}: o cadastro decide a ordem`); }
});
test('demora ou queda do leitor próprio: uma reserva, com o motivo; no modo local não há reserva', async () => {
  for (const [local, status] of [['demora', 'tempo'], ['fora', 'erro']]) { const r = await run(`hibrido-${local}`, { policy: 'hybrid', local }); assert.equal(r.status, 200); assert.deepEqual(r.hits, { local: 1, gemini: 1, debito: 1 }, local); assert.deepEqual(brief(r).map((b) => b.slice(0, 2)), [['local', status], ['gemini', 'ok']]); assert.ok(r.calls[1].reason); const only = await run(`local-${local}`, { policy: 'local', local }); assert.equal(only.hits.gemini, 0); }
});
test('os dois falham: nenhuma unidade sugerida, as duas falhas medidas, um débito', async () => {
  for (const gemini of ['erro', 'demora']) { const r = await run(`dois-falham-${gemini}`, { policy: 'hybrid', local: 'fora', gemini }); assert.ok(r.hits.gemini >= 1); assert.equal(r.hits.debito, 1); assert.ok(r.calls.every((c) => c.status !== 'ok')); assert.ok(r.calls.some((c) => c.engine === 'local') && r.calls.some((c) => c.engine === 'gemini')); assert.notEqual(r.body.decision, 'suggest'); assert.ok(!r.body.match?.unit_id, 'sem unidade'); }
});
test('etiqueta falhada: pede revisão e a contagem mostra quem leu', async () => { const r = await run('falhada', { policy: 'hybrid', local: read('1 B Ap 2', { score: 0.41, name: 'A a M rt ns' }), match: 'not_found', gemini: { block: null, unit: null, recipientName: null, confidence: 20 } }); assert.equal(r.status, 200); assert.notEqual(r.body.decision, 'suggest'); assert.ok(!r.body.match?.unit_id); assert.equal(r.calls.filter((c) => c.engine === 'local').length, 1); });
test('medição fora do ar ou presa: mesma resposta, com espera limitada', async () => { const ok = await run('', {}); for (const log of ['erro', 'preso']) { const r = await run('', { log }); assert.deepEqual([r.status, r.body], [ok.status, ok.body], log); assert.ok(r.ms < 4000, `${r.ms} ms`); } });
test('respostas para comparação', () => { if (process.env.SNAP) writeFileSync(process.env.SNAP, JSON.stringify(SNAP, null, 1)); assert.ok(Object.keys(SNAP).length >= 10); });
