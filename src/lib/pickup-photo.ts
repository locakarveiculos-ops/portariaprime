// Foto na retirada (cliente). A imagem fica só em memória: nunca em galeria, cache, localStorage ou IndexedDB.
import { supabase } from './supabase';
import { api } from './api';
import { DEMO } from '../demo/mode';

export interface PickupPhotoPolicy {
  enabled: boolean; tenant_name?: string; retention_days?: number; request_channel?: string;
  privacy_term_id?: string; privacy_version?: string; notice?: string; section?: string | null; slug?: string;
}

/** Falha, demonstração ou módulo desligado = sem foto (retirada convencional). */
export async function loadPickupPhotoPolicy(tenantId: string): Promise<PickupPhotoPolicy> {
  if (DEMO || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return { enabled: false };
  try { return await api<PickupPhotoPolicy>('/api/receipts/photo-policy', { tenantId }); } catch { return { enabled: false }; }
}

/** Depois da baixa: grava a escolha do ato e, com foto, envia o quadro (uma tentativa, sem guardar para reenvio). */
export async function finishPickupPhoto(o: { tenantId: string; actId: string; packageIds: string[]; choice: 'com_foto' | 'sem_foto';
  termId?: string; photo: Blob | null }): Promise<'sem_foto' | 'disponivel' | 'indisponivel'> {
  let rec: { choice: string; uploadToken: string | null };
  try {
    rec = await api('/api/receipts/photo-record', { tenantId: o.tenantId, actId: o.actId, packageIds: o.packageIds, choice: o.photo ? o.choice : 'sem_foto', termId: o.termId });
  } catch { return o.choice === 'com_foto' && o.photo ? 'indisponivel' : 'sem_foto'; }
  if (rec.choice !== 'com_foto' || !rec.uploadToken || !o.photo) return o.choice === 'com_foto' ? 'indisponivel' : 'sem_foto';
  try {
    const { data } = await supabase.auth.getSession();
    const r = await fetch('/api/receipts/photo-upload', {
      method: 'POST', body: o.photo, signal: AbortSignal.timeout(20_000), cache: 'no-store',
      headers: { 'Content-Type': 'image/jpeg', 'X-Tenant-Id': o.tenantId, 'X-Upload-Token': rec.uploadToken,
        ...(data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {}) },
    });
    return r.ok ? 'disponivel' : 'indisponivel';
  } catch { return 'indisponivel'; }
}
