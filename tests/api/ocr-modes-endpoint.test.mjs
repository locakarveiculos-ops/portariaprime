// Endpoint /api/ocr/analyze-label com os modos novos. Supabase, serviço local e Gemini SIMULADOS (fetch interceptado,
// contadores por destino). Prova: modo atual sem nenhuma chamada nova; shadow com resposta oficial idêntica; híbrido
// com foto clara sem Gemini; local sem Gemini mesmo com chave; CNH nunca consulta a política; cliente do serviço local
// com prazo inteiro, erros mapeados e resposta saneada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpLocalReader, LocalOcrError } from '../../api/_lib/ocr/local-client.ts';

const S10 = 'OP330134755BR';
const LOCAL_READ = { version: { rec: 'latin_PP-OCRv5_mobile_rec' }, barcodes: [{ format: 'Code128', text: S10, box: [0, 0, 1, 0.04] }], quality: { warnings: [] },
  regions: ['CORREIOS', S10, 'DESTINATÁRIO', 'Ana Martins', 'Rua das Acácias, 250', 'Bloco 12B Apto 23', 'CEP 01234-567 São Paulo/SP', 'REMETENTE', 'Loja Exemplo Ltda']
    .map((text, i) => ({ text, score: 0.98, box: [0.05, 0.05 + i * 0.06, 0.9, 0.09 + i * 0.06], injected: 'campo extra descartado' })) };
const IMG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');

function env(vars) {
  const saved = {}; for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  return () => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
}

function harness({ policy = 'current', policyError = false, localDown = false, hybridPct = 100, hypStatus = 'matched', reserve = { id: 'res-1' }, requiredMs = 0, paired = false, evidence = { enabled:false } } = {}) {
  const hits = {};
  const hit = (k) => { hits[k] = (hits[k] || 0) + 1; };
  const fetch0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return Response.json({ id: '11111111-1111-4111-8111-111111111111', email: 'p@exemplo.invalid' });
    const rpc = /\/rest\/v1\/rpc\/([a-z_]+)/.exec(u)?.[1];
    if (rpc) {
      hit(`rpc:${rpc}`);
      if (rpc === 'ocr_policy_for') return policyError ? Response.json({ message: 'função ausente' }, { status: 404 }) : Response.json({ mode: policy, ui_deadline_ms: 8000, hybrid_pct: hybridPct });
      if (rpc === 'consume_ocr' || rpc === 'consume_ocr_op') return Response.json(true);
      if (rpc === 'match_recipient') return Response.json({ status: 'matched', unit_id: 'unit-1', alerts: [] });
      if (paired && rpc === 'match_recipient_hypotheses') return Response.json([
        { idx: 0, unit_exists: true, match: { status: 'conflict', unit_id: 'unit-5' } },
        { idx: 1, unit_exists: true, match: { status: 'matched', unit_id: 'unit-15' } },
      ]);
      if (rpc === 'match_recipient_hypotheses') return Response.json([{ idx: 0, match: { status: hypStatus, unit_id: ['matched', 'unit_only', 'name_only'].includes(hypStatus) ? 'unit-1' : null, alerts: [] }, unit_exists: hypStatus !== 'not_found' }]);
      if (rpc === 'ocr_d_check') return Response.json(evidence);
      if (rpc === 'ocr_external_reserve') return Response.json(reserve);
      if (rpc === 'ocr_shadow_enqueue') return Response.json('unavailable');
      return Response.json(null);
    }
    if (u.startsWith('http://ocr.test')) {
      hit('ocr_service');
      if (localDown) throw new TypeError('fetch failed');
      if (requiredMs > Number(new Headers(init.headers).get('x-deadline-ms'))) throw new DOMException('Prazo local', 'TimeoutError');
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + 'k'.repeat(40));
      return Response.json(LOCAL_READ);
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      hit('gemini');
      const cnh = JSON.stringify(init?.body || '').includes('CNH');
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(cnh ? { name: 'Entregador Teste' }
        : { carrier: 'Correios', recipientName: 'Ana Martins', block: paired ? '5B' : '12B', unit: '23', confidence: 92 }) }] } }], usageMetadata: { promptTokenCount: 10 } });
    }
    throw new Error('rede inesperada no teste: ' + u);
  };
  return { hits, restore: () => { globalThis.fetch = fetch0; } };
}

