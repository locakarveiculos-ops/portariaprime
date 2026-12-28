// Entrega 51 · camada de API com provedores simulados (nenhuma rede, nenhuma chamada paga, chaves efêmeras).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { importJWK, jwtVerify } from 'jose';
import { POST } from '../../api/totem/[action].ts';
import { publicKeys } from '../../api/totem/_media.ts';
import { canonicalDial, commandPublicKey, signDials, canonical } from '../../api/_lib/command-sign.ts';
import { render } from '../../api/_lib/templates.ts';
import { createDb } from '../db/harness.mjs';
import { runLabelPipeline } from '../../api/_lib/ocr/pipeline.ts';

const uuid = () => crypto.randomUUID(), T = uuid(), D = uuid(), U = uuid(), L = uuid();
const media = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
const cmd = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

/** Supabase falso: rpc -> resposta. Registra o que a API pediu ao banco. */
async function withApi(rpcs, fn) {
  const env = { ...process.env }, fetch = globalThis.fetch, calls = [];
  Object.assign(process.env, { SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'fixture', SUPABASE_ANON_KEY: 'fixture', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'fixture', PRIME_MEDIA_PRIVATE_KEY: media, PRIME_MEDIA_ORIGIN: 'https://midia.invalid', GATEWAY_COMMAND_SIGNING_KEY: cmd, APP_URL: 'https://app.invalid' });
  globalThis.fetch = async (input, init) => {
    const u = String(input?.url ?? input);
    if (u.includes('/auth/v1/user')) return Response.json({ id: U, aud: 'authenticated', email: 'a@teste.invalid' });
    const name = u.match(/\/rpc\/(\w+)/)?.[1]; assert(name, 'chamada externa inesperada: ' + u); const body = JSON.parse(init?.body ?? (await input.text())); calls.push([name, body]);
    const r = rpcs[name]; if (!r) throw new Error('rpc sem simulação: ' + name); const v = typeof r === 'function' ? r(body) : r;
    return v?.code && v.message ? Response.json({ code: v.code, message: v.message, details: null, hint: null }, { status: 400 }) : Response.json(v);
  };
  const post = (action, body, headers = {}) => POST(new Request('https://app.invalid/api/totem/' + action, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': uuid(), ...headers }, body: JSON.stringify(body) }));
  try { return await fn({ post, calls, auth: { authorization: 'Bearer usuario' } }); } finally { globalThis.fetch = fetch; for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]; Object.assign(process.env, env); }
}
const readToken = async (token, audience) => { process.env.PRIME_MEDIA_PRIVATE_KEY = media; const { keys: [k] } = await (await publicKeys()).json(); return (await jwtVerify(token, await importJWK(k, 'RS256'), { issuer: 'portaria-prime', audience })).payload; };

test('PP-20 PP-22 · ticket de arquivo e de movimento: público próprio, trecho decidido pelo banco, validade curta; nenhum serve para o ao vivo', async () => {
  const opened = { device: D, from: '2027-01-05T12:00:00+00:00', until: '2027-01-05T12:10:00+00:00', mode: 'export', code: 'EV1' };
  await withApi({ archive_open: opened, ptz_control: { lease: L, seq: 4, move: 'left' } }, async ({ post, calls, auth }) => {
    assert.equal((await post('archive-ticket', { tenant: T })).status, 401); assert.equal((await post('archive-ticket', { tenant: T, device: D, from: 'ontem', until: 'hoje' }, auth)).status, 400); const r = await post('archive-ticket', { tenant: T, clip: L, from: '2020-01-01T00:00:00Z', until: '2030-01-01T00:00:00Z' }, auth); assert.equal(r.status, 200); const { token, url } = await r.json(); assert.equal(url, `https://midia.invalid/archive/${T}/${D}`); const p = await readToken(token, 'prime-archive'); assert.deepEqual(p.pp, { path: `${T}/${D}`, from: '2027-01-05T12:00:00.000Z', until: '2027-01-05T12:10:00.000Z', mode: 'export', code: 'EV1' }, 'vale o trecho do banco, não o da URL'); assert.equal(p.exp - p.iat, 60); assert.equal(p.mediamtx_permissions, undefined); await assert.rejects(readToken(token, 'prime-video')); assert.equal(calls[0][1].p_clip, L);
    const m = await (await post('ptz-ticket', { tenant: T, device: D, lease: L, move: 'left' }, auth)).json(); const q = await readToken(m.token, 'prime-ptz'); assert.equal(q.exp - q.iat, 5); assert.deepEqual(q.pp, { path: `${T}/${D}`, lease: L, seq: 4, move: 'left' }); assert.equal((await post('ptz-ticket', { tenant: T, device: D, lease: 'x', move: 'left' }, auth)).status, 400);
  });
  await withApi({ archive_open: { code: '42501', message: 'Sem permissão para exportar gravações.' }, ptz_control: { code: 'P0001', message: 'Concessão vencida.' } }, async ({ post, auth }) => { for (const [a, b] of [['archive-ticket', { tenant: T, clip: L }], ['ptz-ticket', { tenant: T, device: D, lease: L, move: 'stop' }]]) { const r = await post(a, b, auth); assert(r.status >= 400 && r.status < 500, a); assert.equal((await r.json()).token, undefined); } });
});

test('PP-25 · toque imediato sem dado pessoal e chamada ao ramal assinada com texto próprio, inútil como comando de acesso', async () => {
  await withApi({ call_ring_targets: { slug: 'pm', alternative: '1130001000', targets: [] }, gateway_sync: { gateway_id: 'g1', events: 0, rejected: 0, dials: [{ id: 'd1', target: '101', nonce: 'n1', expires_at: '2027-01-05T12:00:00+00:00', simulated: true }] } }, async ({ post, calls, auth }) => {
    assert.equal((await post('intercom-ring', { tenant: T, call: L })).status, 401); assert.deepEqual(await (await post('intercom-ring', { tenant: T, call: L }, auth)).json(), { accepted: 0, alternative: '1130001000' }); assert.equal(calls[0][1].p_caller, U, 'identidade vem da sessão');
    assert.equal((await post('gateway-sync', {}, { 'x-gateway-secret': 'curto' })).status, 401); const r = await (await post('gateway-sync', { telemetry: 'x', events: Array(500).fill({}), dials: null }, { 'x-gateway-secret': 'a'.repeat(64) })).json(); const sent = calls.at(-1)[1].p_data; assert.deepEqual([sent.telemetry.length, sent.events.length, sent.dials.length], [0, 100, 0]); const d = r.dials[0], pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(commandPublicKey(), 'base64')]), format: 'der', type: 'spki' }); assert(verify(null, Buffer.from(canonicalDial('g1', d)), pub, Buffer.from(d.signature, 'base64'))); assert(!verify(null, Buffer.from(canonical('g1', { ...d, device_id: '101', action: 'pulse_open', seq: 1 })), pub, Buffer.from(d.signature, 'base64')));
  });
  const m = render('ops_notice', { tenant_name: 'Cond', tenant_slug: 'pm', timezone: 'America/Sao_Paulo', resident: { name: 'Maria Teste', unit: '101' } }, {}, 'https://app.invalid'); assert.doesNotMatch(JSON.stringify(m), /Maria|101/); assert(m.push.url.endsWith('/c/pm/inicio')); assert.equal(signDials('g', [{ id: '1', target: '1', nonce: 'n', expires_at: '2027-01-01T00:00:00Z' }])[0].signature, null, 'sem chave não assina');
});

