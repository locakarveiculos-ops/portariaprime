/**
 * Conexão do WhatsApp (Evolution API v2) por condomínio:
 *   POST /api/whatsapp/connect  { tenantId, phone? } -> gera Código de pareamento (8 dígitos) + QR Code juntos
 *   POST /api/whatsapp/status   { tenantId }         -> estado atual + telefone salvo + garante webhook do chatbot
 *   POST /api/whatsapp/logout   { tenantId }         -> desconecta o aparelho atual para trocar de número
 *   POST /api/whatsapp/test     { tenantId, phone }  -> mensagem de teste para número autorizado
 * O nome da instância é derivado no servidor (pp-<tenant>); o cliente nunca informa URL ou instância.
 * Exige permissão "settings" e plano com WhatsApp.
 */
import { handler, json, readJson, isUuid, HttpError } from '../_lib/http.js';
import { requireUser, serviceClient, rpcError } from '../_lib/supabase.js';
import { env } from '../_lib/env.js';
import { sendWhatsApp } from '../_lib/channels.js';
import { ensureChatHook, whatsappChat } from '../_lib/whatsapp-chat.js';
import { metaChannel } from '../_lib/meta-channel.js';

function findQr(obj: any, depth = 0): string | null {
  if (!obj || depth > 4 || typeof obj !== 'object') return null;
  for (const k of ['base64', 'qrcode', 'code']) {
    const v = obj[k];
    if (typeof v === 'string' && v.startsWith('data:image/png;base64,')) return v;
    if (v && typeof v === 'object') {
      const n = findQr(v, depth + 1);
      if (n) return n;
    }
  }
  return null;
}