const call = async (POST, body) => {
  const r = await POST(new Request('https://x.test/api/ocr/analyze-label', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer user-token' },
    body: JSON.stringify({ tenantId: '22222222-2222-4222-8222-222222222222', imageBase64: IMG, ...body }) }));
  return { status: r.status, body: await r.json() };
};
const BASE_ENV = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', GEMINI_API_KEY: 'chave-de-teste-nao-real',
  OCR_SERVICE_URL: 'http://ocr.test', OCR_SERVICE_TOKEN: 'k'.repeat(40), APP_URL: 'https://portariaprime.com.br' };

test('modo atual (padrão, chave do servidor desligada): nenhuma consulta de política, nenhum serviço local', async () => {
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: undefined });
  const h = harness({ policy: 'hybrid' });
  try {
    const { POST } = await import('../../api/ocr/analyze-label.ts');
    const r = await call(POST, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.match.unit_id, 'unit-1');
    assert.equal(r.body.decision, undefined, 'contrato atual intacto');
    assert.deepEqual(h.hits, { 'rpc:consume_ocr': 1, gemini: 1, 'rpc:match_recipient': 1, 'rpc:ai_calls_log': 1 });
  } finally { h.restore(); restore(); }
});

test('chave ligada: política "current" ou erro de política = fluxo atual; shadow conta amostra sem mudar a resposta', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  for (const [policy, policyError] of [['current', false], ['hybrid', true]]) {
    const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
    const h = harness({ policy, policyError });
    try {
      const r = await call(POST, {});
      assert.equal(r.status, 200);
      assert.equal(h.hits.ocr_service, undefined, `${policy}/${policyError}: sem serviço local`);
      assert.equal(h.hits.gemini, 1);
    } finally { h.restore(); restore(); }
  }
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  const base = harness({ policy: 'current' });
  let official;
  try { official = (await call(POST, {})).body; } finally { base.restore(); }
  const h = harness({ policy: 'shadow' });
  try {
    const r = await call(POST, {});
    assert.deepEqual(r.body, official, 'shadow: resposta oficial idêntica');
    assert.equal(h.hits['rpc:ocr_shadow_enqueue'], 1);
    assert.equal(h.hits.ocr_service, undefined, 'individual sem foto retida: nenhuma leitura experimental');
    assert.equal(h.hits.gemini, 1, 'shadow não chama o Gemini uma segunda vez');
  } finally { h.restore(); restore(); }
});

test('híbrido: foto clara pelo leitor local, 1 débito por leitura lógica, zero Gemini; local fora do ar = revisão sem Gemini', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  let h = harness({ policy: 'hybrid' });
  try {
    const r = await call(POST, { opId: 'op-12345678' });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.decision, r.body.match.unit_id, r.body.ocrEngine, r.body.requiresConfirmation], ['suggest', 'unit-1', 'paddle', true]);
    assert.equal(r.body.trackingCode, S10);
    assert.deepEqual([h.hits.ocr_service, h.hits['rpc:consume_ocr_op'], h.hits['rpc:consume_ocr'], h.hits.gemini], [1, 1, undefined, undefined]);
  } finally { h.restore(); }
  h = harness({ policy: 'local', localDown: true });
  try {
    const r = await call(POST, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.decision, 'review');
    assert.equal(r.body.match?.status === 'matched' && r.body.match.unit_id, false, 'nada pré-selecionado');
    assert.equal(h.hits.gemini, undefined, 'modo local: zero Gemini mesmo com chave presente');
  } finally { h.restore(); restore(); }
});

test('CNH nunca consulta a política nem o leitor local (modelos de CNH inalterados)', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  const h = harness({ policy: 'local' });
  try {
    await call(POST, { kind: 'cnh' });
    assert.equal(h.hits['rpc:ocr_policy_for'], undefined);
    assert.equal(h.hits.ocr_service, undefined);
    assert.equal(h.hits.gemini, 1);
  } finally { h.restore(); restore(); }
});