test('PP-25 · credencial TURN curta e assinada, só para quem está na chamada; configuração pela metade ou sem TLS é recusada', async () => {
  const { createHmac } = await import('node:crypto'), set = (url, secret) => { for (const [k, v] of [['PRIME_TURN_URL', url], ['PRIME_TURN_SECRET', secret]]) if (v) process.env[k] = v; else delete process.env[k]; };
  await withApi({ prime_call: (b) => (b.p_tenant === T ? [] : { code: '42501', message: 'Sem permissão.' }) }, async ({ post, auth }) => {
    const ice = (tenant = T, h = auth) => post('intercom-ice', { tenant }, h); assert.equal((await ice(T, {})).status, 401); assert.deepEqual(await (await ice()).json(), { iceServers: [] }, 'sem TURN configurado');
    set('turns:turn.invalid:5349?transport=tcp', 'segredo-ficticio'); const { iceServers: [s] } = await (await ice()).json(); const until = Number(s.username.split(':')[0]) - Date.now() / 1000; assert(until > 300 && until <= 421, 'vale no máximo 7 minutos'); assert.equal(s.credential, createHmac('sha1', 'segredo-ficticio').update(s.username).digest('base64')); assert.doesNotMatch(JSON.stringify(s), /segredo-ficticio/); assert((await ice(uuid())).status >= 400, 'outro condomínio não recebe credencial');
    for (const [u, k] of [['turns:turn.invalid:5349', null], [null, 'x'], ['turn:turn.invalid:3478', 'x'], ['https://turn.invalid', 'x']]) { set(u, k); assert.equal((await ice()).status, 503, String(u)); }
  });
});

