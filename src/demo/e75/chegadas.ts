/** Simulação das ações de S2, S3, S5 e S8 na demonstração. Só muda a memória da aba. */
import type { AreaSim, SimHandler } from './types';

type Row = Record<string, any>;
const fail = (m: string): never => { throw new Error(m); };
const hex = () => Array.from({ length: 2 }, () => crypto.randomUUID().replace(/-/g, '')).join('');
const qr = () => `PV1.${hex()}`;
const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
/** O mesmo registro em todos os perfis: o que um faz, o outro vê. */
const each = (views: Row, list: string, id: string, fn: (r: Row) => void) => { let hit: Row | undefined; for (const v of Object.values(views)) for (const r of (v?.[list] || []) as Row[]) if (r.id === id) { fn(r); hit = r; } return hit; };
const push = (views: Row, list: string, row: Row, only?: (role: string) => boolean) => { for (const [role, v] of Object.entries(views)) if (v && typeof v === 'object' && Array.isArray(v[list]) && (!only || only(role))) v[list].unshift(structuredClone(row)); };

/* S2: links desta aba. Trocar, cancelar ou retirar o texto derruba o anterior, como no sistema. */
const LINKS = new Map<string, { pass: string; guide: Row; on: boolean; from: string; until: string }>();
const drop = (test: (l: { pass: string; guide: Row }) => boolean) => LINKS.forEach((l) => { if (test(l)) l.on = false; });
const guide: AreaSim = (a, d, { id, views, view }) => {
  const texts = () => (views.admin?.guides || []) as Row[];
  if (a === 'link') {
    const p = (view.passes as Row[]).find((x) => x.id === d.pass_id) || fail('Convite não encontrado.'), g = texts().find((x) => x.state === 'aprovado' && x.post_id === d.post_id && x.sector === p.sector) || fail('Ainda não há guia aprovado para esta entrada.');
    drop((l) => l.pass === p.id); const token = hex(); LINKS.set(token, { pass: p.id, guide: g, on: true, from: p.from, until: p.until }); each(views, 'passes', p.id, (x) => { x.link = { id, post: g.post, opens: 0, state: 'ativo' }; }); return { id, state: 'ativo', secret: token };
  }
  if (a === 'link_revoke') { for (const v of Object.values(views)) for (const p of (v?.passes || []) as Row[]) if (p.link?.id === d.id) { drop((l) => l.pass === p.id); p.link = null; } return { id: d.id, state: 'revogado' }; }
  if (a === 'guide_save') {
    const old = texts().find((x) => x.id === d.id), sector_id = old?.sector_id || d.sector_id, post_id = old?.post_id || d.post_id; if (/https?:|@|\d[\d\s().-]{6,}\d|senha\D{0,30}\d{3}/i.test([d.entrance, d.landmark, d.steps, d.accessible].join('\n'))) fail('Retire códigos, telefones e links do texto.');
    const draft = texts().find((x) => x.state === 'rascunho' && x.sector_id === sector_id && x.post_id === post_id), row = { serves: true, version: Math.max(0, ...texts().filter((x) => x.sector_id === sector_id && x.post_id === post_id).map((x) => x.version)) + 1, sector: view.sectors.find((x: Row) => x.id === sector_id)?.name, post: view.posts.find((x: Row) => x.id === post_id)?.name, ...d, sector_id, post_id, state: 'rascunho', id: draft?.id || id, approved_at: null };
    if (draft) each(views, 'guides', draft.id, (x) => Object.assign(x, d, { id: draft.id })); else push(views, 'guides', row, (r) => r === 'admin'); return { id: row.id, state: 'rascunho' };
  }
  if (a === 'guide_approve') { if (!d.checked) fail('Confirme que o texto não traz rota privativa, código ou nome.'); const g = texts().find((x) => x.id === d.id) || fail('Guia não encontrado.'); for (const v of [views.admin, views.porteiro]) if (v) v.guides = [...v.guides.filter((x: Row) => x.id !== g.id && !(x.state === 'aprovado' && x.sector_id === g.sector_id && x.post_id === g.post_id)), { ...g, state: 'aprovado', approved_at: new Date().toISOString(), approved_by: 'Carla Mendes' }]; if (views.admin) views.admin.missing = views.admin.missing.filter((m: string) => m !== `${g.sector} · ${g.post}`); return { id: g.id, state: 'aprovado' }; }
  if (a === 'guide_archive') { drop((l) => l.guide.id === d.id); for (const v of [views.admin, views.porteiro]) if (v) v.guides = v.guides.filter((x: Row) => x.id !== d.id); return { id: d.id, state: 'arquivado' }; }
  if (a === 'mark') { for (const v of Object.values(views)) if (v?.metrics) v.metrics[d.kind === 'ligacao' ? 'calls' : 'wrong_post']++; return { id, state: 'registrado' }; }
};

