import { nowIso, store, type Keyword } from './store';
import { admin, fail, myUnits, pkgRow, staff, tenant, WAITING, type Handler, unitText } from './rpc';

/** Portaria: morador não identificado, recusa pelo morador e palavra-chave de entrega (mesmos nomes da migration 20261109000100). */
const userName = (id: string) => store.s.users.find((u) => u.id === id)?.full_name ?? null;
const waiting = (id: string) => {
  const p = store.pkg(id) || fail('Encomenda não encontrada.');
  if (!WAITING.includes(p.status)) fail('Esta encomenda não está aguardando retirada.');
  return p;
};
const unitPeople = (unitId: string | null, contacts: boolean) => [
  ...store.s.memberships.filter((m) => m.role === 'morador' && m.unit_id === unitId).map((m) => {
    const u = store.s.users.find((x) => x.id === m.user_id);
    return { name: u?.full_name ?? '', status: m.status, ...(contacts ? { phone: u?.contact_phone ?? null, email: u?.email ?? null } : {}) };
  }),
  ...store.s.requests.filter((r) => r.status === 'pending' && r.unit_id === unitId)
    .map((r) => ({ name: r.full_name, status: 'pending', ...(contacts ? { phone: r.phone, email: r.email } : {}) })),
];
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
function kwJson(k: Keyword) {
  const u = store.unit(k.unit_id);
  return { ...k, unit_block: u?.block ?? null, unit_label: u?.label ?? '', created_by_name: userName(k.created_by) };
}
const kwOf = (id: string) => store.s.keywords.find((k) => k.id === id) || fail('Palavra-chave não encontrada.');
/** Autor (morador da unidade) ou equipe; outro morador da mesma unidade nunca. */
const kwMine = (id: string) => {
  const k = kwOf(id);
  if (store.user.role === 'morador' && !(k.created_by === store.userId && myUnits().includes(k.unit_id))) fail('Palavra-chave não encontrada.');
  return k;
};
const kwExpired = (k: Keyword) => (k.expires_at != null && k.expires_at <= nowIso()) || (k.valid_until != null && k.valid_until < today());

/* Correção, aviso das 72 horas e reabertura pelo síndico (20261229000100), em memória. */
type Correction = { package_id: string; request: string; at: string; kind: string; reason: string; before: Record<string, unknown>; after: Record<string, unknown> };
const corrections: Correction[] = [];
const versionOf = (p: { id: string; unit_id: string | null; carrier: string; tracking_code: string | null; recipient_name: string | null; status: string }) =>
  JSON.stringify([p.unit_id, p.carrier, p.tracking_code, p.recipient_name, p.status, corrections.filter((c) => c.package_id === p.id).length]);
const snap = (p: { unit_id: string | null; carrier: string; tracking_code: string | null; recipient_name: string | null }) =>
  ({ unit_id: p.unit_id, unit: unitText(p.unit_id), recipient_name: p.recipient_name, tracking_code: p.tracking_code, carrier: p.carrier });
const dm = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(', ', ' às ');
export const nextNotice = (p: { received_at: string; notice_at?: string }) => new Date(Math.max(new Date(p.received_at).getTime() + 72 * 3600_000, p.notice_at ? new Date(p.notice_at).getTime() + 24 * 3600_000 : 0)).toISOString();
const blank = (v: unknown) => String(v ?? '').trim() || null;

