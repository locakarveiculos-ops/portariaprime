// Sem rede: a reserva só deve enviar quando o principal comprovadamente não aceitou.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendEmail } from '../../api/_lib/channels.ts';

async function run(env, handler, fn) {
  const saved = { ...process.env }; const fetch0 = globalThis.fetch; const calls = [];
  for (const k of ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'BREVO_API_KEY', 'BREVO_FROM_EMAIL']) delete process.env[k];
  Object.assign(process.env, env);
  globalThis.fetch = async (url, init) => { const u = String(url); calls.push({ u, body: JSON.parse(init.body), headers: init.headers }); return handler(u); };
  try { return await fn(calls); } finally { globalThis.fetch = fetch0; process.env = saved; }
}
const BOTH = { RESEND_API_KEY: 'rk', RESEND_FROM_EMAIL: 'Portaria Prime <avisos@portariaprime.com.br>', BREVO_API_KEY: 'bk' };
const send = () => sendEmail('m@x.y', 'Assunto', '<p>x</p>', { filename: 'a.pdf', content: new Uint8Array([37, 80]) }, 'Cond A', { text: 't', idempotencyKey: 'job-1' });
const BREVO = 'https://api.brevo.com/v3/smtp/email', RESEND = 'https://api.resend.com/emails';

test('aceite do Resend encerra o envio sem chamar a Brevo', () => run(BOTH, () => Response.json({ id: 're1' }), async calls => {
  assert.deepEqual(await send(), { status: 'accepted', ref: 're1' });
  assert.deepEqual(calls.map(c => c.u), [RESEND]);
  assert.equal(calls[0].headers['Idempotency-Key'], 'job-1');
  assert.equal(calls[0].body.from, '"Cond A via Portaria Prime" <avisos@portariaprime.com.br>');
  assert.equal(calls[0].body.text, 't');
  assert.deepEqual(calls[0].body.attachments, [{ filename: 'a.pdf', content: 'JVA=' }]);
}));

test('recusa por credencial, cota ou limite do Resend aciona a Brevo uma vez', async () => {
  for (const status of [401, 402, 403, 429]) await run(BOTH, u => u === RESEND ? Response.json({}, { status }) : Response.json({ messageId: 'b1' }), async calls => {
    assert.deepEqual(await send(), { status: 'accepted', ref: 'brevo:b1' });
    assert.deepEqual(calls.map(c => c.u), [RESEND, BREVO]);
    assert.equal(calls[1].body.textContent, 't');
    assert.deepEqual(calls[1].body.attachment, [{ name: 'a.pdf', content: 'JVA=' }]);
  });
});

test('validação inválida ou aceite incerto: não duplica pela reserva', async () => {
  for (const status of [400, 408, 409, 422, 503, 'timeout']) await run(BOTH, () => {
    if (status === 'timeout') throw Error('rede');
    return Response.json({}, { status });
  }, async calls => {
    const r = await send(); assert.equal(r.status, 'failed'); assert.equal(r.permanent, true);
    assert.deepEqual(calls.map(c => c.u), [RESEND]);
  });
});

test('sem Resend usa Brevo; sem ambos mantém canal desabilitado', async () => {
  await run({ BREVO_API_KEY: 'bk', BREVO_FROM_EMAIL: 'avisos@x.y' }, () => Response.json({ messageId: 'b2' }), async calls => {
    assert.equal((await send()).ref, 'brevo:b2'); assert.deepEqual(calls.map(c => c.u), [BREVO]);
  });
  await run({}, () => assert.fail(), async calls => { assert.equal((await send()).status, 'disabled'); assert.equal(calls.length, 0); });
});

test('preserva erro do principal sem reserva; falha ambígua na reserva não é repetida', async () => {
  await run({ RESEND_API_KEY: 'rk', RESEND_FROM_EMAIL: 'avisos@x.y' }, () => Response.json({}, { status: 429 }), async () => assert.match((await send()).error, /Resend HTTP 429/));
  await run(BOTH, u => { if (u === RESEND) return Response.json({}, { status: 429 }); throw Error('rede'); }, async () => {
    const r = await send(); assert.match(r.error, /^ambiguous:.*Brevo/); assert.equal(r.permanent, true);
  });
});
