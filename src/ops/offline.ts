/**
 * Anotações sem internet. Guardadas cifradas no aparelho (AES-GCM, chave não exportável do próprio navegador), separadas
 * por pessoa e condomínio. Só tipos de anotação: abertura, pagamento, voto e QR não entram. Cada nota leva o próprio
 * identificador, então reenviar depois de um reinício não duplica. Sair da conta apaga tudo.
 */
import { useEffect, useState } from 'react';
export const NOTE_KINDS: [string, string][] = [['ocorrencia', 'Ocorrência'], ['encomenda_anotada', 'Encomenda recebida'], ['visita_anotada', 'Visita'], ['ronda_anotada', 'Ronda'], ['recado', 'Recado']];
export interface Note { id: string; kind: string; body: string; unit_id?: string; origin: string; taken_at: string; refused?: string }
export interface Kept { notes: Note[]; guide: any; guide_at: string | null }
export interface Desk { user: string; tenant: string; name: string; timezone: string }
const GUIDE_DAYS = 7;
const DB = 'pp-contingencia', LAST = 'ultimo', EMPTY: Kept = { notes: [], guide: null, guide_at: null };
const p = <T,>(r: IDBRequest<T>) => new Promise<T>((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
async function open() {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('chave'); r.result.createObjectStore('dados'); };
  return p(r);
}
async function key(db: IDBDatabase) {
  const found = await p<CryptoKey | undefined>(db.transaction('chave').objectStore('chave').get('k'));
  if (found) return found;
  const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await p(db.transaction('chave', 'readwrite').objectStore('chave').put(fresh, 'k'));
  return fresh;
}
const slot = (user: string, tenant: string) => `${user}:${tenant}`;
export async function readKept(user: string, tenant: string): Promise<Kept> {
  const db = await open();
  try {
    const box = await p<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined>(db.transaction('dados').objectStore('dados').get(slot(user, tenant)));
    if (!box) return { ...EMPTY };
    const kept: Kept = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.iv, additionalData: new TextEncoder().encode(slot(user, tenant)) }, await key(db), box.data)));
    return kept.guide_at && Date.now() - Date.parse(kept.guide_at) > GUIDE_DAYS * 864e5 ? { ...kept, guide: null, guide_at: null } : kept;     // cópia velha não orienta ninguém
  } catch { return { ...EMPTY }; } finally { db.close(); }
}
async function write(user: string, tenant: string, kept: Kept) {
  const db = await open();
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(slot(user, tenant)) }, await key(db), new TextEncoder().encode(JSON.stringify(kept)));
    await p(db.transaction('dados', 'readwrite').objectStore('dados').put({ iv, data }, slot(user, tenant)));
  } finally { db.close(); }
}
/** Quantas anotações deste aparelho ainda não foram enviadas, em todas as mesas: sair da conta apaga todas. Sem contingência usada: zero, sem criar nada. */
export async function pendingNotes() {
  if (!(await lastDesk())) return 0;
  const db = await open(); let keys: string[] = [];
  try { keys = (await p(db.transaction('dados').objectStore('dados').getAllKeys())).map(String).filter((k) => k !== LAST); } finally { db.close(); }
  let n = 0; for (const k of keys) { const [user, tenant] = k.split(':'); n += (await readKept(user, tenant)).notes.length; }
  return n;
}
/** Só devolve mesa para quem abriu a contingência neste aparelho com a internet funcionando. */
export function useOfflineDesk(check: boolean) {
  const [desk, set] = useState<Desk | null>(null);
  useEffect(() => {
    if (!check) { set(null); return; }
    let on = true; const look = () => void lastDesk().then((d) => { if (on) set(d); });
    look(); addEventListener('offline', look);
    return () => { on = false; removeEventListener('offline', look); };
  }, [check]);
  return desk;
}
let chain: Promise<unknown> = Promise.resolve();
const queued = <T,>(fn: () => Promise<T>) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
export const addNote = (user: string, tenant: string, n: Omit<Note, 'id' | 'taken_at' | 'origin'>) => queued(async () => {
  if (!NOTE_KINDS.some(([k]) => k === n.kind)) throw new Error('Tipo não permitido sem internet.');
  const kept = await readKept(user, tenant); if (kept.notes.length >= 50) throw new Error('Limite de 50 anotações neste aparelho.');
  kept.notes.push({ ...n, id: crypto.randomUUID(), origin: 'aparelho-' + slot(user, tenant).slice(0, 8), taken_at: new Date().toISOString() }); await write(user, tenant, kept);
});
/** Procedimentos e contatos para consultar sem internet. Guarda também de quem é a mesa, para reabrir após reinício. */
export const keepGuide = (desk: Desk, guide: any) => queued(async () => {
  const kept = await readKept(desk.user, desk.tenant); await write(desk.user, desk.tenant, { ...kept, guide, guide_at: new Date().toISOString() });
  const db = await open(); try { await p(db.transaction('dados', 'readwrite').objectStore('dados').put(desk, LAST)); } finally { db.close(); }
});
/** Perdeu o acesso ao condomínio: a cópia local sai junto. */
export const dropDesk = (user: string, tenant: string) => queued(async () => {
  const db = await open(); try { const s = db.transaction('dados', 'readwrite').objectStore('dados'), last = await p<Desk | undefined>(s.get(LAST)); await p(s.delete(slot(user, tenant))); if (last?.tenant === tenant) await p(s.delete(LAST)); } finally { db.close(); }
});
export async function lastDesk(): Promise<Desk | null> {
  try { const db = await open(); try { return (await p<Desk | undefined>(db.transaction('dados').objectStore('dados').get(LAST))) || null; } finally { db.close(); } } catch { return null; }
}
/** Só sai do aparelho o que o servidor confirmou ter recebido. Recusada fica visível até a pessoa apagar. */
export const settleNotes = (user: string, tenant: string, results: { id: string; state: string; why?: string }[]) => queued(async () => {
  const kept = await readKept(user, tenant), by = new Map(results.map((r) => [r.id, r]));
  await write(user, tenant, { ...kept, notes: kept.notes.filter((n) => !by.has(n.id) || by.get(n.id)!.state === 'recusada').map((n) => (by.has(n.id) ? { ...n, refused: by.get(n.id)!.why || 'Recusada pelo servidor.' } : n)) });
});
export const dropNotes = (user: string, tenant: string, ids: string[]) => queued(async () => { const kept = await readKept(user, tenant); await write(user, tenant, { ...kept, notes: kept.notes.filter((n) => !ids.includes(n.id)) }); });
export const wipeOffline = () => queued(() => new Promise<void>((ok) => { try { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => ok(); } catch { ok(); } }));
