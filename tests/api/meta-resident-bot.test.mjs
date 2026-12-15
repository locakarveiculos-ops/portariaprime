import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { parseMetaIncoming, metaCardPayload, metaWho } from '../../api/_lib/meta-resident-bot.ts';
import { POST } from '../../api/webhooks/infinitepay.ts';

const PHONE_ID = '123456789', T = '11111111-2222-4333-8444-555555555555';

test('Meta bot: mensagem recebida vira evento do motor', () => {
  assert.deepEqual(parseMetaIncoming({ type: 'interactive', interactive: { button_reply: { id: 'rb:m', title: 'Menu' } } }), { kind: 'action', id: 'rb:m' });
  assert.deepEqual(parseMetaIncoming({ type: 'interactive', interactive: { list_reply: { id: 'rb:pk:1' } } }), { kind: 'action', id: 'rb:pk:1' });
  assert.deepEqual(parseMetaIncoming({ type: 'text', text: { body: ' oi ' } }), { kind: 'text', text: 'oi' });
  assert.deepEqual(parseMetaIncoming({ type: 'text', text: { body: '2' } }, ['rb:a', 'rb:b']), { kind: 'action', id: 'rb:b' });
  assert.deepEqual(parseMetaIncoming({ type: 'button', button: { payload: 'qualquer' } }), { kind: 'ignored' });
  assert.deepEqual(parseMetaIncoming({ type: 'reaction' }), { kind: 'ignored' });
  assert.equal(metaWho('551988887777'), '5519988887777');
  assert.equal(metaWho('5519988887777'), '5519988887777');
  assert.equal(metaWho('14155550000'), null);
});

test('Meta bot: card vira botões (até 3), lista (até 10) ou texto', () => {
  const b = metaCardPayload('5511999990001', { text: 'Olá', buttons: [{ id: 'a', title: 'Um título bem maior que vinte' }, { id: 'a', title: 'dup' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }] }, 'Cond *X*');
  assert.equal(b.type, 'interactive'); assert.equal(b.interactive.type, 'button');
  assert.deepEqual(b.interactive.action.buttons.map((x) => x.reply.id), ['a', 'b', 'c']);
  assert.equal(b.interactive.action.buttons[0].reply.title.length, 20);
  assert.equal(b.interactive.header.text, '🏢 Cond X');
  const rows = Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, title: `Linha ${i}` }));
  const l = metaCardPayload('5511999990001', { text: 'Escolha', sections: [{ title: 'A', rows: rows.slice(0, 8) }, { title: 'B', rows: rows.slice(8) }] }, 'X');
  assert.equal(l.interactive.type, 'list');
  assert.equal(l.interactive.action.sections.flatMap((s) => s.rows).length, 10);
  const t = metaCardPayload('5511999990001', { text: 'x'.repeat(1500), buttons: [{ id: 'a', title: 'A' }] }, 'X');
  assert.equal(t.type, 'text'); assert.equal(t.text.preview_url, false);
});

async function withEnv(fn) {
  const saved = { ...process.env }, fetch0 = globalThis.fetch;
  Object.assign(process.env, { META_WHATSAPP_VERIFY_TOKEN: 'v', META_WHATSAPP_APP_SECRET: 'secret-test', META_WHATSAPP_GRAPH_VERSION: 'v23.0',
    META_WHATSAPP_ACCESS_TOKEN: 'token-test', SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'test', APP_URL: 'https://app.test' });
  try { await fn(); } finally { process.env = saved; globalThis.fetch = fetch0; }
}

function harness({ tenant = T, state = {}, seen = new Set() } = {}) {
  const log = { rpc: [], graph: [] };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), b = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    if (u.includes('/rest/v1/rpc/')) {
      const fn = u.split('/').pop().split('?')[0]; log.rpc.push([fn, b]);
      if (fn === 'meta_channel_tenant') return Response.json(tenant);
      if (fn === 'resident_bot_resolve') return Response.json({ active: true, slug: 'cond', tenant_name: 'Condomínio Teste', state });
      return Response.json(null);
    }
    if (u.includes('/rest/v1/assistant_messages')) {
      const row = Array.isArray(b) ? b[0] : b;
      if (seen.has(row.provider_id)) return Response.json({ code: '23505', message: 'duplicate key' }, { status: 409 });
      seen.add(row.provider_id); return new Response(null, { status: 201 });
    }
    if (u.startsWith('https://graph.facebook.com/v23.0/')) {
      assert.equal(init.headers.Authorization, 'Bearer token-test');
      log.graph.push([u.slice(33), b]); return Response.json({ messages: [{ id: 'wamid.OUT0000001' }] });
    }
    throw new Error(`Chamada inesperada: ${u}`);
  };
  return log;
}

const post = (messages) => {
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: PHONE_ID }, messages } }] }] });
  return POST(new Request('https://app.test/api/webhooks/meta-whatsapp', { method: 'POST', body: raw,
    headers: { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 'secret-test').update(raw).digest('hex') } }));
};
const now = () => String(Math.floor(Date.now() / 1000));
const msg = (id, body, extra = {}) => ({ id, from: '5511999990001', timestamp: now(), type: 'text', text: { body }, ...extra });

