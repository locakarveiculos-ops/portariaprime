/**
 * Anotações sem internet. Guardadas cifradas no aparelho (AES-GCM, chave não exportável do próprio navegador), separadas
 * por pessoa e condomínio. Só tipos de anotação: abertura, pagamento, voto e QR não entram. Cada nota leva o próprio
 * identificador, então reenviar depois de um reinício não duplica. Sair da conta apaga tudo.
 */
export const NOTE_KINDS: [string, string][] = [['ocorrencia', 'Ocorrência'], ['encomenda_anotada', 'Encomenda recebida'], ['visita_anotada', 'Visita'], ['ronda_anotada', 'Ronda'], ['recado', 'Recado']];
export interface Note { id: string; kind: string; body: string; unit_id?: string; origin: string; taken_at: string }
interface Kept { notes: Note[]; guide: any; guide_at: string | null }
const DB = 'pp-contingencia', EMPTY: Kept = { notes: [], guide: null, guide_at: null };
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
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: box.iv, additionalData: new TextEncoder().encode(slot(user, tenant)) }, await key(db), box.data)));
  } catch { return { ...EMPTY }; } finally { db.close(); }
}
async function write(user: string, tenant: string, kept: Kept) {
  const db = await open();
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(slot(user, tenant)) }, await key(db), new TextEncoder().encode(JSON.stringify(kept)));
    await p(db.transaction('dados', 'readwrite').objectStore('dados').put({ iv, data }, slot(user, tenant)));
  } finally { db.close(); }
}
let chain: Promise<unknown> = Promise.resolve();
const queued = <T,>(fn: () => Promise<T>) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
export const addNote = (user: string, tenant: string, n: Omit<Note, 'id' | 'taken_at' | 'origin'>) => queued(async () => {
  if (!NOTE_KINDS.some(([k]) => k === n.kind)) throw new Error('Tipo não permitido sem internet.');
  const kept = await readKept(user, tenant); if (kept.notes.length >= 50) throw new Error('Limite de 50 anotações neste aparelho.');
  kept.notes.push({ ...n, id: crypto.randomUUID(), origin: 'aparelho-' + slot(user, tenant).slice(0, 8), taken_at: new Date().toISOString() }); await write(user, tenant, kept);
});
export const keepGuide = (user: string, tenant: string, guide: any) => queued(async () => { const kept = await readKept(user, tenant); await write(user, tenant, { ...kept, guide, guide_at: new Date().toISOString() }); });
/** Só sai do aparelho o que o servidor confirmou ter recebido ou recusado definitivamente. */
export const dropNotes = (user: string, tenant: string, ids: string[]) => queued(async () => { const kept = await readKept(user, tenant); await write(user, tenant, { ...kept, notes: kept.notes.filter((n) => !ids.includes(n.id)) }); });
export const wipeOffline = () => queued(() => new Promise<void>((ok) => { try { const r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = () => ok(); } catch { ok(); } }));
