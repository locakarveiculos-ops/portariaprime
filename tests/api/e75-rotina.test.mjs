// Entrega 75 · S7 na camada de API: totem pareado pede ajuda com protocolo. Banco simulado, sem rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../../api/totem/[action].ts';

const uuid = () => crypto.randomUUID(), SECRET = 'e'.repeat(64);
async function withApi(rpcs, fn) {
  const env = { ...process.env }, fetch = globalThis.fetch, calls = []; Object.assign(process.env, { SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SERVICE_ROLE_KEY: 'fixture' });
  globalThis.fetch = async (input, init) => { const u = String(input?.url ?? input), name = u.match(/\/rpc\/(\w+)/)?.[1]; assert(name, 'chamada externa inesperada: ' + u); const b = JSON.parse(init?.body ?? (await input.text())); calls.push([name, b]); const r = rpcs[name]; assert(r, 'rpc sem simulação: ' + name); const v = typeof r === 'function' ? r(b) : r; return v?.message && v.code ? Response.json({ ...v, details: null, hint: null }, { status: 400 }) : Response.json(v); };
  const post = (action, body, secret = SECRET) => POST(new Request('https://app.invalid/api/totem/' + action, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': uuid(), ...(secret ? { 'x-device-secret': secret } : {}) }, body: JSON.stringify(body) }));
  try { return await fn({ post, calls }); } finally { globalThis.fetch = fetch; for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
}
test('S7 PP-27 · ajuda no totem: só o hash vai ao banco, campos extras caem, repetição usa o mesmo pedido e passo desconhecido só consulta', async () => {
  await withApi({ help_device: (b) => ({ enabled: true, code: 'AJ12345', state: 'na_fila', released: false, echo: b.p_action }) }, async ({ post, calls }) => {
    assert.equal((await post('help', { kind: 'ajuda', step: 'ask' }, null)).status, 401); assert.equal((await post('help', { kind: 'ajuda', step: 'ask', person: 'Leo' })).status, 400, 'sem identificador do pedido'); assert.equal(calls.length, 0);
    const request = uuid(), r = await (await post('help', { kind: 'ajuda', step: 'ask', request, person: 'L'.repeat(300), need: 'visita', unitId: 'invalida', tenant: uuid(), released: true, state: 'concluido' })).json(); assert.equal(r.released, false); assert.equal(r.code, 'AJ12345');
    const [name, b] = calls[0]; assert.equal(name, 'help_device'); assert.match(b.p_secret_hash, /^[0-9a-f]{64}$/); assert.notEqual(b.p_secret_hash, SECRET); assert.deepEqual(b.p_data, { request, id: null, unit_id: null, person: 'L'.repeat(120), need: 'visita' });
    for (const step of ['liberar', 'take', 'finish', undefined]) assert.equal((await (await post('help', { kind: 'ajuda', step })).json()).echo, 'plan');
  });
});
test('S7 PP-27 · sem o tipo novo, o atendimento da entrega 51 segue igual; recusa do banco chega sem detalhe interno; excesso é barrado', async () => {
  await withApi({ unattended_device: (b) => ({ enabled: true, echo: b.p_action }) }, async ({ post, calls }) => { assert.equal((await (await post('help', { step: 'start', visitor: 'Leo' }, 'f'.repeat(64))).json()).echo, 'start'); assert.equal(calls[0][0], 'unattended_device'); });
  await withApi({ help_device: { code: '42501', message: 'Totem não pareado ou revogado.' } }, async ({ post }) => { const r = await post('help', { kind: 'ajuda', step: 'plan' }, 'a1'.repeat(32)); assert(r.status >= 400 && r.status < 500); assert.equal((await r.json()).enabled, undefined); });
  await withApi({ help_device: { enabled: true } }, async ({ post }) => { let last; for (let i = 0; i < 31; i++) last = await post('help', { kind: 'ajuda', step: 'plan' }, 'b2'.repeat(32)); assert.equal(last.status, 429); });
  // O contexto continua com uma consulta de atendimento só, com ou sem a ajuda nova.
  await withApi({ device_context: { device_name: 'Totem', units: [] }, unattended_device: { enabled: true, phone: '1140000000', assist: true } }, async ({ post, calls }) => { const b = await (await post('context', {})).json(); assert.equal(b.help.assist, true); assert.deepEqual(calls.map((c) => c[0]), ['device_context', 'unattended_device']); });
});
