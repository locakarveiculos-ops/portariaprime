import { STORAGE, nowIso, store, type Pkg } from './store';
import { admin, fail, HANDLERS, tenant, unitText, WAITING, type Handler } from './rpc';
import { nextNotice } from './rpc-portaria';

/** Detalhe dos cartões na demonstração: mesma forma da resposta do servidor, calculada do mesmo conjunto fictício. */
const H = 3600_000, TZ = 'America/Sao_Paulo', ymd = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ });
const hours = (iso: string) => (Date.now() - Date.parse(iso)) / H, age = (iso: string) => { const h = hours(iso); return h < 24 ? 'h24' : h < 48 ? 'h48' : h < 72 ? 'h72' : h < 168 ? 'd7' : 'd7mais'; };
/** Quem fez o quê nesta aba: a trilha da demonstração guarda só o que foi feito nela. */
export const TRAIL: { at: string; area: string; what: string; id: string; who: string; state: string | null }[] = [];
const people = (id: string | null) => store.residents(id).length;
const cause = (p: Pkg) => (p.status === 'PRE_REGISTRADA' ? 'conferir' : p.rejected_at ? 'recusada' : p.unidentified_reason ? 'nao_identificada' : !store.released(p) ? 'em_espera' : !people(p.unit_id) ? 'sem_contato' : p.notified_at ? 'avisada' : 'sem_aviso');
const group = (rows: any[], keys: string[]) => keys.map((key) => ({ key, rows: [...rows.reduce((m, r) => (r[key] == null ? m : m.set(r[key], (m.get(r[key]) || 0) + 1)), new Map<string, number>())].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n).slice(0, 6) }));
const row = (p: Pkg) => ({ id: p.id, unit: unitText(p.unit_id), block: store.unit(p.unit_id)?.block ?? null, carrier: p.carrier, who: p.recipient_name, at: p.received_at, age: age(p.received_at), cause: cause(p), place: STORAGE.find((s) => s.id === p.storage_location_id)?.code ?? (p.status === 'PRE_REGISTRADA' ? null : 'Sem local'), reason: p.rejection_reason ?? p.unidentified_reason ?? null, note: p.rejection_note ?? null, last: p.notice_at ?? null });
const days = (f: (d: string) => { a: number; b?: number }) => Array.from({ length: 14 }, (_, i) => { const d = ymd(new Date(Date.now() - (13 - i) * 24 * H).toISOString()); return { d, ...f(d) }; });
const flow = (keep: (p: Pkg) => boolean = () => true) => days((d) => ({ a: store.s.packages.filter((p) => keep(p) && ymd(p.received_at) === d).length, b: store.s.packages.filter((p) => keep(p) && p.picked_up_at && ymd(p.picked_up_at) === d).length }));