test('cliente do serviço local: prazo inteiro (fração quebrava tudo), erros mapeados e resposta saneada', async () => {
  const fetch0 = globalThis.fetch;
  const seen = [];
  const reply = { value: () => Response.json(LOCAL_READ) };
  globalThis.fetch = async (url, init) => { seen.push(new Headers(init.headers).get('x-deadline-ms')); return reply.value(init); };
  try {
    const r = httpLocalReader('http://ocr.test', 'k'.repeat(40));
    const x = await r.read(Buffer.from('a'), 'image/jpeg', { deadlineMs: 5799.6083, requestId: 'op-x' });
    assert.match(seen[0], /^\d+$/);
    assert.equal(x.regions.length, 9);
    assert.equal(x.regions[0].injected, undefined, 'campos extras descartados');
    for (const [status, kind] of [[503, 'busy'], [422, 'invalid_image'], [413, 'invalid_image'], [500, 'unavailable']]) {
      reply.value = () => new Response('{}', { status });
      await assert.rejects(r.read(Buffer.from('a'), 'image/jpeg', { deadlineMs: 1000, requestId: 'op-x' }), (e) => e instanceof LocalOcrError && e.kind === kind);
    }
    reply.value = () => Response.json({ regions: 'não é lista' });
    await assert.rejects(r.read(Buffer.from('a'), 'image/jpeg', { deadlineMs: 1000, requestId: 'op-x' }), (e) => e.kind === 'invalid_response');
    reply.value = (init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('t'), { name: 'TimeoutError' }))));
    await assert.rejects(r.read(Buffer.from('a'), 'image/jpeg', { deadlineMs: 250, requestId: 'op-x' }), (e) => e.kind === 'timeout');
    await assert.rejects(httpLocalReader(undefined, undefined).read(Buffer.from('a'), 'image/jpeg', { deadlineMs: 1000, requestId: 'x' }), (e) => e.kind === 'unconfigured');
  } finally { globalThis.fetch = fetch0; }
});

test('híbrido liberado só para a fração configurada das leituras individuais (id estável); fora dela, fluxo atual intacto', async () => {
  const { POST, inFraction } = await import('../../api/ocr/analyze-label.ts');
  assert.equal(inFraction('op-12345678', 0), false);
  assert.equal(inFraction('', 100), false, 'sem id estável: fora da fração');
  assert.equal(inFraction('op-12345678', 100), true);
  const ids = Array.from({ length: 400 }, (_, i) => `op-${String(i).padStart(8, '0')}`);
  const n10 = ids.filter((id) => inFraction(id, 10)).length;
  assert.ok(n10 > 20 && n10 < 60, `10% de 400 ≈ 40: ${n10}`);
  assert.deepEqual(ids.map((id) => inFraction(id, 10)), ids.map((id) => inFraction(id, 10)), 'estável');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  try {
    for (const [pct, body, local] of [[0, { opId: 'op-12345678' }, undefined], [100, {}, 1], [100, { opId: 'op-12345678' }, 1]]) {
      const h = harness({ policy: 'hybrid', hybridPct: pct });
      try {
        const r = await call(POST, body);
        assert.equal(r.status, 200);
        assert.equal(h.hits.ocr_service, local, `pct ${pct}, opId ${!!body.opId}: leitor local (sem opId = app antigo; o servidor gera o id)`);
        assert.equal(h.hits.gemini, local ? undefined : 1, 'fora da fração: Gemini atual, uma vez');
      } finally { h.restore(); }
    }
  } finally { restore(); }
});

