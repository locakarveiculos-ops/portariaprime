// Demonstração: comunicados do síndico pelo app (mesmo contrato das RPCs announcement_*), em memória.
import { store } from './store';
import { TENANT } from './mode';
import { admin, fail, tenant, type Handler } from './rpc';
import { checkFile } from '../lib/announcement-files';

type File = { path: string; name: string; kind: string; mime: string; size: number };
type Ann = { id: string; title: string; body: string; scope: 'all' | 'blocks' | 'units'; blocks: string[] | null; unit_ids: string[] | null;
  image_path: string | null; attachments: File[]; recipients: string[]; created_at: string };
const list: Ann[] = [];
const norm = (b: string | null) => (b || '').trim().toUpperCase().replace(/^(BLOCO|BL|TORRE)\s*/, '');

function send(a: Record<string, any>, attachments: File[]) {
  tenant(a); admin();
  if (String(a.p_title || '').trim().length < 2) fail('Informe um título (2 a 120 caracteres).');
  if (String(a.p_body || '').trim().length < 2) fail('Escreva a mensagem (2 a 2000 caracteres).');
  const blocks = a.p_scope === 'blocks' ? (a.p_blocks || []).map(norm).filter(Boolean) : null;
  const units = store.s.units.filter((u) => u.active && (a.p_scope === 'all' || (a.p_scope === 'blocks' && blocks!.includes(norm(u.block)))
    || (a.p_scope === 'units' && (a.p_units || []).includes(u.id))));
  const people = [...new Set(a.p_scope === 'all' ? store.s.memberships.filter(m => m.status === 'active').map(m => m.user_id) : units.flatMap((u) => store.residents(u.id).map((m) => m.user_id)))];
  if (!people.length) fail('Nenhum morador ativo nesse destino.');
  const ann: Ann = { id: crypto.randomUUID(), title: a.p_title.trim(), body: a.p_body.trim(), scope: a.p_scope, blocks,
    unit_ids: a.p_scope === 'units' ? a.p_units : null, image_path: a.p_image_path || null, attachments, recipients: people, created_at: new Date().toISOString() };
  list.unshift(ann);
  for (const u of people) store.s.notifications.unshift({ id: crypto.randomUUID(), user_id: u, kind: 'announcement', title: ann.title, body: ann.body,
    package_id: null, read_at: null, created_at: ann.created_at, announcement_id: ann.id, image_path: ann.image_path, attachments } as any);
  store.changed('notifications');
  return { id: ann.id, recipients: people.length, attachments: attachments.length };
}

export const ANNOUNCEMENT_HANDLERS: Record<string, Handler> = {
  resident_pending_announcement: (a) => {
    tenant(a);
    if (store.user.role !== 'morador') return null;
    return store.s.notifications.filter(n => n.kind === 'announcement' && n.user_id === store.userId && !n.read_at)
      .sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id))[0] || null;
  },
  announcement_blocks: (a) => { tenant(a); admin(); return [...new Set(store.s.units.filter((u) => u.active && u.block).map((u) => u.block!.trim()))].sort(); },
  announcement_list: (a) => { tenant(a); admin();
    return list.map((x) => ({ id: x.id, title: x.title, body: x.body, scope: x.scope, blocks: x.blocks, image_path: x.image_path, attachments: x.attachments,
      units: x.unit_ids?.map((id) => { const u = store.unit(id); return [u?.block, u?.label].filter(Boolean).join(' '); }) ?? null,
      recipients: x.recipients.length, read: store.s.notifications.filter((n: any) => n.announcement_id === x.id && n.read_at).length,
      created_at: x.created_at, author: 'Síndica (demonstração)' })); },
  announcement_send: (a) => send(a, []),
  announcement_send_v2: (a) => {
    const files = (a.p_files || []) as { path: string; name: string; mime: string }[];
    if (files.length > 5) fail('Anexe no máximo 5 arquivos.');
    const out: File[] = files.map((f) => {
      const blob = store.files.get(f.path);
      if (!blob || !f.path.startsWith(`${TENANT}/announcement-files/`)) fail('Anexo inválido. Envie o arquivo de novo.');
      const c = checkFile({ name: f.name, type: f.mime, size: blob!.size });
      if (c.ok === false) fail(c.error);
      return { path: f.path, name: f.name, kind: (c as any).kind, mime: f.mime, size: blob!.size };
    });
    return send(a, out);
  },
};