export const PAINEL_HANDLERS: Record<string, Handler> = {
  painel_detalhe: (a) => {
    tenant(a); admin();
    const c = a.p_card as string, x = a.p_args || {}, lim = Number(x.hours) || 72, all = store.s.packages, on = all.filter((p) => WAITING.includes(p.status)).sort((p, q) => p.received_at.localeCompare(q.received_at));
    const out = (rows: any[], keys: string[], more: any = {}) => ({ card: c, as_of: nowIso(), timezone: TZ, total: rows.length, groups: group(rows, keys), items: rows.slice(0, 12), trend: null, facts: {}, partial: false, ...more });
    const base = ['cause', 'age', 'block', 'carrier'];
    if (c === 'waiting' || c === 'stale') { const rows = on.filter((p) => c === 'waiting' || hours(p.received_at) >= lim).map(row); return out(rows, base, { trend: flow(), facts: { hours: lim, unstored: rows.filter((r) => r.place === 'Sem local').length } }); }
    if (c === 'location') { const s = STORAGE.find((l) => l.id === x.id) || fail('Local não encontrado.'); return out(on.filter((p) => p.storage_location_id === x.id).map(row), base, { trend: flow((p) => p.storage_location_id === x.id), facts: { capacity: s!.capacity, code: s!.code, contingency: s!.is_contingency } }); }
    if (c === 'rejected') return out(on.filter((p) => p.rejected_at).map(row), ['reason', 'age', 'carrier']);
    if (c === 'unidentified') return out(on.filter((p) => p.unidentified_reason && !p.rejected_at).map(row), ['reason', 'age', 'carrier']);
    if (c === 'preregistered') return out(all.filter((p) => p.status === 'PRE_REGISTRADA').map(row), ['age', 'carrier']);
    if (c === 'occupancy') {
      const rows = STORAGE.filter((s) => s.active).map((s) => { const mine = on.filter((p) => p.storage_location_id === s.id), used = mine.length; return { id: s.id, place: s.code, used, capacity: s.capacity, old: mine.filter((p) => hours(p.received_at) >= 72).length, contingency: s.is_contingency, cause: used >= s.capacity ? 'cheio' : used >= s.capacity * 0.85 ? 'quase_cheio' : used ? 'com_folga' : 'vazio' }; }).sort((p, q) => q.used / q.capacity - p.used / p.capacity);
      return out(rows, ['cause'], { total: rows.reduce((n, r) => n + r.used, 0), trend: flow(), facts: { capacity: rows.reduce((n, r) => n + r.capacity, 0), unstored: on.filter((p) => !p.storage_location_id).length } });
    }
    if (c === 'access_requests') return out(store.s.requests.filter((r) => r.status === 'pending').map((r) => ({ id: r.id, who: r.full_name, unit: r.unit_id ? unitText(r.unit_id) : [r.block_text, r.unit_text].filter(Boolean).join(' '), at: r.created_at, age: age(r.created_at), reason: r.relation, cause: !r.unit_id ? 'unidade_desconhecida' : people(r.unit_id) ? 'unidade_com_morador' : 'unidade_vazia' })), ['cause', 'age', 'reason']);
    if (c === 'today') { const t = ymd(nowIso()), at = (iso: string) => `${new Date(iso).toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit' }).slice(0, 2)}h`; const rows = all.flatMap((p) => [p.status !== 'PRE_REGISTRADA' && ymd(p.received_at) === t && { ...row(p), at: p.received_at, cause: 'recebida', hour: at(p.received_at) }, p.picked_up_at && ymd(p.picked_up_at) === t && { ...row(p), at: p.picked_up_at, cause: 'retirada', hour: at(p.picked_up_at) }].filter(Boolean) as any[]).sort((p, q) => q.at.localeCompare(p.at)); return out(rows, ['cause', 'hour', 'carrier'], { trend: flow() }); }
    if (c === 'package') {
      const p = store.pkg(x.id) || fail('Encomenda não encontrada.'), k = p!, next = nextNotice(k), wait = WAITING.includes(k.status);
      const history = [{ at: k.received_at, what: 'received', who: k.received_by_name }, k.stored_at && { at: k.stored_at, what: 'storage_confirmed', who: k.received_by_name }, k.notified_at && { at: k.notified_at, what: 'aviso:package_received:email:enviado', who: null }, k.notice_at && { at: k.notice_at, what: 'aviso:package_reminder:email:criado', who: null }, k.rejected_at && { at: k.rejected_at, what: 'rejected_by_resident', who: null }, k.picked_up_at && { at: k.picked_up_at, what: 'picked_up', who: k.picked_up_by_name }, k.resolved_at && { at: k.resolved_at, what: 'resolved', who: null }].filter(Boolean).sort((q: any, r: any) => r.at.localeCompare(q.at));
      return { card: c, as_of: nowIso(), history, facts: { ...row(k), tracking: k.tracking_code, status: k.status, received_at: k.received_at, received_by: k.received_by_name, courier: k.courier_name, picked_at: k.picked_up_at, picked_by: k.picked_up_by_name, place: STORAGE.find((s) => s.id === k.storage_location_id)?.code ?? null, cause: wait ? cause(k) : null, reason: k.rejection_reason ?? k.resolution_reason, notice: wait ? { next_at: next } : null } };
    }
    if (/^a_/.test(c)) {
      const f = x.filters || {}, set = all.filter((p) => p.status !== 'PRE_REGISTRADA' && (!f.block || store.unit(p.unit_id)?.block === f.block) && (!f.unit || p.unit_id === f.unit) && (!f.carrier || p.carrier === f.carrier) && (!f.status || (f.status === 'PENDENTES' ? WAITING.includes(p.status) : p.status === f.status)));
      const inside = (iso: string | null) => !!iso && ymd(iso) >= x.from && ymd(iso) <= x.to, hour = (iso: string) => `${new Date(iso).toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit' }).slice(0, 2)}h`, kept = (p: Pkg) => (Date.parse(p.picked_up_at!) - Date.parse(p.received_at)) / H;
      if (c === 'a_received' || c === 'a_rate') { const rows = set.filter((p) => inside(p.received_at)).sort((p, q) => (c === 'a_rate' ? Number(!!p.picked_up_at) - Number(!!q.picked_up_at) || p.received_at.localeCompare(q.received_at) : q.received_at.localeCompare(p.received_at))).map((p) => ({ ...row(p), hour: hour(p.received_at), cause: p.picked_up_at ? 'retirada' : WAITING.includes(p.status) ? cause(p) : 'excecao' })); return out(rows, c === 'a_rate' ? ['cause', 'block', 'carrier'] : ['cause', 'carrier', 'block', 'hour']); }
      if (c === 'a_units') { const m = new Map<string, { r: number; e: number }>(); for (const p of set) { const r = inside(p.received_at), e = inside(p.picked_up_at); if (p.unit_id && (r || e)) { const k = m.get(p.unit_id) || { r: 0, e: 0 }; k.r += Number(r); k.e += Number(e); m.set(p.unit_id, k); } } return out([...m].sort(([, p], [, q]) => q.r + q.e - p.r - p.e).map(([id, k]) => ({ id, unit: unitText(id), block: store.unit(id)?.block ?? null, note: `${k.r} ${k.r === 1 ? 'recebida' : 'recebidas'}, ${k.e} ${k.e === 1 ? 'entregue' : 'entregues'}` })), ['block']); }
      const rows = set.filter((p) => inside(p.picked_up_at)).sort((p, q) => (c === 'a_delivered' ? q.picked_up_at!.localeCompare(p.picked_up_at!) : kept(q) - kept(p))).map((p) => { const k = kept(p); return { ...row(p), at: p.picked_up_at, hour: hour(p.picked_up_at!), reason: null, last: null, place: null, note: `guardada por ${k < 1 ? 'menos de 1 h' : k < 48 ? `${Math.floor(k)} h` : `${Math.floor(k / 24)} dias`}`, cause: k <= 24 ? 'ate_24h' : k <= 48 ? 'ate_48h' : 'mais_de_48h' }; });
      return out(rows, c === 'a_delivered' ? ['cause', 'block', 'carrier', 'hour'] : ['cause', 'block', 'carrier']);
    }
    // Visitas e ocorrências da demonstração vêm das listas da portaria, com o mesmo total do cartão.
    const call = (fn: string, args = {}) => HANDLERS[fn]?.({ p_tenant: a.p_tenant, ...args });
    const from = Date.now() - 30 * 24 * H, list = (call('visitor_list') || {}) as any, v = (r: any) => ({ id: r.id, who: r.visitor_name, unit: r.unit, at: r.checked_in_at || r.valid_from, kind: r.kind, method: r.method });
    if (c === 'visits') return out((list.visits || []).filter((r: any) => !r.denied && Date.parse(r.checked_in_at) >= from).map(v), ['method', 'kind'], { trend: days((d) => ({ a: (list.visits || []).filter((r: any) => ymd(r.checked_in_at) === d).length })) });
    if (c === 'inside') return out((list.visits || []).filter((r: any) => !r.checked_out_at && !r.denied).map((r: any) => ({ ...v(r), cause: hours(r.checked_in_at) > 12 ? 'mais_de_12h' : 'recente' })), ['cause', 'kind']);
    if (c === 'passes') return out((list.passes || []).map((r: any) => ({ ...v(r), cause: r.status === 'revoked' ? 'revogado' : r.uses >= r.max_uses ? 'usado' : Date.parse(r.valid_until) < Date.now() ? 'vencido_sem_uso' : 'aguardando' })), ['cause', 'kind']);
    if (c === 'expected') return out((list.passes || []).filter((r: any) => r.status !== 'revoked' && r.uses < r.max_uses && Date.parse(r.valid_until) > Date.now() && Date.parse(r.valid_from) <= Date.now() + 12 * H).map((r: any) => ({ ...v(r), cause: r.uses > 0 ? 'em_uso' : Date.parse(r.valid_from) <= Date.now() ? 'valido_agora' : 'proximas_horas' })), ['cause', 'kind']);
    if (c === 'incidents') return out(((call('incident_list', { p_status: 'aberta' }) || []) as any[]).map((r) => ({ id: r.id, who: r.title, unit: r.unit, at: r.created_at, age: age(r.created_at), cause: r.severity, kind: r.category })), ['cause', 'kind', 'age']);
    return out([], []);
  },
  painel_registro: (a) => { tenant(a); admin(); return { as_of: nowIso(), history: TRAIL.filter((h) => h.area === a.p_area && h.id === a.p_id).map(({ at, what, who, state }) => ({ at, what, who, state })).reverse() }; },
};