export const PORTARIA_HANDLERS: Record<string, Handler> = {
  package_correction_context: (a) => {
    tenant(a); admin();
    const p = store.pkg(a.p_package) || fail('Encomenda não encontrada.');
    return { version: versionOf(p!), finalized: !WAITING.includes(p!.status), status: p!.status, rejected: !!p!.rejected_at, unit_id: p!.unit_id, recipient_name: p!.recipient_name, tracking_code: p!.tracking_code, carrier: p!.carrier,
      units: store.s.units.filter((u) => u.active || u.id === p!.unit_id).map(({ id, block, label, active }) => ({ id, block, label, active })),
      history: corrections.filter((c) => c.package_id === p!.id).map(({ at, kind, reason, before, after }) => ({ at, kind, reason, before, after })) };
  },
  package_correct: (a) => {
    tenant(a); admin();
    const p = store.pkg(a.p_package) || fail('Encomenda não encontrada.'), done = corrections.find((c) => c.request === a.p_request);
    if (done) return { kind: done.kind, replayed: true, version: versionOf(p!) };
    if (a.p_version !== versionOf(p!)) fail('A encomenda mudou desde que foi aberta. Feche e abra novamente antes de corrigir.');
    const reason = String(a.p_reason ?? '').trim(), next = { unit_id: a.p_unit, carrier: blank(a.p_carrier) || fail('Informe a transportadora (até 40 caracteres).')!, tracking_code: blank(a.p_tracking), recipient_name: blank(a.p_recipient) };
    if (reason.length < 10) fail('Descreva o motivo (10 a 300 caracteres).');
    const kind = WAITING.includes(p!.status) ? 'corrected' : 'rectified', before = snap(p!), moved = next.unit_id !== p!.unit_id, after = snap(next);
    if (JSON.stringify(before) === JSON.stringify(after)) fail('Nenhuma alteração para salvar.');
    if (moved && !store.unit(next.unit_id)?.active) fail('Escolha uma unidade ativa deste condomínio.');
    if (kind === 'corrected' && moved && p!.rejected_at) fail('Encomenda recusada pelo morador: use a troca de unidade da recusa.');
    if (kind === 'corrected') {
      Object.assign(p!, next);
      if (moved) {
        for (const t of store.s.tokens) if (t.package_id === p!.id && !t.used_at) t.used_at = nowIso();
        p!.unidentified_reason = null; p!.resident_release_at = store.releaseAt();
        store.notify(p!.unit_id, 'package_received', 'Encomenda na portaria', `${p!.carrier} aguardando retirada.`, p!.id); store.changed('notifications');
      }
    }
    corrections.push({ package_id: p!.id, request: a.p_request, at: nowIso(), kind, reason, before, after });
    store.changed('packages');
    return { kind, replayed: false, version: versionOf(p!) };
  },
  package_notice_state: (a) => { tenant(a); admin(); return store.s.packages.filter((p) => WAITING.includes(p.status) && !p.rejected_at && Date.now() - new Date(p.received_at).getTime() >= 72 * 3600_000)
    .map((p) => { const next = nextNotice(p); return { id: p.id, last_at: p.notice_at ?? null, next_at: next, can_send: next <= nowIso() }; }); },
  // Fila simulada: e-mail e notificação ficam "na fila" porque nada sai do navegador. O WhatsApp aparece como o contato pediu.
  package_notice_status: (a) => {
    tenant(a); staff();
    const event = a.p_event || 'package_received';
    return { as_of: nowIso(), items: store.s.packages.filter((p) => (a.p_packages || []).includes(p.id)).map((p) => {
      const people = store.s.memberships.filter((m) => m.role === 'morador' && m.status === 'active' && m.unit_id === p.unit_id).length, later = event === 'package_received' && !store.released(p) ? p.resident_release_at ?? null : null;
      const contacts = store.s.contacts.filter((c) => c.unit_id === p.unit_id && c.active), n = { whatsapp: contacts.filter((c) => c.phone && c.notify_whatsapp).length, email: contacts.filter((c) => c.email && c.notify_email).length, push: people };
      return { id: p.id, registered_at: event === 'package_picked_up' ? p.picked_up_at : p.received_at, release_at: later, app: people,
        channels: (['whatsapp', 'email', 'push'] as const).filter((k) => n[k]).map((channel) => ({ channel, fila: n[channel], enviado: 0, confirmado: 0, falha: 0, sem_retorno: 0, desligado: 0, next_at: later })) };
    }) };
  },
  package_notice_send: (a) => {
    tenant(a); admin();
    const p = waiting(a.p_package), last = p.notice_at, people = store.s.memberships.filter((m) => m.role === 'morador' && m.status === 'active' && m.unit_id === p.unit_id).length;
    if (p.rejected_at) fail('O morador recusou esta encomenda. Resolva a recusa antes de avisar.');
    if (Date.now() - new Date(p.received_at).getTime() < 72 * 3600_000) fail('O aviso fica disponível quando a encomenda completa 72 horas na portaria.');
    if (nextNotice(p) > nowIso()) fail(`Esta encomenda já foi avisada em ${dm(last!)}. Um novo aviso pode sair a partir de ${dm(nextNotice(p))}.`);
    if (!people) fail('Nenhum morador desta unidade tem contato ou aplicativo para receber o aviso.');
    p.notice_at = nowIso(); store.changed('packages'); store.notify(p.unit_id, 'package_reminder', 'Encomenda aguardando retirada', `Há uma encomenda (${p.carrier}) aguardando retirada na portaria.`, p.id); store.changed('notifications');
    return { whatsapp: people, email: people, push: people, app: people, at: nowIso() }; // simulado: nada sai do navegador
  },
  package_reopen: (a) => {
    tenant(a); admin();
    const p = store.pkg(a.p_package) || fail('Encomenda não encontrada.');
    if (String(a.p_reason ?? '').trim().length < 10) fail('Descreva o motivo (10 a 300 caracteres).');
    if (!['DEVOLVIDA', 'CANCELADA', 'EXTRAVIADA'].includes(p!.status)) fail(p!.status === 'RETIRADA' ? 'Encomenda retirada tem comprovante e não pode ser reaberta. Use a retificação.' : 'Esta encomenda já está em aberto.');
    Object.assign(p!, { status: p!.storage_location_id ? 'ARMAZENADA' : 'RECEBIDA', resolution_reason: null, resolved_at: null });
    store.changed('packages');
    return pkgRow(p!);
  },
  unit_residents_for_staff: (a) => { tenant(a); staff(); return unitPeople(a.p_unit, false); },
  package_mark_unidentified: (a) => {
    tenant(a); staff();
    if (a.p_reason != null && !['unregistered_resident', 'incomplete_or_unknown_name'].includes(a.p_reason)) fail('Motivo inválido.');
    const p = waiting(a.p_package);
    p.unidentified_reason = a.p_reason ?? null;
    store.changed('packages');
    return pkgRow(p);
  },
  list_unidentified_packages: (a) => {
    tenant(a); admin();
    return store.s.packages.filter((p) => p.unidentified_reason && WAITING.includes(p.status)).sort((x, y) => y.received_at.localeCompare(x.received_at))
      .map((p) => ({ ...pkgRow(p), label_photo_path: store.s.attachments.find((x) => x.package_id === p.id)?.object_path ?? null, residents: unitPeople(p.unit_id, true) }));
  },
  package_destinate: (a) => {
    tenant(a); admin();
    const p = waiting(a.p_package);
    if (!store.unit(a.p_unit)?.active) fail('Unidade inválida ou desativada.');
    let name = String(a.p_recipient ?? '').trim() || null;
    if (a.p_resident_user) {
      if (!store.residents(a.p_unit).some((m) => m.user_id === a.p_resident_user)) fail('Morador não está ativo nesta unidade.');
      name = userName(a.p_resident_user);
    }
    if (name && name.length > 120) fail('Nome do destinatário muito longo.');
    const moved = p.unit_id !== a.p_unit;
    Object.assign(p, { unit_id: a.p_unit, recipient_name: name, unidentified_reason: null });
    if (moved) {
      for (const t of store.s.tokens) if (t.package_id === p.id && !t.used_at) t.used_at = nowIso();
      store.notify(p.unit_id, 'package_received', 'Encomenda na portaria', `${p.carrier} aguardando retirada.`, p.id);
      store.changed('notifications');
    }
    store.changed('packages');
    return pkgRow(p);
  },
  resident_reject_package: (a) => {
    tenant(a);
    const p = store.pkg(a.p_package);
    if (!p || !store.released(p) || !myUnits().includes(p.unit_id!)) fail('Encomenda não encontrada.');
    if (p!.rejected_at) return pkgRow(p!);
    if (!WAITING.includes(p!.status)) fail('Esta encomenda não está aguardando retirada.');
    if (!['wrong_unit', 'cancelled', 'other'].includes(a.p_reason)) fail('Motivo inválido.');
    const note = String(a.p_note ?? '').trim() || null;
    if (a.p_reason === 'other' && (note?.length ?? 0) < 3) fail('Descreva o motivo da recusa.');
    if ((note?.length ?? 0) > 300) fail('Observação muito longa (máx. 300).');
    Object.assign(p!, { rejected_at: nowIso(), rejected_by: store.userId, rejection_reason: a.p_reason, rejection_note: note });
    for (const t of store.s.tokens) if (t.package_id === p!.id && !t.used_at) t.used_at = nowIso();
    const team = store.s.memberships.filter((m) => (m.role === 'admin' || m.role === 'porteiro') && m.status === 'active');
    for (const m of team) store.s.notifications.unshift({ id: crypto.randomUUID(), user_id: m.user_id, kind: 'package_rejected', title: 'Encomenda recusada pelo morador',
      body: `${p!.carrier} #${p!.ref}: devolver ao remetente.`, package_id: p!.id, read_at: null, created_at: nowIso() });
    store.changed('packages'); store.changed('notifications');
    return pkgRow(p!);
  },
  package_redirect_rejected: (a) => {
    tenant(a); staff();
    const p = store.pkg(a.p_package) || fail('Encomenda não encontrada.');
    if (!p!.rejected_at) fail('Esta encomenda não foi recusada pelo morador.');
    if (!WAITING.includes(p!.status)) fail('Encomenda já finalizada.');
    const reason = String(a.p_reason ?? '').trim();
    if (reason.length < 10 || reason.length > 300) fail('Descreva o motivo (10 a 300 caracteres).');
    if (!store.unit(a.p_unit)) fail('Escolha uma unidade ativa deste condomínio.');
    const redirected = a.p_unit !== p!.unit_id;
    Object.assign(p!, { unit_id: a.p_unit, rejected_at: null, rejection_reason: null, rejection_note: null, ...(redirected ? { unidentified_reason: null } : {}) });
    store.changed('packages');
    return { ...pkgRow(p!), redirected, unit: redirected ? unitText(a.p_unit) : null };
  },
  staff_package_flags: (a) => {
    tenant(a); staff();
    return store.s.packages.filter((p) => WAITING.includes(p.status) && (p.rejected_at || p.unidentified_reason))
      .map((p) => ({ id: p.id, rejected_at: p.rejected_at ?? null, rejection_reason: p.rejection_reason ?? null, rejection_note: p.rejection_note ?? null, unidentified_reason: p.unidentified_reason ?? null }));
  },

  delivery_keyword_save: (a) => {
    tenant(a);
    const kw = String(a.p_keyword ?? '').trim();
    let k: Keyword | undefined;
    if (a.p_id) {
      k = kwMine(a.p_id);
      if (k.status !== 'active') fail('Palavra-chave já utilizada ou cancelada.');
    } else if (!myUnits().includes(a.p_unit)) fail('Somente moradores da unidade podem informar palavra-chave.');
    if (kw.length < 2 || kw.length > 60) fail('Palavra-chave deve ter de 2 a 60 caracteres.');
    if (String(a.p_carrier ?? '').length > 40 || String(a.p_recipient ?? '').length > 120 || String(a.p_note ?? '').length > 300) fail('Texto muito longo.');
    if (a.p_valid_until && a.p_valid_until < today()) fail('A validade não pode estar no passado.');
    const fields = { keyword: kw, carrier: a.p_carrier || null, recipient_name: a.p_recipient || null, note: a.p_note || null, valid_until: a.p_valid_until || null };
    if (k) Object.assign(k, fields);
    else store.s.keywords.unshift(k = { id: crypto.randomUUID(), unit_id: a.p_unit, created_by: store.userId, status: 'active', used_at: null, created_at: nowIso(), expires_at: null, ...fields });
    store.changed('delivery_keywords');
    return kwJson(k);
  },
  delivery_keyword_save_v2: (a) => {
    const exp = a.p_expires_at ? new Date(a.p_expires_at) : null;
    if (exp && (Number.isNaN(exp.getTime()) || exp.toISOString() <= nowIso())) fail('A validade deve estar no futuro.');
    const r = PORTARIA_HANDLERS.delivery_keyword_save({ ...a, p_valid_until: null }) as { id: string };
    const k = kwOf(r.id);
    k.expires_at = exp ? exp.toISOString() : null;
    store.changed('delivery_keywords');
    return kwJson(k);
  },
  delivery_keyword_cancel: (a) => {
    tenant(a);
    const k = kwMine(a.p_id);
    if (k.status === 'used') fail('Palavra-chave já utilizada.');
    k.status = 'cancelled';
    store.changed('delivery_keywords');
    return kwJson(k);
  },
  delivery_keyword_mark_used: (a) => {
    tenant(a);
    const k = kwMine(a.p_id);
    if (k.status === 'used') return kwJson(k);
    if (kwExpired(k)) fail('Palavra-chave expirada.');
    if (k.status === 'cancelled') fail('Palavra-chave cancelada pelo morador.');
    Object.assign(k, { status: 'used', used_at: nowIso(), used_by: store.userId });
    store.changed('delivery_keywords');
    return kwJson(k);
  },
  list_delivery_keywords: (a) => {
    tenant(a);
    const isStaff = store.user.role !== 'morador', since = new Date(Date.now() - 90 * 86400_000).toISOString();
    return store.s.keywords.filter((k) => (!a.p_unit || k.unit_id === a.p_unit) && (k.status !== 'active' || !kwExpired(k))
      && (isStaff ? k.status === 'active' : k.created_by === store.userId && myUnits().includes(k.unit_id) && k.created_at > since)).map(kwJson);
  },
};
