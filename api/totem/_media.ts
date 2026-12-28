import { SignJWT, exportJWK, importPKCS8 } from 'jose';
import { createPublicKey, createHmac, randomUUID } from 'node:crypto';
import { HttpError, isUuid, json, readJson } from '../_lib/http.js';
import { requireUser, rpcError, serviceClient } from '../_lib/supabase.js';
import { sendPush } from '../_lib/channels.js';

const issuer = 'portaria-prime';
const audience = 'prime-video';
const kid = 'prime-media-v1';
function pem() {
  const value = process.env.PRIME_MEDIA_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!value) throw new HttpError(503, 'Servidor de vídeo pendente de configuração.');
  return value;
}
export async function publicKeys() {
  const pub = createPublicKey(pem());
  if (pub.asymmetricKeyType !== 'rsa' || (pub.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw new HttpError(503, 'Chave de mídia inválida.');
  return json({ keys: [{ ...(await exportJWK(pub)), kid, alg: 'RS256', use: 'sig' }] });
}
// A permissão de leitura é restrita à câmera e ao condomínio validados, sem RTSP ou credencial do equipamento.
export async function mediaTicket(tenant: string, device: string, subject: string, detail = false) {
  const origin = process.env.PRIME_MEDIA_ORIGIN || '';
  if (!isUuid(tenant) || !isUuid(device) || !/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(origin))
    throw new HttpError(503, 'Servidor de vídeo pendente de configuração.');
  // O fluxo de detalhe é outro caminho: ticket de um não abre o outro.
  const path = 'prime/' + tenant.toLowerCase() + '/' + device.toLowerCase() + (detail ? '/hd' : '');
  const key = await importPKCS8(pem(), 'RS256');
  const token = await new SignJWT({ mediamtx_permissions: [{ action: 'read', path }] })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setJti(randomUUID())
    .setExpirationTime('60s')
    .sign(key);
  return json({ url: origin + '/' + path + '/index.m3u8', token });
}

/** Ticket curto para arquivo ou movimento: público próprio (aud), um canal, um trecho ou um passo. Nunca serve para vídeo ao vivo. */
async function sideTicket(aud: 'prime-archive' | 'prime-ptz', tenant: string, device: string, subject: string, claim: Record<string, unknown>, seconds: number) {
  const origin = process.env.PRIME_MEDIA_ORIGIN || '';
  if (!/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(origin)) throw new HttpError(503, 'Servidor de vídeo pendente de configuração.');
  const path = tenant.toLowerCase() + '/' + device.toLowerCase();
  const token = await new SignJWT({ pp: { path, ...claim } }).setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid }).setIssuer(issuer).setAudience(aud)
    .setSubject(subject).setIssuedAt().setJti(randomUUID()).setExpirationTime(seconds + 's').sign(await importPKCS8(pem(), 'RS256'));
  return json({ url: origin + (aud === 'prime-archive' ? '/archive/' : '/ptz/') + path, token });
}
const instant = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

export async function primeMedia(action: string, req: Request) {
  const { client, user } = await requireUser(req);
  const body = await readJson(req, 1024);
  const { tenant, device } = body;
  if (!isUuid(tenant)) throw new HttpError(400, 'Condomínio inválido.');
  if (action === 'archive-ticket') {
    if (body.clip != null ? !isUuid(body.clip) : !isUuid(device) || !instant(body.from) || !instant(body.until)) throw new HttpError(400, 'Trecho inválido.');
    // Quem decide canal, trecho e permissão é o banco; a URL do navegador não amplia o que foi autorizado.
    const { data, error } = await client.rpc('archive_open', { p_tenant: tenant, p_device: device ?? null, p_from: body.from ?? null, p_until: body.until ?? null, p_clip: body.clip ?? null });
    if (error) rpcError(error);
    return sideTicket('prime-archive', tenant, data.device, user.id, { from: new Date(data.from).toISOString(), until: new Date(data.until).toISOString(), mode: data.mode, code: data.code ?? null }, 60);
  }
  if (action === 'ptz-ticket') {
    if (!isUuid(device) || !isUuid(body.lease) || typeof body.move !== 'string') throw new HttpError(400, 'Movimento inválido.');
    const { data, error } = await client.rpc('ptz_control', { p_tenant: tenant, p_device: device, p_action: 'move', p_lease: body.lease, p_move: body.move });
    if (error) rpcError(error);
    return sideTicket('prime-ptz', tenant, device, user.id, { lease: data.lease, seq: data.seq, move: data.move }, 5);
  }
  if (action === 'intercom-ring') {
    if (!isUuid(body.call)) throw new HttpError(400, 'Chamada inválida.');
    const { data, error } = await serviceClient().rpc('call_ring_targets', { p_tenant: tenant, p_call: body.call, p_caller: user.id });
    if (error) rpcError(error);
    const url = (process.env.APP_URL || '').replace(/\/$/, '') + '/c/' + encodeURIComponent(data.slug || '') + '/interfonia';
    const sent = await Promise.all((data.targets || []).map((s: any) => sendPush(s, { tag: 'interfone', title: 'Portaria Prime', body: 'Chamada em andamento. Toque para atender.', url }).catch(() => ({ status: 'failed' }))));
    // "Aceito pelo provedor" não é toque confirmado: a tela mantém a alternativa sempre visível.
    return json({ accepted: sent.filter((r: any) => r.status === 'accepted').length, alternative: data.alternative ?? null });
  }
  if (action === 'media-ticket') {
    if (!isUuid(device)) throw new HttpError(400, 'Câmera inválida.');
    const { data, error } = await client.rpc('prime_cameras', { p_tenant: tenant, p_device: device });
    if (error) rpcError(error);
    if (!data?.ready || data?.id !== device) throw new HttpError(403, 'Vídeo não autorizado.');
    return mediaTicket(tenant, device, user.id, body.detail === true);
  }
  const { error } = await client.rpc('prime_call', { p_tenant: tenant, p_action: 'list' });
  if (error) rpcError(error);
  const urls = process.env.PRIME_TURN_URL,
    secret = process.env.PRIME_TURN_SECRET;
  if (!urls && !secret) return json({ iceServers: [] });
  if (!urls || !secret || !/^turns:[a-z0-9.-]+:\d{1,5}(\?transport=tcp)?$/i.test(urls))
    throw new HttpError(503, 'Verifique o servidor de voz.');
  const username = Math.floor(Date.now() / 1000) + 420 + ':' + randomUUID();
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return json({ iceServers: [{ urls, username, credential }] });
}
