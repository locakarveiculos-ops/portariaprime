import { SignJWT, exportJWK, importPKCS8 } from 'jose';
import { createPublicKey, createHmac, randomUUID } from 'node:crypto';
import { HttpError, isUuid, json, readJson } from '../_lib/http.js';
import { requireUser, rpcError } from '../_lib/supabase.js';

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
export async function mediaTicket(tenant: string, device: string, subject: string) {
  const origin = process.env.PRIME_MEDIA_ORIGIN || '';
  if (!isUuid(tenant) || !isUuid(device) || !/^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(origin))
    throw new HttpError(503, 'Servidor de vídeo pendente de configuração.');
  const path = 'prime/' + tenant.toLowerCase() + '/' + device.toLowerCase();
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

export async function primeMedia(action: string, req: Request) {
  const { client, user } = await requireUser(req);
  const { tenant, device } = await readJson(req, 1024);
  if (!isUuid(tenant)) throw new HttpError(400, 'Condomínio inválido.');
  if (action === 'media-ticket') {
    if (!isUuid(device)) throw new HttpError(400, 'Câmera inválida.');
    const { data, error } = await client.rpc('prime_cameras', { p_tenant: tenant, p_device: device });
    if (error) rpcError(error);
    if (!data?.ready || data?.id !== device) throw new HttpError(403, 'Vídeo não autorizado.');
    return mediaTicket(tenant, device, user.id);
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
