/**
 * Evolution API v2:
 *  1. Conexão em Configurações › WhatsApp sempre gera Código de pareamento (8 dígitos) + QR Code juntos.
 *  2. Chatbot do morador na Evolution com botões/listas personalizadas, fallback numerado, validação por
 *     número + e-mail + token e todas as funções do aplicativo do morador (fotos, comprovante PDF, comunicados,
 *     visitantes com QR PNG e preferências da conta). Sem chamadas reais à rede.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST as whatsappApi } from '../../api/whatsapp/[action].ts';
import { POST as webhookApi } from '../../api/webhooks/infinitepay.ts';

const TENANT = '304f1cc1-828d-4672-b64c-dc47998978a4';
const INST = 'pp-304f1cc1-78a4';
const SECRET = 'h'.repeat(64);
const QR_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

const ENV = {
  SUPABASE_URL: 'https://sb.test',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'svc',
  APP_URL: 'https://portariaprime.com.br',
  EVOLUTION_API_URL: 'https://evo.test',
  EVOLUTION_API_KEY: 'evo-key',
};

async function withMock(handler, fn) {
  const saved = { ...process.env };
  const orig = globalThis.fetch;
  const calls = [];
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ u, method: init.method || 'GET', body });
    return handler(u, init.method || 'GET', body);
  };
  try { return { res: await fn(), calls }; }
  finally { globalThis.fetch = orig; process.env = saved; }
}

test('connect na Evolution gera Código de pareamento + QR Code juntos, destrava connecting e liga o webhook', async () => {
  let loggedOut = false;
  const { res, calls } = await withMock((u, method) => {
    if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'admin-1', email: 's@cond.invalid' });
    if (u.endsWith('/rpc/has_settings_and_whatsapp')) return Response.json(true);
    if (u.endsWith('/rpc/get_whatsapp_integration')) return Response.json({ enabled: false, instance: INST, phone: null });
    if (u.endsWith('/rpc/set_whatsapp_instance_phone')) return Response.json(null);
    if (u.includes('/rest/v1/whatsapp_chat_hooks')) return method === 'GET' ? Response.json([]) : new Response(null, { status: 201 });
    if (u === `https://evo.test/instance/fetchInstances?instanceName=${INST}`) return Response.json([{ name: INST }]);
    if (u === `https://evo.test/instance/connectionState/${INST}`) return Response.json({ instance: { state: 'connecting' } });
    if (u === `https://evo.test/instance/logout/${INST}` && method === 'DELETE') { loggedOut = true; return Response.json({ ok: true }); }
    if (u === `https://evo.test/webhook/find/${INST}`) return Response.json({});
    if (u === `https://evo.test/webhook/set/${INST}`) return Response.json({ ok: true });
    if (u === `https://evo.test/instance/connect/${INST}?number=5519999990336`) {
      return Response.json({ base64: QR_PNG, pairingCode: 'AB12CD34' });
    }
    throw new Error(`URL inesperada: ${method} ${u}`);
  }, () => whatsappApi(new Request('https://portariaprime.com.br/api/whatsapp/connect', {
    method: 'POST',
    headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId: TENANT, phone: '(19) 99999-0336' }),
  })));

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(loggedOut, true, 'limpa socket connecting anterior antes de pedir novo código');
  assert.equal(data.qrCodeBase64, QR_PNG);
  assert.equal(data.pairingCode, 'AB12-CD34', 'código formatado junto com o QR Code');
  assert.equal(data.phone, '5519999990336');
  assert.ok(calls.some((c) => c.u.endsWith('/rpc/set_whatsapp_instance_phone') && c.body.p_phone === '5519999990336'));
  assert.ok(calls.some((c) => c.u === `https://evo.test/webhook/set/${INST}`), 'webhook do chatbot garantido na conexão');
});

test('connect recusa telefone inválido com HTTP 400 antes de chamar a Evolution', async () => {
  const { res, calls } = await withMock((u) => {
    if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'admin-1' });
    if (u.endsWith('/rpc/has_settings_and_whatsapp')) return Response.json(true);
    if (u.endsWith('/rpc/get_whatsapp_integration')) return Response.json({ enabled: false, instance: INST, phone: null });
    return Response.json({});
  }, () => whatsappApi(new Request('https://portariaprime.com.br/api/whatsapp/connect', {
    method: 'POST',
    headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
    body: JSON.stringify({ tenantId: TENANT, phone: '123' }),
  })));
  assert.equal(res.status, 400);
  assert.equal(calls.some((c) => c.u.startsWith('https://evo.test')), false);
});

test('chatbot do morador na Evolution: validação tripla, botões/listas personalizadas, fotos, PDF, comunicados, visitantes e conta', async () => {
  let state = {};
  let verified = false;
  let buttonsSupported = true;
  const usedMsgIds = new Set();

  const sendIncoming = async (id, message, jid = '5511988887777@s.whatsapp.net') => {
    return withMock((u, method, body) => {
      if (u.includes('/rest/v1/whatsapp_chat_hooks')) return Response.json([{ tenant_id: TENANT, secret: SECRET }]);
      if (u.includes('/rest/v1/whatsapp_chat_messages')) return Response.json([].concat(body || []).map((r) => ({ id: r.id })));
      if (u.includes('/rest/v1/assistant_messages') && method === 'POST') {
        if (usedMsgIds.has(body.provider_id)) return Response.json({ code: '23505' }, { status: 409 });
        usedMsgIds.add(body.provider_id);
        return new Response(null, { status: 201 });
      }
      if (u.endsWith('/rpc/resident_bot_resolve')) {
        return Response.json({
          status: verified ? 'linked' : 'unknown',
          verified_user_id: verified ? 'U-ANA' : null,
          active: true,
          slug: 'village-azaleia',
          tenant_name: 'Village Azaleia',
          visitors_enabled: true,
          unread_notifications: 1,
          state,
          links: verified ? [{ user_id: 'U-ANA', name: 'Ana', units: [{ id: 'U1', label: '7B 21' }] }] : [],
        });
      }
      if (u.endsWith('/rpc/resident_bot_save')) { state = body.p_state; return Response.json(null); }
      if (u.endsWith('/rpc/resident_bot_logout')) { verified = false; state = {}; return Response.json(null); }
      if (u.endsWith('/rpc/resident_bot_email_start')) {
        if (body.p_who !== '5511988887777') return Response.json({ sent: false, reason: 'phone_mismatch' });
        return Response.json({ sent: true });
      }
      if (u.endsWith('/rpc/resident_bot_email_verify')) {
        if (body.p_code === '654321') { verified = true; return Response.json({ ok: true, status: 'linked' }); }
        return Response.json({ ok: false });
      }
      if (u.endsWith('/rpc/resident_bot_call')) {
        const act = body.p_action;
        if (act === 'package') return Response.json({ id: 'PKG1', ref: 'JP-10', carrier: 'Shopee', tracking_code: 'BR99', status: 'RETIRADA', received_at: '2026-12-10T12:00:00Z', picked_up_by_name: 'Ana', picked_up_at: '2026-12-10T15:00:00Z', receipt: { protocol: 'PP-2026-1' }, timeline: [{ kind: 'received', at: '2026-12-10T12:00:00Z' }] });
        if (act === 'photos') return Response.json([`${TENANT}/packages/PKG1/label-1-abc.jpg`]);
        if (act === 'receipt_pdf') return Response.json({ status: 'ready', protocol: 'PP-2026-1', path: `${TENANT}/receipts/PKG1.pdf` });
        if (act === 'notifications') return Response.json({ unread: 1, items: [{ id: 'N1', title: 'Manutenção da piscina', body: 'Terça das 8h às 12h.', created_at: '2026-12-10T10:00:00Z', read_at: null }] });
        if (act === 'notifications_read') return Response.json({ marked: 1 });
        if (act === 'visitor_create') return Response.json({ id: 'VP1', qr: 'PV1.' + 'a'.repeat(64), valid_until: '2026-12-12T18:00:00Z' });
        if (act === 'profile') return Response.json({ full_name: 'Ana Souza', email: 'ana@cond.invalid', contacts: [{ id: 'C1', mine: true, editable: true, name: 'Ana', notify_whatsapp: true, notify_email: true }] });
        if (act === 'profile_notify') return Response.json({ ok: true });
        return Response.json({});
      }
      if (u.includes('/storage/v1/object/tenant-private/')) return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
      if (u.includes('/storage/v1/object/tenant-receipts/')) return new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
      if (u.startsWith('https://evo.test/message/sendButtons/') || u.startsWith('https://evo.test/message/sendList/')) {
        if (!buttonsSupported) return Response.json({ error: 'unsupported' }, { status: 400 });
        return Response.json({ key: { id: 'EVO-BTN' } });
      }
      if (u.startsWith('https://evo.test/message/sendText/') || u.startsWith('https://evo.test/message/sendMedia/')) {
        return Response.json({ key: { id: 'EVO-MSG' } });
      }
      throw new Error(`Fetch inesperado: ${u}`);
    }, () => webhookApi(new Request('https://portariaprime.com.br/api/webhooks/infinitepay?a=evolution-chat', {
      method: 'POST',
      headers: { 'x-pp-secret': SECRET },
      body: JSON.stringify({ instance: INST, event: 'messages.upsert', data: [{ key: { remoteJid: jid, fromMe: false, id }, message, messageTimestamp: 1765400000 }] }),
    })));
  };

  // 1. Intruso de outro número tenta usar o e-mail da Ana -> bloqueado antes de enviar código.
  await sendIncoming('M00000001', { conversation: 'oi' }, '5511911112222@s.whatsapp.net');
  const mismatch = await sendIncoming('M00000002', { conversation: 'ana@cond.invalid' }, '5511911112222@s.whatsapp.net');
  const mismatchBtn = mismatch.calls.find((c) => c.u.includes('/message/sendButtons/'));
  assert.match(mismatchBtn.body.description, /não pertencem ao mesmo cadastro/);

  // 2. Ana no próprio número + e-mail + token -> abre Menu com LISTA personalizada.
  state = {};
  const step1 = await sendIncoming('M00000003', { conversation: 'menu' });
  assert.ok(step1.calls.some((c) => c.u.includes('/message/sendButtons/')), 'pede e-mail com botão Encerrar');
  await sendIncoming('M00000004', { conversation: 'ana@cond.invalid' });
  const step3 = await sendIncoming('M00000005', { conversation: '654321' });
  const listCall = step3.calls.find((c) => c.u.includes('/message/sendList/'));
  assert.ok(listCall, 'menu principal enviado como Lista interativa na Evolution');
  const rows = listCall.body.sections[0].rows.map((r) => r.rowId);
  assert.ok(rows.includes('rb:w:0') && rows.includes('rb:n:0') && rows.includes('rb:v:0') && rows.includes('rb:a'));

  // 3. Clique Native Flow / Lista em Comunicados (rb:n:0) e leitura do comunicado.
  const notifList = await sendIncoming('M00000006', { listResponseMessage: { singleSelectReply: { selectedRowId: 'rb:n:0' }, title: 'Comunicados' } });
  assert.match(notifList.calls.find((c) => c.u.includes('/message/send')).body.description, /Comunicados e avisos/);
  const notifRead = await sendIncoming('M00000007', { interactiveResponseMessage: { body: { text: 'Manutenção' }, nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: 'rb:nd:N1' }) } } });
  assert.match(notifRead.calls.find((c) => c.u.includes('/message/send')).body.description, /Terça das 8h às 12h/);

  // 4. Foto da etiqueta e Comprovante PDF enviados como mídia pela Evolution.
  state.options = ['rb:p:PKG1'];
  await sendIncoming('M00000008', { buttonsResponseMessage: { selectedButtonId: 'rb:p:PKG1', selectedDisplayText: 'Abrir' } });
  const photoTurn = await sendIncoming('M00000009', { buttonsResponseMessage: { selectedButtonId: 'rb:ph:PKG1', selectedDisplayText: 'Foto' } });
  const photoMedia = photoTurn.calls.find((c) => c.u.includes('/message/sendMedia/'));
  assert.equal(photoMedia.body.mediatype, 'image');
  const pdfTurn = await sendIncoming('M00000010', { buttonsResponseMessage: { selectedButtonId: 'rb:pdf:PKG1', selectedDisplayText: 'PDF' } });
  const pdfMedia = pdfTurn.calls.find((c) => c.u.includes('/message/sendMedia/'));
  assert.equal(pdfMedia.body.mediatype, 'document');
  assert.match(pdfMedia.body.fileName, /PP-2026-1\.pdf$/);

  // 5. Novo convite de visitante envia PNG real do QR Code na conversa.
  state.options = ['rb:vn'];
  await sendIncoming('M00000011', { buttonsResponseMessage: { selectedButtonId: 'rb:vn', selectedDisplayText: 'Novo convite' } });
  await sendIncoming('M00000012', { buttonsResponseMessage: { selectedButtonId: 'rb:vk:prestador', selectedDisplayText: 'Prestador' } });
  const askConfirm = await sendIncoming('M00000013', { conversation: 'Marcos Eletricista' });
  const confirmId = state.options.find((o) => o.startsWith('rb:confirm:'));
  assert.ok(confirmId && askConfirm.calls.length > 0);
  const createdPass = await sendIncoming('M00000014', { buttonsResponseMessage: { selectedButtonId: confirmId, selectedDisplayText: 'Confirmar' } });
  const qrMedia = createdPass.calls.find((c) => c.u.includes('/message/sendMedia/'));
  assert.equal(qrMedia.body.mediatype, 'image');
  assert.equal(Buffer.from(qrMedia.body.media, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'PNG válido do QR do visitante');

  // 6. Fallback automático: se sendButtons/sendList falhar na Evolution, cai em sendText numerado sem perder resposta.
  buttonsSupported = false;
  state.options = ['rb:a'];
  const fallbackTurn = await sendIncoming('M00000015', { buttonsResponseMessage: { selectedButtonId: 'rb:a', selectedDisplayText: 'Minha conta' } });
  const txtFallback = fallbackTurn.calls.find((c) => c.u.includes('/message/sendText/'));
  assert.ok(txtFallback, 'caiu em sendText automaticamente');
  assert.match(txtFallback.body.text, /1\. Desligar WhatsApp/);

  // 7. Encerrar atendimento chama resident_bot_logout.
  const exitTurn = await sendIncoming('M00000016', { buttonsResponseMessage: { selectedButtonId: 'rb:exit', selectedDisplayText: 'Encerrar' } });
  assert.ok(exitTurn.calls.some((c) => c.u.endsWith('/rpc/resident_bot_logout')));
  assert.equal(verified, false);
});