/* S3 */
const lines = (rows: Row[], had: Row[] = []) => { const seen: Row[] = []; return rows.map((r, i) => { const k = norm(r.name), same = (x: Row) => norm(x.name) === k && (!x.doc4 || !r.doc4 || x.doc4 === r.doc4), result = !/[A-Z]{2}/.test(k) ? 'nome_invalido' : r.doc4 && !/^[0-9A-Za-z]{4}$/.test(r.doc4) ? 'documento_invalido' : seen.some(same) ? 'duplicada_no_arquivo' : had.some((x) => x.state !== 'cancelado' && same(x)) ? 'ja_na_lista' : 'ok'; if (['ok', 'ja_na_lista'].includes(result)) seen.push(r); return { line: i + 1, name: r.name, org: r.org, doc4: r.doc4, result }; }); };
const fresh = (l: Row) => ({ id: crypto.randomUUID(), name: l.name, org: l.org, doc4: l.doc4, state: 'rascunho', badge_id: null, badge: null, badge_state: null });
const meeting: AreaSim = (a, d, { id, view, views }) => {
  const items = (view.items || []) as Row[];
  if (a === 'preview') { if (!d.rows?.length || d.rows.length > 200) fail('Envie de 1 a 200 participantes por reunião.'); const m = items.find((x) => d.uid && x.uid === d.uid), l = lines(d.rows, m?.people); return { preview: { lines: l, counts: {}, existing: m ? { id: m.id, state: m.state, time_changed: m.starts_at !== d.starts_at || m.ends_at !== d.ends_at, older: (d.sequence || 0) < (m.sequence || 0), absent: m.people.filter((p: Row) => p.state !== 'cancelado' && !d.rows.some((r: Row) => norm(r.name) === norm(p.name))).map((p: Row) => p.name) } : null } }; }
  if (a === 'draft') { const c = view.companies.find((x: Row) => x.id === d.company_id), good = lines(d.rows).filter((l) => l.result === 'ok'); if (!good.length) fail('Nenhum participante válido. Confira a prévia.'); const row = { id, company_id: c.id, company: c.name, title: d.title, host_id: d.host_id, host: c.hosts.find((h: Row) => h.id === d.host_id)?.name, starts_at: d.starts_at, ends_at: d.ends_at, source: d.source, uid: d.uid, sequence: d.sequence, state: 'rascunho', can_edit: true, over: false, people: good.map(fresh) }; for (const [role, v] of Object.entries(views)) if (v?.items) v.items.unshift({ ...structuredClone(row), can_approve: role === 'morador' }); return { id, state: 'rascunho', added: good.length, skipped: d.rows.length - good.length }; }
  if (a === 'badge_return') { const b = d.badge_id || d.id; for (const v of Object.values(views)) if (v?.badges) { v.badges = v.badges.filter((x: Row) => x.id !== b); v.items.forEach((m: Row) => m.people.forEach((p: Row) => { if (p.badge_id === b) p.badge_state = 'devolvido'; })); } return { id: b, state: 'devolvido' }; }
  const m = items.find((x) => x.id === d.id) || fail('Reunião não encontrada.'), all = (fn: (x: Row) => void) => each(views, 'items', m.id, fn), reset = (st: string, note: string | null) => all((x) => { x.state = st; x.note = note; x.people.forEach((p: Row) => { if (['aguardando', 'rascunho'].includes(p.state)) p.state = st === 'rascunho' ? 'rascunho' : 'cancelado'; }); });
  const waiting = m.people.filter((p: Row) => p.state === 'aguardando').length;
  if (a === 'approve') { const names = m.people.filter((p: Row) => p.state === 'rascunho').map((p: Row) => p.name); all((x) => { x.state = 'aprovada'; x.note = null; x.people.forEach((p: Row) => { if (p.state === 'rascunho') p.state = 'aguardando'; }); }); return { id: m.id, state: 'aprovada', approved: names.length, secret: names.map((name: string) => ({ name, qr: qr() })) }; }
  if (a === 'reissue') return { id: m.id, state: m.state, secret: [{ name: m.people.find((p: Row) => p.id === d.person_id)?.name, qr: qr() }] };
  if (a === 'refuse' || a === 'cancel') { reset(a === 'refuse' ? 'recusada' : 'cancelada', d.reason || 'Cancelada'); return { id: m.id, state: m.state, passes_revoked: waiting }; }
  if (a === 'edit') { const moved = (d.starts_at && d.starts_at !== m.starts_at) || (d.ends_at && d.ends_at !== m.ends_at) || (d.host_id && d.host_id !== m.host_id); if (moved) reset('rascunho', 'Horário ou anfitrião alterado. Aprove de novo.'); all((x) => { for (const k of ['title', 'starts_at', 'ends_at', 'host_id']) if (d[k]) x[k] = d[k]; }); return { id: m.id, state: m.state, passes_revoked: moved ? waiting : 0 }; }
  if (a === 'people_add') { const add = lines(d.rows, m.people).filter((l) => l.result === 'ok').map(fresh); if (!add.length) fail('Ninguém novo para incluir.'); all((x) => x.people.push(...structuredClone(add))); return { id: m.id, state: m.state, added: add.length }; }
  if (a === 'person_cancel') { all((x) => x.people.forEach((p: Row) => { if (p.id === d.person_id) p.state = 'cancelado'; })); return { id: m.id, state: m.state }; }
  if (a === 'badge') { const code = 'B' + id.slice(0, 6).toUpperCase(); all((x) => x.people.forEach((p: Row) => { if (p.id === d.person_id) Object.assign(p, { badge_id: id, badge: code, badge_state: 'ativo' }); })); return { id, code, state: 'ativo' }; }
};

