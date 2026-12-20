/**
 * Consumidores de eventos (outbox → integrações). Credencial própria por consumidor (hash no banco, criada pela
 * plataforma com motivo; o segredo aparece uma vez). Entrega "pelo menos uma vez": o consumidor deve ser idempotente
 * pelo event_id. Falhas voltam com backoff (1, 4, 16, 64 min); após 6 tentativas vão para dead-letter.
 *
 *   POST /api/totem/events-pull  headers X-Consumer-Key, X-Consumer-Secret  { limit? }             -> { events[] }
 *   POST /api/totem/events-ack   headers X-Consumer-Key, X-Consumer-Secret  { eventId, ok, error? } -> { status }
 */
import { HttpError, json, readJson, sha256Hex } from '../_lib/http.js';
import { rpcError, serviceClient } from '../_lib/supabase.js';

async function consumer(request: Request) {
  const key = request.headers.get('x-consumer-key') || '';
  const secret = request.headers.get('x-consumer-secret') || '';
  if (!/^[a-z0-9_.-]{3,60}$/.test(key) || !/^[A-Za-z0-9_-]{20,128}$/.test(secret)) throw new HttpError(401, 'Consumidor não autorizado.');
  return { key, hash: await sha256Hex(secret) };
}

export async function events(action: string, request: Request, limit: (key: string, max: number) => void): Promise<Response> {
  const svc = serviceClient();
  const c = await consumer(request);
  if (action === 'events-pull') {
    limit(`evpull:${c.key}`, 120);
    const b = await readJson(request, 1024).catch(() => ({}));
    const { data, error } = await svc.rpc('event_pull_auth', { p_key: c.key, p_secret_hash: c.hash, p_limit: Math.min(500, Math.max(1, Number(b?.limit) || 50)) });
    if (error) rpcError(error);
    return json({ events: data });
  }
  if (action === 'events-ack') {
    limit(`evack:${c.key}`, 600);
    const b = await readJson(request, 2048);
    if (!/^[0-9a-f-]{36}$/.test(String(b.eventId)) || typeof b.ok !== 'boolean') throw new HttpError(400, 'Confirmação inválida.');
    const { data, error } = await svc.rpc('event_ack_auth', { p_key: c.key, p_secret_hash: c.hash, p_event: b.eventId, p_ok: b.ok,
      p_error: typeof b.error === 'string' ? b.error.slice(0, 500) : null });
    if (error) rpcError(error);
    return json({ status: data });
  }
  throw new HttpError(404, 'Ação desconhecida.');
}