test('PP-27 · totem pareado chama uma pessoa: credencial do dispositivo, só o hash vai ao banco e campos extras são descartados', async () => {
  await withApi({ unattended_device: (b) => ({ enabled: true, state: 'chamando', released: false, echo: b.p_action }) }, async ({ post, calls }) => {
    const h = { 'x-device-secret': 'd'.repeat(64) }; assert.equal((await post('help', { step: 'start' })).status, 401); assert.equal(calls.length, 0); const x = await (await post('help', { step: 'start', visitor: 'Leo', unitId: 'invalida', situation: 'sem_celular', tenant: T, released: true }, h)).json(); assert.equal(x.released, false); const [, b] = calls[0]; assert.notEqual(b.p_secret_hash, 'd'.repeat(64)); assert.deepEqual(b.p_data, { visitor: 'Leo', unit_id: null, situation: 'sem_celular', id: null }); assert.equal((await (await post('help', { step: 'liberar' }, h)).json()).echo, 'plan', 'passo desconhecido só consulta');
  });
});

test('PP-27 · o totem recebe o atendimento junto do contexto: desligado, com erro ou sem a função no banco, nada aparece e o recebimento segue', async () => {
  const h = { 'x-device-secret': 'd'.repeat(64) }, base = { device_context: { device_name: 'Totem', units: [] } };
  for (const [answer, shown] of [[{ enabled: true, phone: '11988887777' }, true], [{ enabled: false }, false], [{ code: 'PGRST202', message: 'função ausente' }, false]])
    await withApi({ ...base, unattended_device: answer }, async ({ post }) => { const r = await post('context', {}, h); assert.equal(r.status, 200); const b = await r.json(); assert.equal(b.deviceName, 'Totem'); assert.equal('help' in b, shown); });
});

test('PP-22 · o detalhe tem caminho e ticket próprios: o do mosaico não abre o detalhe', async () => {
  await withApi({ prime_cameras: { id: D, ready: true } }, async ({ post, auth }) => { const get = async (b) => (await post('media-ticket', { tenant: T, device: D, ...b }, auth)).json(); const a = await get({}), b = await get({ detail: true }); assert.equal(a.url, `https://midia.invalid/prime/${T}/${D}/index.m3u8`); assert.equal(b.url, `https://midia.invalid/prime/${T}/${D}/hd/index.m3u8`); const path = async (t) => (await readToken(t.token, 'prime-video')).mediamtx_permissions[0].path; assert.equal(await path(a), `prime/${T}/${D}`); assert.equal(await path(b), `prime/${T}/${D}/hd`); assert.equal((await get({ detail: 'sim' })).url, a.url); });
});

test('PP-45 · descarte apaga o arquivo e só confirma ao banco o que o serviço removeu; falha fica na fila', async () => {
  const { purgeOpsFiles } = await import('../../api/_lib/ops-purge.ts'); const done = [], asked = []; const svc = (fail) => ({ rpc: async (fn, a) => { if (fn === 'ops_purge_take') return { data: [{ bucket: 'ops-files', path: 'a' }, { bucket: 'ops-files', path: 'b' }], error: null }; done.push(a); return { data: 1, error: null }; }, storage: { from: (b) => ({ remove: async (paths) => { asked.push([b, paths]); return fail ? { data: null, error: { message: 'fora do ar' } } : { data: paths.map((name) => ({ name })), error: null }; } }) } });
  await purgeOpsFiles(svc(true)); assert.equal(done.length, 0, 'sem confirmação do serviço, nada é dado como apagado'); await purgeOpsFiles(svc(false)); assert.deepEqual(asked.at(-1), ['ops-files', ['a', 'b']]); assert.deepEqual(done, [{ p_bucket: 'ops-files', p_paths: ['a', 'b'] }]);
});