test('Meta bot: "oi" do morador abre atendimento e pede e-mail; reentrega não responde de novo', () => withEnv(async () => {
  const seen = new Set(), log = harness({ seen });
  assert.equal((await post([msg('wamid.A', 'oi')])).status, 200);
  assert.equal(log.graph.length, 1);
  const [path, sent] = log.graph[0];
  assert.equal(path, `${PHONE_ID}/messages`); assert.equal(sent.to, '5511999990001'); assert.equal(sent.type, 'interactive');
  assert.match(sent.interactive.body.text, /e-mail cadastrado/);
  assert.equal(sent.interactive.header.text, '🏢 Condomínio Teste');
  assert.doesNotMatch(sent.interactive.body.text, /\n1\. /, 'canal oficial sem opções numeradas no texto');
  assert.equal(log.rpc.find(([fn]) => fn === 'resident_bot_resolve')[1].p_tenant, T);
  assert.equal(log.rpc.filter(([fn]) => fn === 'resident_bot_save').length, 1);
  const log2 = harness({ seen });
  await post([msg('wamid.A', 'oi')]);
  assert.equal(log2.graph.length, 0, 'mesma mensagem reentregue');
}));

test('Meta bot: mensagem fora de atendimento recebe aviso de "sem atendimento humano" com menu', () => withEnv(async () => {
  const log = harness();
  await post([msg('wamid.B', 'bom dia, chegou meu pacote?x')]);
  assert.equal(log.graph.length, 1);
  assert.match(log.graph[0][1].interactive.body.text, /não tem atendimento humano/);
  assert.deepEqual(log.graph[0][1].interactive.action.buttons.map((b) => b.reply.id), ['rb:m']);
}));

test('Meta bot: SAIR, mensagem antiga, número de outro canal e tipo sem suporte não geram resposta', () => withEnv(async () => {
  let log = harness();
  await post([msg('wamid.C', 'sair')]);
  assert.equal(log.graph.length, 0); assert.ok(log.rpc.some(([fn]) => fn === 'meta_package_opt_out'));
  log = harness();
  await post([msg('wamid.D', 'oi', { timestamp: String(Math.floor(Date.now() / 1000) - 3600) })]);
  assert.equal(log.graph.length, 0); assert.equal(log.rpc.length, 0);
  log = harness({ tenant: null });
  await post([msg('wamid.E', 'oi')]);
  assert.equal(log.graph.length, 0); assert.equal(log.rpc.some(([fn]) => fn === 'resident_bot_resolve'), false);
  log = harness();
  await post([{ id: 'wamid.F', from: '5511999990001', timestamp: now(), type: 'reaction', reaction: {} }]);
  assert.equal(log.graph.length, 0);
}));

test('Meta bot: mensagem recebida e resposta do atendimento vão para Conversas (sem travar o atendimento)', () => withEnv(async () => {
  const log = harness();
  await post([msg('wamid.CHAT00000001', 'oi')]);
  const logs = log.rpc.filter(([fn]) => fn === 'meta_chat_log').map(([, b]) => b);
  assert.equal(logs.length, 2);
  assert.deepEqual({ ...logs[0], p_at: undefined }, { p_phone_id: PHONE_ID, p_id: 'wamid.CHAT00000001', p_phone: '5511999990001', p_from_me: false, p_at: undefined, p_text: 'oi', p_kind: 'text', p_name: null });
  assert.equal(logs[1].p_id, 'wamid.OUT0000001'); assert.equal(logs[1].p_from_me, true); assert.equal(logs[1].p_kind, 'bot');
  assert.match(logs[1].p_text, /e-mail cadastrado[\s\S]*\[✖️ Encerrar\]$/);
  // Mensagem antiga: registrada (o síndico vê), mas sem resposta automática.
  const old = harness();
  await post([msg('wamid.CHAT00000002', 'oi', { timestamp: String(Math.floor(Date.now() / 1000) - 3600) })]);
  assert.equal(old.graph.length, 0); assert.equal(old.rpc.filter(([fn]) => fn === 'meta_chat_log').length, 1);
}));

test('Conversas: responder pelo número oficial só dentro de 24h, só texto, com aviso de sem atendimento', () => withEnv(async () => {
  const { metaChatOp } = await import('../../api/_lib/meta-chat.ts');
  const run = async (lastIn, body = { jid: 'meta:5511999990001', text: 'Sua encomenda está na portaria' }) => {
    const calls = { rpc: [], graph: [] };
    const client = { rpc: async (fn, args) => { calls.rpc.push(fn); return { data: fn === 'meta_chat_messages_page' ? { total: 1, last_in: lastIn, messages: [] } : true }; } };
    globalThis.fetch = async (u, init = {}) => {
      const s = String(u), b = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      if (s.includes('/rest/v1/rpc/')) { const fn = s.split('/').pop(); calls.rpc.push(fn); return Response.json(fn === 'meta_channel_phone' ? PHONE_ID : null); }
      calls.graph.push(b); return Response.json({ messages: [{ id: 'wamid.PAINEL000001' }] });
    };
    const res = await metaChatOp(client, T, 'send', body).then((r) => r.json(), (e) => ({ error: e.message, status: e.status }));
    return { res, calls };
  };
  const late = await run(new Date(Date.now() - 25 * 3600_000).toISOString());
  assert.equal(late.res.status, 409); assert.equal(late.calls.graph.length, 0); assert.equal(late.calls.rpc.includes('whatsapp_chat_gate'), false, 'fora da janela não gasta franquia');
  assert.equal((await run(null, { jid: 'meta:5511999990001', file: 'x', text: 'a' })).res.status, 400);
  assert.equal((await run(null, { jid: 'meta:abc', text: 'a' })).res.status, 400);
  const ok = await run(new Date(Date.now() - 3600_000).toISOString());
  assert.equal(ok.res.sent, true); assert.ok(ok.calls.rpc.includes('whatsapp_chat_gate'));
  assert.equal(ok.calls.graph[0].to, '5511999990001'); assert.equal(ok.calls.graph[0].type, 'text');
  assert.match(ok.calls.graph[0].text.body, /^Sua encomenda está na portaria[\s\S]*atendimento humano/);
  assert.ok(ok.calls.rpc.includes('meta_chat_log'));
}));
