// WhatsApp do Portaria Prime é 100% Evolution (decisão de 10/12/2026): as entradas do motor Whaileys
// (painel do assistente e webhook) ficam desligadas e não tocam banco nem motor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST as whatsapp } from '../../api/whatsapp/[action].ts';
import { POST as webhook } from '../../api/webhooks/infinitepay.ts';

const ENV = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', APP_URL: 'https://portariaprime.com.br',
  WHAILEYS_API_URL: 'https://wh.test', WHAILEYS_PARTNER_KEY: 'p'.repeat(40) };
async function withFetch(fn) {
  const saved = { ...process.env }, original = globalThis.fetch, calls = [];
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url) => { const u = String(url); calls.push(u);
    if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'u1', email: 's@x.invalid' });
    return Response.json([]); };
  try { return { res: await fn(), calls }; } finally { process.env = saved; globalThis.fetch = original; }
}
const tenantId = '11111111-2222-4333-8444-555555555555';

test('painel do assistente (ia-*) desligado: 410 e nada chega ao motor Whaileys', async () => {
  for (const op of ['ia-status', 'ia-connect', 'ia-logout']) {
    const { res, calls } = await withFetch(() => whatsapp(new Request(`https://portariaprime.com.br/api/whatsapp/${op}`, {
      method: 'POST', headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' }, body: JSON.stringify({ tenantId }) })));
    assert.equal(res.status, 410, op);
    assert.equal(calls.some((u) => u.startsWith('https://wh.test')), false, op);
  }
});

test('webhook do Whaileys desligado: 410 sem consultar banco nem motor', async () => {
  const { res, calls } = await withFetch(() => webhook(new Request('https://portariaprime.com.br/api/webhooks/infinitepay?a=whaileys', {
    method: 'POST', body: JSON.stringify({ instanceKey: 'ppia-x', key: { id: 'abc' } }) })));
  assert.equal(res.status, 410);
  assert.deepEqual(calls, []);
});