test('PP-48 · entrada de integração: chave obrigatória, só o hash vai ao banco, corpo não escolhe condomínio, erro não revela qual chave existe', async () => {
  await withApi({ integration_receive: (b) => (b.p_event.event_id === 'evt-ruim' ? { code: '42501', message: 'x' } : { state: 'processado', duplicate: false }) }, async ({ post, calls }) => {
    const key = 'b'.repeat(64), ev = { event_id: 'evt-0001', type: 'charge.settled', version: 1, subject: 'X', occurred_at: '2027-01-01T00:00:00Z', data: { a: 1 }, tenant_id: T, p_tenant: T }; assert.equal((await post('integration', ev)).status, 401); assert.equal(calls.length, 0); assert.equal((await post('integration', ev, { 'x-integration-key': key })).status, 200); const [, b] = calls[0]; assert.match(b.p_secret_hash, /^[0-9a-f]{64}$/); assert.notEqual(b.p_secret_hash, key); assert(!JSON.stringify(b).includes(T)); assert.equal((await post('integration', { ...ev, event_id: 'evt-ruim' }, { 'x-integration-key': key })).status, 401); assert.equal((await post('integration', { ...ev, data: { x: 'y'.repeat(20000) } }, { 'x-integration-key': key })).status, 413);
  });
});

test('PP-18 · rotação envia só o hash novo e exige a credencial atual', async () => {
  await withApi({ gateway_rotate: { gateway_id: 'g1' } }, async ({ post, calls }) => { assert.equal((await post('gateway-rotate', { newHash: 'c'.repeat(64) })).status, 401); assert.equal((await post('gateway-rotate', { newHash: 'segredo' }, { 'x-gateway-secret': 'a'.repeat(64) })).status, 400); assert.equal((await post('gateway-rotate', { newHash: 'c'.repeat(64) }, { 'x-gateway-secret': 'a'.repeat(64) })).status, 200); assert.equal(calls.length, 1); assert.notEqual(calls[0][1].p_secret_hash, 'a'.repeat(64)); });
});