function findPairingCode(obj: any, depth = 0): string | null {
  if (!obj || depth > 4 || typeof obj !== 'object') return null;
  if (typeof obj.pairingCode === 'string' && obj.pairingCode.trim()) {
    const raw = obj.pairingCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : obj.pairingCode.trim();
  }
  for (const k of ['qrcode', 'qrCode', 'data', 'instance']) {
    if (obj[k] && typeof obj[k] === 'object') {
      const found = findPairingCode(obj[k], depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function parseConnectPhone(raw: unknown): string | null {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const digits = String(raw).replace(/\D/g, '');
  const full = /^\d{10,11}$/.test(digits) ? `55${digits}` : digits;
  if (!/^55\d{10,11}$/.test(full)) {
    throw new HttpError(400, 'Informe o WhatsApp do condomínio com DDD (ex.: 11 99999-0000).');
  }
  return full;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const maxDuration = 60;

export const POST = handler(async (request) => {
  const action = new URL(request.url).pathname.split('/').pop();
  const body = await readJson(request, 16 * 1024);
  const { tenantId, phone } = body;
  if (!isUuid(tenantId)) throw new HttpError(400, 'Condomínio inválido.');
  const { client } = await requireUser(request);

  if (action?.startsWith('ia-')) {
    throw new HttpError(410, 'O WhatsApp do condomínio agora é conectado só em Configurações › WhatsApp.');
  }
  if (action?.startsWith('chat-')) return whatsappChat(client, tenantId, action.slice(5), body);
  // Canal oficial (Meta): situação para o síndico; conexão e desligamento só pela plataforma.
  if (action?.startsWith('meta-')) return json(await metaChannel(client, tenantId, action.slice(5), body));

  if (action === 'test') {
    const digits = typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
    if (!/^\d{10,13}$/.test(digits)) throw new HttpError(400, 'Informe DDD e número (ex.: 11 99999-0000).');
    const { data: instance, error: ge } = await client.rpc('whatsapp_test_gate', { p_tenant: tenantId, p_last4: digits.slice(-4) });
    if (ge) rpcError(ge);
    const r = await sendWhatsApp(instance, digits, 'Portaria Prime: teste de envio do WhatsApp do condomínio. Se você recebeu, os avisos e o autoatendimento do morador estão ativos.');
    if (r.status !== 'accepted') throw new HttpError(502, `Não enviado: ${r.error || 'canal indisponível'}.`);
    return json({ accepted: true, providerRef: r.ref ? `${r.ref.slice(0, 6)}…` : null });
  }

  const { data: canSettings, error } = await client.rpc('has_settings_and_whatsapp', { p_tenant: tenantId });
  if (error) rpcError(error);
  if (!canSettings) throw new HttpError(403, 'Requer permissão de configurações e plano com WhatsApp.');

  const svc = serviceClient();
  const saved = await client.rpc('get_whatsapp_integration', { p_tenant: tenantId }).then((r) => r.data, () => null);
  const savedPhone: string | null = typeof saved?.phone === 'string' && saved.phone ? saved.phone : null;

  const base = env('EVOLUTION_API_URL').replace(/\/$/, '');
  const headers = { 'Content-Type': 'application/json', apikey: env('EVOLUTION_API_KEY') };
  const instance = `pp-${tenantId.slice(0, 8)}-${tenantId.slice(-4)}`;
  const t = () => AbortSignal.timeout(15000);
  const saveIntegration = async (enabled: boolean, num: string | null) => {
    if (num) {
      const { error: pe } = await svc.rpc('set_whatsapp_instance_phone', { p_tenant: tenantId, p_instance: instance, p_enabled: enabled, p_phone: num });
      if (!pe) return;
    }
    await svc.rpc('set_whatsapp_instance', { p_tenant: tenantId, p_instance: instance, p_enabled: enabled });
  };

  if (action === 'status') {
    const r = await fetch(`${base}/instance/connectionState/${instance}`, { headers, signal: t() });
    if (r.status === 404) return json({ connected: false, state: 'disconnected', exists: false, phone: savedPhone });
    const d: any = await r.json().catch(() => ({}));
    const state = String(d?.instance?.state || d?.state || 'close');
    const connected = state === 'open';
    await saveIntegration(connected, savedPhone);
    if (connected) {
      await ensureChatHook(tenantId).catch((e) => console.error('[whatsapp] webhook', (e as Error).message));
    }
    return json({ connected, state, exists: true, phone: savedPhone });
  }

  if (action === 'logout') {
    await fetch(`${base}/instance/logout/${instance}`, { method: 'DELETE', headers, signal: t() }).catch(() => {});
    await saveIntegration(false, savedPhone);
    return json({ connected: false, state: 'close', exists: true, phone: savedPhone });
  }

  if (action === 'connect') {
    const num = parseConnectPhone(phone) ?? savedPhone;
    const list = await fetch(`${base}/instance/fetchInstances?instanceName=${instance}`, { headers, signal: t() });
    const items = list.ok ? await list.json().catch(() => []) : [];
    const found = Array.isArray(items) && items.find((i: any) => (i?.name || i?.instance?.instanceName || i?.instanceName) === instance);
    const exists = Boolean(found) || (list.ok && JSON.stringify(items).includes(instance));

    let qr: string | null = null;
    let pairingCode: string | null = null;

    if (!exists) {
      const c = await fetch(`${base}/instance/create`, {
        method: 'POST', headers, signal: t(),
        body: JSON.stringify({ instanceName: instance, qrcode: true, integration: 'WHATSAPP-BAILEYS', ...(num ? { number: num } : {}) }),
      });
      const cd = await c.json().catch(() => ({}));
      qr = findQr(cd);
      pairingCode = findPairingCode(cd);
      await saveIntegration(false, num);
      await ensureChatHook(tenantId).catch((e) => console.error('[whatsapp] webhook', (e as Error).message));
      if (qr && (!num || pairingCode)) return json({ qrCodeBase64: qr, pairingCode, phone: num });
    } else {
      const stRes = await fetch(`${base}/instance/connectionState/${instance}`, { headers, signal: t() });
      const stData: any = await stRes.json().catch(() => ({}));
      const curState = String(stData?.instance?.state || stData?.state || 'close');
      if (curState === 'open') {
        await saveIntegration(true, num);
        await ensureChatHook(tenantId).catch((e) => console.error('[whatsapp] webhook', (e as Error).message));
        return json({ alreadyConnected: true, connected: true, phone: num });
      }
      // Se estava presa em "connecting", a Evolution devolve o QR antigo e ignora ?number=... sem gerar novo pairingCode.
      if (num && curState === 'connecting') {
        await fetch(`${base}/instance/logout/${instance}`, { method: 'DELETE', headers, signal: t() }).catch(() => {});
        await sleep(600);
      }
      await saveIntegration(false, num);
      await ensureChatHook(tenantId).catch((e) => console.error('[whatsapp] webhook', (e as Error).message));
    }

    const query = num ? `?number=${encodeURIComponent(num)}` : '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(`${base}/instance/connect/${instance}${query}`, { headers, signal: t() });
      const d: any = await r.json().catch(() => ({}));
      if ((d?.instance?.state || d?.state) === 'open') {
        await saveIntegration(true, num);
        return json({ alreadyConnected: true, connected: true, phone: num });
      }
      qr = findQr(d) || qr;
      pairingCode = findPairingCode(d) || pairingCode;
      if (qr && (!num || pairingCode)) break;
      if (attempt < 2) await sleep(1200);
    }

    if (!qr && !pairingCode) {
      throw new HttpError(502, 'A Evolution API não devolveu o código nem o QR Code. Tente novamente.');
    }
    return json({ qrCodeBase64: qr, pairingCode, phone: num });
  }

  throw new HttpError(404, 'Ação desconhecida.');
});
