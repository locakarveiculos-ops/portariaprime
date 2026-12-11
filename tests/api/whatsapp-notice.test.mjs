// Número do condomínio só para avisos (10/12/2026): rodapé em toda mensagem enviada pela Evolution e resposta
// automática para quem escreve (uma por mensagem distinta, nunca para mensagem do próprio número). Sem rede real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendWhatsApp, sendWhatsAppDocument, sendWhatsAppVideo, withNotice, WHATSAPP_NOTICE, WHATSAPP_AUTO_REPLY } from '../../api/_lib/channels.ts';
import { POST as webhook } from '../../api/webhooks/infinitepay.ts';

const ENV = { SUPABASE_URL: 'https://sb.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'svc', APP_URL: 'https://portariaprime.com.br',
  EVOLUTION_API_URL: 'https://evo.test', EVOLUTION_API_KEY: 'k' };
const SECRET = 's'.repeat(64), INST = 'pp-304f1cc1-78a4', TENANT = '304f1cc1-828d-4672-b64c-dc47998978a4';

async function withFetch(handler, fn) {
  const saved = { ...process.env }, original = globalThis.fetch, calls = [];
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, init = {}) => { const u = String(url); const body = init.body ? JSON.parse(init.body) : null; calls.push({ u, body }); return handler(u, body); };
  try { return { out: await fn(), calls }; } finally { process.env = saved; globalThis.fetch = original; }
}
const evoOk = (u) => u.startsWith('https://evo.test') ? Response.json({ key: { id: 'X1' } }) : null;

test('rodapé: texto, vídeo e documento levam o aviso uma única vez', async () => {
  const { calls } = await withFetch((u) => evoOk(u), async () => {
    await sendWhatsApp('pp-a', '5511988887777', 'Chegou uma encomenda');
    await sendWhatsAppVideo('pp-a', '5511988887777', 'https://x/v.mp4', 'Treinamento', 'v.mp4');
    await sendWhatsAppDocument('pp-a', '5511988887777', 'Comprovante', { filename: 'c.pdf', content: new Uint8Array([1]) });
  });
  const texts = [calls[0].body.text, calls[1].body.caption, calls[2].body.caption];
  for (const t of texts) { assert.ok(t.includes(WHATSAPP_NOTICE), t); assert.equal(t.split(WHATSAPP_NOTICE).length, 2, 'só uma vez'); }
  assert.ok(texts[0].startsWith('Chegou uma encomenda'));
  assert.equal(withNotice(withNotice('Oi')), withNotice('Oi'), 'idempotente');
  assert.ok(withNotice('x'.repeat(5000)).length <= 4000, 'respeita o limite do WhatsApp');
});

async function post(data, claim = true, event = 'messages.upsert') {
  return withFetch((u, body) => {
    if (u.includes('/rest/v1/whatsapp_chat_hooks')) return Response.json([{ tenant_id: TENANT, secret: SECRET }]);
    if (u.includes('/rest/v1/whatsapp_chat_messages')) return Response.json(claim ? [].concat(body).map(r => ({ id: r.id })) : []);
    if (u.endsWith('/rpc/resident_bot_resolve')) return Response.json({ status: 'unknown', active: true, slug: 'azaleia', tenant_name: 'Azaleia', state: {}, links: [] });
    if (u.endsWith('/rpc/resident_bot_save')) return Response.json(null);
    return evoOk(u) || Response.json(null);
  }, () => webhook(new Request('https://portariaprime.com.br/api/webhooks/infinitepay?a=evolution-chat', {
    method: 'POST', headers: { 'x-pp-secret': SECRET }, body: JSON.stringify({ instance: INST, event, data }) })));
}
const msg = (fromMe, jid = '5511988887777@s.whatsapp.net') => ({ key: { remoteJid: jid, fromMe, id: `ID${Math.random().toString(36).slice(2, 12)}` },
  message: { conversation: 'Oi, minha encomenda chegou?' }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Ana' });
const sends = (calls) => calls.filter((c) => c.u.includes('/message/send'));

test('quem escreve fora do bot recebe a resposta automática com botão Menu do morador, pelo número do condomínio', async () => {
  const { out, calls } = await post([msg(false), msg(false)]);
  assert.equal(out.status, 200);
  const outSends = sends(calls);
  assert.equal(outSends.length, 2, 'uma resposta por mensagem distinta');
  for (const c of outSends) {
    assert.equal(c.u, `https://evo.test/message/sendButtons/${INST}`);
    assert.equal(c.body.number, '5511988887777@s.whatsapp.net');
    assert.ok(c.body.description.includes(WHATSAPP_AUTO_REPLY));
    assert.equal(c.body.buttons[0].id, 'rb:m');
  }
});

test('sem resposta: reentrega do mesmo ID, mensagem do próprio número ou evento de envio', async () => {
  for (const [label, run] of [['reentrega', () => post([msg(false)], false)], ['fromMe', () => post([msg(true)])], ['envio', () => post([msg(false)], true, 'send.message')]]) {
    const { out, calls } = await run();
    assert.equal(out.status, 200, label);
    assert.equal(sends(calls).length, 0, label);
  }
});

test('segredo errado: 401 e nenhuma resposta', async () => {
  const { out, calls } = await withFetch((u) => u.includes('whatsapp_chat_hooks') ? Response.json([{ tenant_id: TENANT, secret: SECRET }]) : evoOk(u) || Response.json(null),
    () => webhook(new Request('https://portariaprime.com.br/api/webhooks/infinitepay?a=evolution-chat', {
      method: 'POST', headers: { 'x-pp-secret': 'errado' }, body: JSON.stringify({ instance: INST, event: 'messages.upsert', data: [msg(false)] }) })));
  assert.equal(out.status, 401);
  assert.equal(sends(calls).length, 0);
});