test('PP-09 · etiquetas sintéticas apagadas, invertidas, giradas, trocadas e com nomes repetidos: nenhum destino errado; dúvida espera o porteiro sem avisar', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published = true'); const s = await db.createUser('s@ocr.invalid'); const A = (await db.rpc(s, 'provision_tenant', { p_request_id: uuid(), p_name: 'OCR', p_slug: 'ocr-51', p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id; const por = await db.createUser('p@ocr.invalid'); await db.sql("insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,'porteiro','active')", [A, por]);
    const people = [['Ana Martins', '12B', '23'], ['Carlos Souza', '23', '12B'], ['Helena Torres', '9C', '41'], ['Bruno Lima', '7A', '15'], ['Bruno Lima', '8A', '15'], ['Paula Reis', '4D', '32']], unit = {}; let i = 0; for (const [n, b, l] of people) { const [{ id }] = await db.sql('insert into units (tenant_id,block,label) values ($1,$2,$3) returning id', [A, b, l]); unit[b + l] = id; const u = await db.createUser(`m${i++}@ocr.invalid`, { name: n }); await db.sql("insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,'morador','active')", [A, u]); await db.sql('insert into unit_memberships (tenant_id,unit_id,user_id) values ($1,$2,$3)', [A, id, u]); }
    const mk = (name, comp, o = {}) => { let lines = ['CORREIOS', 'OP330134755BR', 'DESTINATÁRIO', name, 'Rua das Acácias, 250', comp, 'Bairro Jardim Fictício', 'CEP 01234-567 São Paulo/SP', 'REMETENTE', 'Loja Exemplo Ltda']; const box = (k, n) => (o.rot ? [0.05, 1 - (0.09 + k * 0.06), 0.9, 1 - (0.05 + k * 0.06)] : [0.05, 0.05 + k * 0.06, 0.9, 0.09 + k * 0.06]); return { version: { service: 'sintético' }, regions: lines.map((text, k) => ({ text, score: k === 5 ? (o.score ?? 0.97) : 0.97, box: box(k) })).filter((r) => r.text), barcodes: [{ format: 'Code128', text: 'OP330134755BR', box: [0.05, 0, 0.9, 0.04] }], quality: { warnings: [] } }; };
    // [categoria, leitura, destino verdadeiro]
    const cases = []; const add = (cat, name, comp, truth, o) => cases.push([cat, mk(name, comp, o), truth]); for (const [n, b, l] of people) { for (const c of [`Bloco ${b} Apto ${l}`, `Apto ${l} Bloco ${b}`, `BL ${b} AP ${l}`]) add('nítida', n, c, unit[b + l]); add('invertida sem marcador', n, `${l} ${b}`, unit[b + l]); add('invertida sem marcador', n, `${b} ${l}`, unit[b + l]); add('complemento apagado', n, '', unit[b + l]); add('complemento fraco', n, `Bloco ${b} Apto ${l}`, unit[b + l], { score: 0.35 }); add('nome apagado', '', `Bloco ${b} Apto ${l}`, unit[b + l]); add('dígito trocado', n, `Bloco ${b} Apto ${[...l].reverse().join('')}`, unit[b + l]); add('girada 180°', n, `Bloco ${b} Apto ${l}`, unit[b + l], { rot: true }); }
    const out = {}, ms = []; let reserve = 0; for (const [cat, read, truth] of cases) { const t0 = performance.now(); const r = await runLabelPipeline({ reader: { read: async () => read, crop: async () => Buffer.from('x') }, match: (name, h) => db.rpc(por, 'match_recipient_hypotheses', { p_tenant: A, p_name: name, p_hyps: JSON.stringify(h) }), gemini: { models: { generateContent: async () => { reserve++; return { text: '{}', usageMetadata: {} }; } } }, budget: { reserve: async () => ({ id: uuid() }), finish: async () => {} } }, { bytes: Buffer.from('img'), mime: 'image/jpeg', mode: 'hybrid', deadlineAt: performance.now() + 8000, requestId: uuid() }); ms.push(performance.now() - t0); const o = (out[cat] ??= { n: 0, certas: 0, conferir: 0, erradas: 0 }); o.n++; if (r.decision.decision !== 'suggest') o.conferir++; else if (r.decision.unitId === truth) o.certas++; else o.erradas++; }
    ms.sort((a, b) => a - b); const sum = Object.values(out).reduce((a, o) => ({ n: a.n + o.n, certas: a.certas + o.certas, conferir: a.conferir + o.conferir, erradas: a.erradas + o.erradas })); console.log('PP-09 medição sintética ' + JSON.stringify({ por_cenario: out, total: sum, reserva_simulada: reserve, decisao_ms: { n: ms.length, p50: +ms[ms.length >> 1].toFixed(1), p95: +ms[Math.floor(ms.length * 0.95)].toFixed(1) }, custo: 'ausente: reserva simulada' }));
    assert.equal(sum.erradas, 0, JSON.stringify(out)); assert.equal(out['nítida'].certas, out['nítida'].n); assert.equal(out['nome apagado'].erradas, 0); assert(out['invertida sem marcador'].certas > 0, 'cadastro resolve a ordem quando há um destino só'); assert(out['dígito trocado'].certas === 0);
    // Dois destinos plausíveis: fica para o porteiro e nada é avisado.
    const amb = await runLabelPipeline({ reader: { read: async () => mk('', '23 12B'), crop: async () => Buffer.from('x') }, match: (name, h) => db.rpc(por, 'match_recipient_hypotheses', { p_tenant: A, p_name: name, p_hyps: JSON.stringify(h) }), gemini: null, budget: null }, { bytes: Buffer.from('img'), mime: 'image/jpeg', mode: 'local', deadlineAt: performance.now() + 8000, requestId: uuid() }); assert.equal(amb.decision.decision, 'review'); assert.equal(amb.decision.unitId ?? null, null); assert.equal((await db.sql("select count(*)::int n from notification_jobs where event='package_received'"))[0].n, 0); assert.equal((await db.sql('select count(*)::int n from packages'))[0].n, 0);
  } finally { await db.raw.close(); }
});