test('híbrido individual: sem sugestão segura do leitor local, a segunda opção é o Gemini ATUAL (1 chamada, 1 modelo, sem novo débito)', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on', GEMINI_OCR_MODEL: 'modelo-aprovado-teste' });
  try {
    for (const [why, opts] of [['nenhum morador confere', { hypStatus: 'not_found' }], ['leitor local fora do ar', { localDown: true }]]) {
      const h = harness({ policy: 'hybrid', ...opts });
      try {
        const r = await call(POST, { opId: 'op-12345678' });
        assert.equal(r.status, 200, why);
        assert.deepEqual([r.body.ocrEngine, r.body.secondOption, r.body.match?.unit_id], ['gemini', true, 'unit-1'], `${why}: resposta do fluxo atual`);
        assert.equal(h.hits.gemini, 1, `${why}: uma única chamada paga`);
        assert.deepEqual([h.hits['rpc:ocr_external_reserve'], h.hits['rpc:ocr_external_finish'], h.hits['rpc:consume_ocr_op'], h.hits['rpc:consume_ocr']], [1, 1, 1, undefined],
          `${why}: orçamento registrado; franquia debitada uma vez só`);
      } finally { h.restore(); }
    }
    const paired = harness({ policy: 'hybrid', localDown: true, paired: true });
    try {
      const { body } = await call(POST, { opId: 'op-espelho-123' });
      assert.equal(body.ocrEngine, 'gemini');
      assert.equal(body.decision, 'review');
      assert.equal(body.match.unit_id, null);
      assert.equal(body.block, null);
      assert.equal(body.candidateUnitId, 'unit-15');
      assert.match(body.hint, /5B e 15B/);
      assert.equal(paired.hits.gemini, 1);
    } finally { paired.restore(); }
    // Conflito de cadastro: nunca vai para a IA decidir a pessoa.
    let h = harness({ policy: 'hybrid', hypStatus: 'conflict' });
    try {
      const r = await call(POST, { opId: 'op-12345678' });
      assert.deepEqual([r.body.decision, h.hits.gemini], ['review', undefined], 'conflito: revisão humana, zero Gemini');
    } finally { h.restore(); }
    // Orçamento recusado (limite/disjuntor): fica a pendência do leitor local, sem chamada paga.
    h = harness({ policy: 'hybrid', hypStatus: 'not_found', reserve: { refused: 'daily_limit' } });
    try {
      const r = await call(POST, { opId: 'op-12345678' });
      assert.deepEqual([r.body.decision, h.hits.gemini], ['review', undefined]);
    } finally { h.restore(); }
    // Foto clara: o leitor local resolve; nenhuma chamada ao Gemini.
    h = harness({ policy: 'hybrid' });
    try {
      const r = await call(POST, { opId: 'op-12345678' });
      assert.deepEqual([r.body.decision, r.body.ocrEngine, h.hits.gemini], ['suggest', 'paddle', undefined]);
    } finally { h.restore(); }
  } finally { restore(); }
});

test('D2: apenas correspondência exata, sem preenchimento por nome parcial nem reserva em conflito', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS:'on' });
  const exact = { enabled:true, destinations:1, nameUnits:1, peopleHere:1, paired:false, unit:'unit-1' };
  try {
    for (const [evidence,unit] of [[exact,'unit-1'],[{...exact,peopleHere:0},null],[{...exact,paired:true},null],[null,null]]) {
      const h=harness({ policy:'hybrid',evidence });
      try {
        const {body,status}=await call(POST,{opId:'op-d2-12345'});
        assert.equal(status,200);assert.equal(body.match?.unit_id??null,unit);
        assert.equal(body.decision,unit?'suggest':'review');assert.equal(body.bulkEligible,false);
        assert.equal(body.requiresConfirmation,true);assert.equal(h.hits.ocr_service,1);
        assert.equal(h.hits.gemini??0,0);assert.equal(h.hits['rpc:consume_ocr_op'],1);
        assert.equal(h.hits['rpc:ocr_d_check'],1);
      } finally {h.restore()}
    }
  } finally {restore()}
});

test('D2 com o leitor local fora do ar: reserva = fluxo atual do Gemini (unidade conferida no cadastro), trava 5/15 mantida', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS:'on' });
  // Incidente 21/12/2026: a D conferia a leitura do Gemini e apagava a unidade em 17 de 19 etiquetas (portaria digitando).
  const strict = { enabled:true, destinations:1, nameUnits:0, peopleHere:0, paired:false, unit:'unit-1' };
  try {
    for (const evidence of [strict, { ...strict, paired:true }, { enabled:false }]) {
      const h=harness({ policy:'hybrid', evidence, localDown:true });
      try {
        const {body,status}=await call(POST,{opId:'op-d2-local-fora'});
        assert.equal(status,200);
        assert.deepEqual([body.match?.status, body.match?.unit_id, body.block, body.unit, body.ocrEngine],
          ['matched','unit-1','12B','23','gemini'], 'unidade lida pelo Gemini e conferida no cadastro, como no modo atual');
        assert.equal(body.requiresConfirmation,true);
        assert.equal(h.hits.gemini,1);assert.equal(h.hits['rpc:consume_ocr_op'],1);assert.equal(h.hits['rpc:ocr_d_check']??0,0);
      } finally {h.restore()}
    }
    // Blocos 5 e 15 com o mesmo apartamento: sem pré-seleção; a candidata segura fica para conferência.
    const h=harness({ policy:'hybrid', evidence:strict, localDown:true, paired:true });
    try {
      const {body}=await call(POST,{opId:'op-d2-local-par'});
      assert.deepEqual([body.match?.status, body.match?.unit_id, body.block, body.decision, body.candidateUnitId],
        ['ambiguous', null, null, 'review', 'unit-15']);
      assert.equal(h.hits.gemini,1);
    } finally {h.restore()}
  } finally {restore()}
});