/* S5 */
const day = (iso: string) => (iso.length === 10 ? iso : new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }));
const KNOWN = new Map<string, Row>();
const calendar: AreaSim = (a, d, { id, view, views }) => {
  const diff = (events: Row[], scope: string) => events.map((e) => { const b = KNOWN.get(`${scope}|${e.uid}|${e.rid}`), day_in = day(e.start), day_out = day(e.end), hit = (o: Row) => day(o.start) < day_out && day(o.end) > day_in; return { uid: e.uid, rid: e.rid, title: e.title, day_in, day_out, was: b ? { day_in: day(b.start), day_out: day(b.end) } : null, result: !b ? (e.status === 'cancelado' ? 'ignorado' : Date.parse(day_out + 'T15:00:00Z') < Date.now() ? 'passado' : day_out <= day_in ? 'sem_pernoite' : 'novo') : e.seq < b.seq ? 'antiga' : e.status === 'cancelado' ? 'cancelado' : b.start !== e.start || b.end !== e.end ? 'alterado' : 'igual', overlap: events.filter((o) => o !== e && o.status !== 'cancelado' && hit(o)).map((o) => `Neste arquivo, ${day(o.start).slice(5).split('-').reverse().join('/')} a ${day(o.end).slice(5).split('-').reverse().join('/')}`) }; });
  if (a === 'preview') return { preview: diff(d.events, d.calendar_id || 'novo') };
  if (a === 'import') {
    const cal = d.calendar_id || id, unit = view.units.find((u: Row) => u.id === d.unit_id)?.name || view.units[0]?.name, name = d.name || view.calendars.find((c: Row) => c.id === cal)?.name, now = new Date().toISOString(), found = diff(d.events, cal).filter((e) => ['novo', 'alterado'].includes(e.result));
    d.events.forEach((e: Row) => KNOWN.set(`${cal}|${e.uid}|${e.rid}`, e)); if (!d.calendar_id) push(views, 'calendars', { id: cal, unit, name, kind: 'arquivo', origin: 'Arquivo enviado', auto_revoke: !!d.auto_revoke, state: 'ativa', last_ok_at: now, last_try_at: now, error: null, late: false, mine: true, pending: found.length });
    for (const e of found) push(views, 'reviews', { id: crypto.randomUUID(), calendar: name, unit, title: e.title, kind: 'novo', before: e.was, after: { day_in: e.day_in, day_out: e.day_out }, state: 'pendente', at: now, decided_at: null, mine: true, stay: null, widens: false, overlap: e.overlap }); return { id: cal, state: 'lido', reviews: found.length, revoked: 0 };
  }
  if (a === 'end' || a === 'auto_revoke') { each(views, 'calendars', d.id, (c) => { if (a === 'end') c.state = 'encerrada'; else c.auto_revoke = !!d.auto_revoke; }); return { id: d.id, state: a === 'end' ? 'encerrada' : 'ativa' }; }
  if (a === 'source_save') fail('Leitura automática não configurada. Envie o arquivo do calendário.');
  const st = { accept: 'aceita', cancel_stay: 'aceita', dismiss: 'mantida' }[a]; if (st) { if (a === 'accept' && d.guests && !d.guests.length) fail('Informe os hóspedes.'); const r = each(views, 'reviews', d.id, (x) => { x.state = st; x.decided_at = new Date().toISOString(); }) || fail('Revisão não encontrada.'); return { id: r.id, state: st, stay: a === 'accept' ? 'aprovada' : undefined, secret: a === 'accept' && d.guests ? d.guests.map((name: string) => ({ name, qr: qr() })) : [] }; }
};

