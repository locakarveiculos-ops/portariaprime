/**
 * Rotas da foto na retirada (servidas por /api/receipts/<ação>; o plano Hobby limita o número de funções):
 *   photo-policy   { tenantId }                                   → oferta vigente para a portaria (ou enabled:false)
 *   photo-record   { tenantId, actId, packageIds[], choice, termId } → grava a escolha; com foto devolve autorização de uso único
 *   photo-upload   corpo binário image/jpeg (≤ 1 MB) + X-Tenant-Id + X-Upload-Token → grava no R2 privado
 *   photo-status   { tenantId, packageId }                          → estado (sem bytes)
 *   photo-view     { tenantId, packageId, category, reason, caseRef } → bytes da foto, só síndico autorizado, no-store
 *   photo-readiness / photo-activate / photo-deactivate             → painel do síndico (armazenamento pronto antes de ativar)
 * Identidade e vínculo vêm sempre da sessão; o banco decide (RLS/RPC). Sem R2 configurado ou com a trava de emergência,
 * a portaria segue sem foto.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError, isUuid, json, readJson } from './http.js';
import { requireUser, rpcError, serviceClient } from './supabase.js';
import { emergencyStop, PHOTO_MAX_BYTES, r2Config, r2Store, sanitizeJpeg, sha256, type ObjectStore } from './pickup-photo.js';

export interface PhotoDeps {
  store: () => ObjectStore | null;
  requireUser: typeof requireUser;
  service: () => SupabaseClient;
}
export const defaultDeps: PhotoDeps = {
  store: () => { const c = r2Config(); return c && !emergencyStop() ? r2Store(c) : null; },
  requireUser,
  service: serviceClient,
};

export const PHOTO_ACTIONS = new Set(['photo-policy', 'photo-record', 'photo-upload', 'photo-status', 'photo-view',
  'photo-readiness', 'photo-activate', 'photo-deactivate']);

const fail = (error: { code?: string; message?: string } | null): never => {
  if (error?.code === '40001') throw new HttpError(409, error.message || 'A configuração foi alterada por outra pessoa.');
  return rpcError(error);
};

async function readBinary(request: Request, max: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Foto ausente.');
  const parts: Uint8Array[] = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > max) { await reader.cancel(); throw new HttpError(413, 'Foto grande demais.'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}

export async function photoAction(action: string, request: Request, deps: PhotoDeps = defaultDeps): Promise<Response> {
  if (action === 'photo-upload') return upload(request, deps);
  const body = await readJson(request, 8192);
  if (!isUuid(body.tenantId)) throw new HttpError(400, 'Condomínio inválido.');
  const { client, user } = await deps.requireUser(request);
  const store = deps.store();

  if (action === 'photo-policy') {
    const { data, error } = await client.rpc('pickup_photo_policy', { p_tenant: body.tenantId });
    if (error) fail(error);
    // Sem armazenamento pronto (ou trava de emergência no servidor): nunca oferecer foto.
    return json(data?.enabled && store ? data : { enabled: false });
  }

  if (action === 'photo-record') {
    const ids = Array.isArray(body.packageIds) ? body.packageIds : [];
    if (!isUuid(body.actId) || !ids.length || ids.length > 20 || !ids.every(isUuid)) throw new HttpError(400, 'Retirada inválida.');
    const choice = body.choice === 'com_foto' && store ? 'com_foto' : 'sem_foto';
    const { data, error } = await client.rpc('pickup_photo_record', { p_tenant: body.tenantId, p_act: body.actId, p_packages: ids,
      p_choice: choice, p_term: isUuid(body.termId) ? body.termId : null });
    if (error) fail(error);
    return json({ choice: data.choice, uploadToken: data.upload_token ?? null });
  }

  if (action === 'photo-status') {
    if (!isUuid(body.packageId)) throw new HttpError(400, 'Encomenda inválida.');
    const { data, error } = await client.rpc('pickup_photo_lookup', { p_tenant: body.tenantId, p_package: body.packageId });
    if (error) fail(error);
    return json({ ...data, can_view: !!data?.can_view && !!store });
  }

  if (action === 'photo-view') {
    if (!isUuid(body.packageId)) throw new HttpError(400, 'Encomenda inválida.');
    const deny = (detail: string) => deps.service().rpc('pickup_photo_log_denied', { p_tenant: body.tenantId, p_user: user.id,
      p_package: body.packageId, p_category: typeof body.category === 'string' ? body.category : null, p_detail: detail }).then(() => {}, () => {});
    if (!store) { await deny('armazenamento indisponível'); throw new HttpError(503, 'Consulta indisponível no momento.'); }
    const { data, error } = await client.rpc('pickup_photo_reveal', { p_tenant: body.tenantId, p_package: body.packageId,
      p_category: body.category, p_reason: body.reason, p_case: typeof body.caseRef === 'string' ? body.caseRef : null });
    if (error) { await deny(String(error.message || 'negado').slice(0, 200)); fail(error); }
    let bytes: Uint8Array | null = null;
    try { bytes = await store.get(data.object_key); } catch { throw new HttpError(503, 'Foto indisponível no momento.'); }
    // Integridade: só exibe bytes cujo hash confere com o registrado na gravação.
    if (!bytes || sha256(bytes) !== data.sha256) {
      await deny('integridade');
      throw new HttpError(409, 'Foto com inconsistência de integridade: não exibida. Registre a ocorrência.');
    }
    return new Response(bytes as any, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Content-Disposition': 'inline', 'Referrer-Policy': 'no-referrer' } });
  }

  if (action === 'photo-readiness') {
    const { data, error } = await client.rpc('pickup_photo_admin', { p_tenant: body.tenantId });
    if (error) fail(error);
    return json({ storage: !!store, emergency: emergencyStop() || !!data?.emergency_stop });
  }

  if (action === 'photo-activate') {
    if (!store) throw new HttpError(503, 'Armazenamento privado das fotos (R2) ainda não está configurado. A função não foi ativada.');
    const { data, error } = await client.rpc('pickup_photo_activate', { p_tenant: body.tenantId, p_expected_version: Number(body.expectedVersion),
      p_retention: Number(body.retentionDays), p_legal_basis: body.legalBasis ?? null, p_controller_contact: body.controllerContact ?? null,
      p_request_channel: body.requestChannel ?? null, p_assessment: body.assessment ?? null, p_idem: isUuid(body.idem) ? body.idem : null });
    if (error) fail(error);
    return json(data);
  }

  if (action === 'photo-deactivate') {
    // Desligar nunca depende do armazenamento.
    const { data, error } = await client.rpc('pickup_photo_deactivate', { p_tenant: body.tenantId, p_expected_version: Number(body.expectedVersion),
      p_idem: isUuid(body.idem) ? body.idem : null });
    if (error) fail(error);
    return json(data);
  }
  throw new HttpError(404, 'Ação desconhecida.');
}

async function upload(request: Request, deps: PhotoDeps): Promise<Response> {
  const tenant = request.headers.get('x-tenant-id');
  const token = request.headers.get('x-upload-token') || '';
  if (!isUuid(tenant) || !/^[0-9a-f]{64}$/.test(token)) throw new HttpError(400, 'Envio inválido.');
  if ((request.headers.get('content-type') || '').split(';')[0].trim() !== 'image/jpeg') throw new HttpError(415, 'Envie a foto em JPEG.');
  const { user } = await deps.requireUser(request);
  const raw = await readBinary(request, PHOTO_MAX_BYTES);
  const store = deps.store();
  const svc = deps.service();
  const { data: begin, error } = await svc.rpc('pickup_photo_upload_begin', { p_token: token });
  if (error) fail(error);
  // Autorização de uso único, deste condomínio e deste porteiro; replay ou troca de sessão é recusado.
  if (!begin?.ok || begin.tenant_id !== tenant || begin.operator_id !== user.id) throw new HttpError(409, 'Autorização de envio inválida ou vencida. Retirada mantida sem foto.');
  const finish = (ok: boolean, extra: { bytes?: number; sha?: string; error?: string } = {}) => svc.rpc('pickup_photo_upload_finish',
    { p_id: begin.id, p_ok: ok, p_bytes: extra.bytes ?? null, p_sha: extra.sha ?? null, p_error: extra.error ?? null });
  if (!store) { await finish(false, { error: 'armazenamento indisponível' }); throw new HttpError(503, 'Retirada confirmada. Foto indisponível.'); }
  let clean: Uint8Array;
  try { clean = sanitizeJpeg(raw).bytes; } catch (e: any) {
    await finish(false, { error: `arquivo recusado: ${e?.message || 'inválido'}` });
    throw new HttpError(422, 'Foto inválida. Retirada mantida sem foto.');
  }
  const hash = sha256(clean);
  try {
    await store.put(begin.object_key, clean, hash);
    const h = await store.head(begin.object_key);
    if (!h || h.size !== clean.byteLength) throw new Error('confirmação do armazenamento');
  } catch (e: any) {
    await finish(false, { error: String(e?.message || 'falha no armazenamento').slice(0, 200) });
    // A limpeza remove o que tiver ficado no bucket (status falha + chave registrada).
    throw new HttpError(503, 'Retirada confirmada. Foto indisponível.');
  }
  const { data: done, error: fe } = await finish(true, { bytes: clean.byteLength, sha: hash });
  if (fe || !done?.ok) {
    // Envio tardio (coleta desligada no meio) ou falha no banco: o objeto não fica disponível.
    if (done?.reason === 'late') await store.delete(begin.object_key).catch(() => {});
    throw new HttpError(409, 'Retirada confirmada. Foto indisponível.');
  }
  return json({ status: 'disponivel' });
}

/** Limpeza agendada (tick): remove do R2 os objetos vencidos, com falha ou abandonados, e confirma no banco. */
export async function cleanupPickupPhotos(svc: SupabaseClient, store: ObjectStore | null, limit = 50) {
  const { data, error } = await svc.rpc('pickup_photo_cleanup_claim', { p_limit: limit });
  if (error) throw new Error(error.message);
  const out = { expired: data.expired, stale: data.stale, deleted: 0, failed: 0, pending_without_storage: 0 };
  for (const it of data.items as { id: string; object_key: string }[]) {
    if (!store) { out.pending_without_storage++; continue; }
    try {
      await store.delete(it.object_key);
      if (await store.head(it.object_key)) throw new Error('objeto ainda presente');
      await svc.rpc('pickup_photo_cleanup_done', { p_id: it.id, p_ok: true, p_error: null });
      out.deleted++;
    } catch (e: any) {
      await svc.rpc('pickup_photo_cleanup_done', { p_id: it.id, p_ok: false, p_error: String(e?.message || e).slice(0, 200) });
      out.failed++;
    }
  }
  return out;
}