test('híbrido individual: 9.318 ms de processamento cabem no prazo efetivo; excedê-lo mantém a reserva única', async () => {
  const { POST, HYBRID_LOCAL_WINDOW_MS } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  try {
    for (const requiredMs of [9318, 15000]) {
      const h = harness({ policy: 'hybrid', requiredMs });
      try {
        const r = await call(POST, { opId: `op-prazo-${requiredMs}` });
        assert.equal(r.status, 200);
        assert.equal(h.hits.ocr_service, 1);
        assert.equal(h.hits['rpc:consume_ocr_op'], 1);
        assert.equal(r.body.ocrEngine, requiredMs === 9318 ? 'paddle' : 'gemini');
        assert.equal(h.hits.gemini ?? 0, requiredMs === 9318 ? 0 : 1);
      } finally { h.restore(); }
    }
    assert.ok(HYBRID_LOCAL_WINDOW_MS + 12000 <= 25000, 'deixar ao menos 5 s para demais etapas no cliente de 30 s');
  } finally { restore(); }
});

test('híbrido: janela do leitor local cobre leituras reais longas; diagnóstico só com códigos (sem nome, unidade ou texto)', async () => {
  const { HYBRID_LOCAL_WINDOW_MS, ocrDiag } = await import('../../api/ocr/analyze-label.ts');
  assert.ok(HYBRID_LOCAL_WINDOW_MS >= 9000, 'motor real do piloto chegou a ~8,2 s');
  const r = { engine: 'paddle', localError: null, timings: { local: 4123.4 },
    decision: { decision: 'fallback', reasons: ['Caractere duvidoso no endereço (12B→I2B): confira na foto.', 'Nenhum morador ativo corresponde à leitura.'] },
    label: { recipientName: 'Maria Fictícia', block: '12B', unit: '23', trackingCode: null, match: { status: 'not_found' } } };
  const d = ocrDiag(r, { match: { status: 'matched' } });
  assert.deepEqual(d, { engine: 'paddle', local_error: null, local_ms: 4123, decision: 'fallback', reasons: ['caractere_duvidoso', 'sem_morador'],
    read: { nome: true, bloco: true, unidade: true, rastreio: false }, match: 'not_found', second: 'matched' });
  const s = JSON.stringify(d);
  for (const pii of ['Maria', '12B', '23"', 'I2B']) assert.equal(s.includes(pii), false, `sem ${pii}`);
  assert.equal(ocrDiag(r, null).second, 'indisponivel');
  assert.equal(ocrDiag(r).second, null);
});

test('híbrido: Paddle encontrou uma unidade no cadastro só pelo endereço ou só pelo nome → candidata para conferir, sem Gemini', async () => {
  const { POST } = await import('../../api/ocr/analyze-label.ts');
  const restore = env({ ...BASE_ENV, OCR_NEW_PATHS: 'on' });
  try {
    for (const hypStatus of ['unit_only', 'name_only']) {
      const h = harness({ policy: 'hybrid', hypStatus });
      try {
        const r = await call(POST, { opId: 'op-candidate-123' });
        assert.equal(r.status, 200);
        const j = r.body;
        assert.equal(j.ocrEngine, 'paddle');
        assert.equal(j.decision, 'review', 'sem nome+unidade conferidos nunca sugere sozinho');
        assert.equal(j.candidateUnitId, 'unit-1', 'o porteiro tem uma opção para conferir');
        assert.equal(j.requiresConfirmation, true);
        assert.equal(h.hits.gemini, undefined, 'Paddle já encontrou a candidata; nada de consulta paga');
        assert.equal(j.match.unit_id, null);
        assert.equal(j.match.status, hypStatus);
        assert.equal(j.bulkEligible, false);
        const retry = await call(POST, { opId: 'op-retry-123', retry: true });
        assert.equal(retry.body.secondOption, true, 'releitura explícita permite a segunda opção');
        assert.equal(h.hits.gemini, 1);
      } finally { h.restore(); }
    }
  } finally { restore(); }
});