/* S8 */
const task: AreaSim = (a, d, { id, view, views }) => {
  const close = (cid: string, state: string, end_reason: string) => each(views, 'items', cid, (x) => Object.assign(x, { state, end_reason, doc4: null }));
  if (a === 'request') { const o = (view.orders as Row[]).find((x) => x.id === d.order_id) || fail('Ordem não encontrada.'); for (const v of Object.values(views)) if (v?.orders) v.orders = v.orders.filter((x: Row) => x.id !== o.id); push(views, 'items', { id, order_id: o.id, order: o.title, order_state: o.state, supplier: o.supplier || view.suppliers.find((s: Row) => s.id === d.supplier_id)?.name, unit: view.units.find((u: Row) => u.id === d.unit_id)?.name, person: d.person, doc4: d.doc4 || null, place: d.place, window_from: d.from, window_until: d.until, state: 'pendente', approved_by: null, inside: false }); return { id, state: 'pendente' }; }
  const c = (view.items as Row[]).find((x) => x.id === d.id) || fail('Credencial não encontrada.');
  if (a === 'swap') { if (norm(d.person) === norm(c.person)) fail('Informe outra pessoa.'); const next = { ...structuredClone(c), id, person: d.person, doc4: d.doc4 || null, state: 'pendente', approved_by: null, end_reason: null, inside: false, swap: true }; close(c.id, 'substituida', d.reason); push(views, 'items', next); return { id, state: 'pendente', passes_revoked: 1 }; }
  if (a === 'approve' || a === 'reissue') { each(views, 'items', c.id, (x) => Object.assign(x, { state: 'aprovada', approved_by: 'Carla Mendes' })); return { id: c.id, state: 'aprovada', secret: [{ name: c.person, qr: qr() }] }; }
  if (a === 'refuse' || a === 'end') { close(c.id, a === 'end' ? 'encerrada' : 'recusada', d.reason); return { id: c.id, state: c.state }; }
};

/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = { arrival_guide: guide, meeting_desk: meeting, calendar_review: calendar, task_credential: task };
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = {
  arrival_guide_open: (a) => { const l = LINKS.get(a.p_token); if (!l?.on) return { ok: false }; const g = l.guide; return { ok: true, condo: 'Jardins Prime', timezone: 'America/Sao_Paulo', sector: g.sector, post: g.post, phone: g.phone, entrance: g.entrance, landmark: g.landmark, steps: g.steps, accessible: g.accessible, from: l.from, until: l.until, window: null }; },
};
