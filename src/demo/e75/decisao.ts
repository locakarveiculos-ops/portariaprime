/** Simulação das ações de S4, S6, X1, X2 e X5 na demonstração. Só muda a memória da aba. */
import type { AreaSim, SimHandler } from './types';

type Row = Record<string, any>;
const MIN = 60000, H = 60 * MIN, now = () => new Date().toISOString(), T = (s?: string | null) => (s ? Date.parse(s) : NaN), iso = (t: number) => new Date(t).toISOString();
const fail = (m: string): never => { throw new Error(m); };
/** O mesmo registro em todos os perfis: o que um faz, o outro vê. */
const each = (views: Row, list: string, id: string, fn: (r: Row) => void) => { let hit: Row | undefined; for (const v of Object.values(views)) for (const r of (v?.[list] || []) as Row[]) if (r.id === id) { fn(r); hit = r; } return hit || fail('Registro não encontrado.'); };
const push = (views: Row, list: string, row: Row, only: (role: string) => boolean = () => true) => { for (const [role, v] of Object.entries(views)) if (Array.isArray(v?.[list]) && only(role)) v[list].unshift(structuredClone(row)); };

/* S4 ---------------------------------------------------------------------------------------------------------------- */
const live = (s: string) => ['pendente', 'confirmada'].includes(s);
function checks(views: Row, d: Row, s: number, e: number) {
  const a = views.admin, list: Row[] = a.resources, evs = (a.items as Row[]).filter((x) => live(x.state) && T(x.starts_at) < e && T(x.ends_at) > s), main = list.find((r) => r.id === d.resource_id) || fail('Escolha o local principal.'), out: Row[] = [];
  const hour = (t: number) => { const p = new Date(t).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }); return p; };
  for (const r of [main, ...list.filter((x) => (d.extras || []).includes(x.id))]) {
    const w = String(r.window || '').match(/(\d\d:\d\d)–(\d\d:\d\d)/), shut = w && (hour(s) < w[1] || hour(e) > w[2] || hour(e) < hour(s)), busy = evs.some((x) => x.parts.some((p: Row) => live(p.state) && p.name === r.name));
    out.push({ key: r.kind, label: r.name, ok: !busy && !shut, reason: busy ? 'Já reservado neste período.' : shut ? `Funciona das ${w![1]} às ${w![2]}.` : null, exception: !busy });
    if (r === main && r.capacity && d.people > 0) out.push({ key: 'convidados', label: 'Convidados', ok: d.people <= r.capacity, need: d.people, have: r.capacity, reason: `${r.name} comporta até ${r.capacity} pessoas.`, exception: false });
  }
  if (d.vehicles > 0) { const have = a.spots - evs.reduce((n, x) => n + x.parts.filter((p: Row) => p.kind === 'vaga' && live(p.state)).length, 0); out.push({ key: 'vagas', label: 'Vagas de visitante', ok: have >= d.vehicles, need: d.vehicles, have, total: a.spots, reason: `${have} de ${a.spots} vagas livres neste período.`, exception: false }); }
  const bad = out.filter((c) => !c.ok); return { ok: !bad.length, only_exception: bad.length > 0 && bad.every((c) => c.exception), checks: out };
}
function plan(views: Row, d: Row): Row {
  const s = T(d.starts_at), e = T(d.ends_at); if (!(e > s)) fail('Informe início e fim.'); if (s < Date.now() - 5 * MIN) fail('Escolha um horário futuro.'); const r = checks(views, d, s, e), alternatives: Row[] = [];
  if (!r.ok) for (const m of [...Array.from({ length: 37 }, (_, i) => (i - 12) * 30), ...Array.from({ length: 14 }, (_, i) => (i + 1) * 1440)].filter(Boolean).sort((a, b) => Math.abs(a) - Math.abs(b) || b - a)) { if (alternatives.length === 3) break; if (s + m * MIN < Date.now()) continue; if (checks(views, d, s + m * MIN, e + m * MIN).ok) alternatives.push({ starts_at: iso(s + m * MIN), ends_at: iso(e + m * MIN) }); }
  return { ...r, alternatives, starts_at: d.starts_at, ends_at: d.ends_at };
}
const events: AreaSim = (a, d, { id, role, view, views }) => {
  if (a === 'preview') return { ...view, plan: plan(views, d) };
  if (a === 'confirm') {
    const p = plan(views, d), adm = views.admin, main = (adm.resources as Row[]).find((r) => r.id === d.resource_id)!; if (!p.ok && !(d.exception && p.only_exception && role === 'admin')) return { id: null, state: 'conflito', ...p }; if (main.rules && !d.accept_rules) fail('Leia e aceite as regras de uso.');
    const unit = (view.units as Row[]).find((u) => u.id === d.unit_id); if (role === 'morador' && !unit) fail('Reserve pela sua unidade ou empresa.'); const state = main.needs_approval && role !== 'admin' ? 'pendente' : 'confirmada', part = (name: string, kind: string, m = false) => ({ id: crypto.randomUUID() as string, name, kind, state, main: m });
    const parts = [part(main.name, main.kind, true), ...(adm.resources as Row[]).filter((r) => d.extras?.includes(r.id)).map((r) => part(r.name, r.kind)), ...Array.from({ length: d.vehicles || 0 }, (_, i) => part(`Vaga de evento ${String(i + 1).padStart(2, '0')}`, 'vaga'))]; parts[0].id = id;
    push(views, 'items', { id, kind: d.kind, title: d.title, unit: unit?.name || null, company: null, people: d.people || null, starts_at: d.starts_at, ends_at: d.ends_at, state, exception: d.exception || null, resource: main.name, partial: false, parts }, (r) => r !== 'morador' || role === 'morador'); if (adm.metrics) { adm.metrics.tries++; adm.metrics.per_100 = Math.round((1000 * adm.metrics.conflicts) / adm.metrics.tries) / 10; } return { id, state, reserved: parts.length };
  }
  if (a === 'release') { if (!d.parts?.length) fail('Escolha itens ativos deste evento.'); each(views, 'items', d.id, (r) => { r.partial = true; r.parts.forEach((p: Row) => { if (d.parts.includes(p.id)) p.state = 'cancelada'; }); }); return { id: d.id, state: 'confirmada', released: d.parts.length }; }
  if (a === 'cancel') { each(views, 'items', d.id, (r) => { r.state = 'cancelada'; r.close_reason = d.reason || null; r.parts.forEach((p: Row) => { p.state = 'cancelada'; }); }); return { id: d.id, state: 'cancelada' }; }
  if (a === 'spots_save') { const n = Number(d.count) || view.garage_spots || 0; if (!n) fail('Nenhuma vaga de visitante nova na garagem.'); for (const v of Object.values(views) as Row[]) v.spots += n; if (d.source === 'garagem') view.garage_spots = 0; return { id, state: 'ok', count: n }; }
  if (a === 'limit_save') { const s = (view.sectors as Row[]).find((x) => x.id === d.sector_id)!; Object.assign(s, d.remove ? { max_events: null, max_people: null } : { max_events: Number(d.max_events), max_people: Number(d.max_people) || null }); return { id: s.id, state: 'ok' }; }
  return undefined;
};

/* S6 ---------------------------------------------------------------------------------------------------------------- */
const LINKS = new Map<string, { id: string; on: boolean; until: string; seen: Set<string> }>(); let queue: Row | null = null;
/** Mesma ordem do banco: na doca, depois a hora em que pode ser atendido; empate pelo horário reservado. */
function reorder(views: Row) {
  const n = Date.now(), ready = (r: Row) => Math.max(T(r.arrived_at || r.eta_at || r.starts_at), T(r.starts_at), r.arrived_at ? 0 : n);
  for (const v of Object.values(views)) { if (!Array.isArray(v?.items)) continue; const free: Record<string, number> = {}; v.items = v.items.filter((r: Row) => r.cargo !== 'concluida').sort((a: Row, b: Row) => Number(b.cargo === 'na_doca') - Number(a.cargo === 'na_doca') || ready(a) - ready(b) || T(a.starts_at) - T(b.starts_at)); v.as_of = iso(n);
    v.items.forEach((r: Row, i: number) => { const len = (r.minutes || 60) * MIN, s = r.cargo === 'na_doca' ? T(r.est_start) || n : Math.max(n, free[r.dock_id] || 0, r.arrived_at ? 0 : T(r.eta_at || r.starts_at)); r.pos = i + 1; r.late_minutes = Math.max(0, Math.round((T(r.arrived_at || r.eta_at || iso(Math.max(n, T(r.starts_at)))) - T(r.starts_at)) / MIN)); r.late = r.late_minutes > 15; if (r.cargo === 'sem_documento') { r.est_start = r.est_end = null; return; } r.est_start = iso(s); r.est_end = iso(s + len); free[r.dock_id] = s + len; });
    for (const r of v.items as Row[]) { const d = r.late && !r.arrived_at ? (v.docks as Row[]).find((k) => k.id !== r.dock_id && !k.blocked && !v.items.some((o: Row) => o.dock_id === k.id && T(o.est_end) > T(r.eta_at) && T(o.est_start) < T(r.eta_at) + (r.minutes || 60) * MIN)) : null; r.suggestion = d ? { resource_id: d.id, dock: d.name, starts_at: r.eta_at, ends_at: iso(T(r.eta_at) + (r.minutes || 60) * MIN) } : null; } }
}
const setEta = (views: Row, id: string, eta: string, source: string, note?: string) => { const r = views.admin.items.find((x: Row) => x.id === id) as Row; if (!r || r.arrived_at) fail('A chegada desta carga já foi registrada ou o agendamento foi encerrado. Fale com a portaria.'); if (T(eta) < Date.now() - 10 * MIN || T(eta) > T(r.starts_at) + 24 * H) fail('Informe um horário entre agora e 24 horas depois do agendado.'); each(views, 'items', id, (x) => Object.assign(x, { eta_at: eta, eta_source: source, eta_note: note || null, updated_at: now(), stale: false })); reorder(views); };
const docks: AreaSim = (a, d, { views }) => {
  queue = views; const row = () => (views.admin.items as Row[]).find((x) => x.id === d.id) || fail('Carga não encontrada.');
  if (a === 'link') { row(); LINKS.forEach((l) => { if (l.id === d.id) l.on = false; }); const secret = Array.from({ length: 2 }, () => crypto.randomUUID().replace(/-/g, '')).join(''), until = iso(T(row().ends_at) + 12 * H); LINKS.set(secret, { id: d.id, on: true, until, seen: new Set() }); each(views, 'items', d.id, (r) => { r.link_until = until; r.link_used = null; }); return { id: d.id, state: 'ativo', expires_at: until, secret }; }
  if (a === 'revoke') { LINKS.forEach((l) => { if (l.id === d.id) l.on = false; }); each(views, 'items', d.id, (r) => { r.link_until = null; }); return { id: d.id, state: 'revogado' }; }
  if (a === 'eta') { setEta(views, d.id, d.eta_at, 'portaria', d.note); return { id: d.id, state: 'prevista' }; }
  if (a === 'reschedule') { const r = row(), len = T(r.ends_at) - T(r.starts_at), dock = d.resource_id || r.dock_id, name = (views.admin.docks as Row[]).find((k) => k.id === dock)?.name; if ((views.admin.items as Row[]).some((o) => o.id !== r.id && o.dock_id === dock && T(o.starts_at) < T(d.starts_at) + len && T(o.ends_at) > T(d.starts_at))) fail(`${name}: Horário já reservado.`); each(views, 'items', d.id, (x) => Object.assign(x, { dock_id: dock, dock: name, starts_at: d.starts_at, ends_at: iso(T(d.starts_at) + len), updated_at: now() })); for (const v of Object.values(views) as Row[]) { const m = v?.metrics?.find?.((k: Row) => k.dock === name); if (m) m.moved++; } reorder(views); return { id: d.id, state: 'reagendada' }; }
  if (a === 'cargo') { const r = row(); if (['chegou', 'na_doca'].includes(d.cargo) && !(d.driver || r.driver)) fail('Falta identificação do motorista. Registre "sem documento" para a recepção decidir.'); if (d.cargo === 'na_doca' && !r.arrived_at) fail('Registre a chegada antes.'); if (d.cargo === 'concluida' && r.cargo !== 'na_doca') fail('Informe quem recebeu a carga já posicionada na doca.'); each(views, 'items', d.id, (x) => Object.assign(x, { cargo: d.cargo, driver: d.driver || x.driver, plate: d.plate || x.plate, arrived_at: x.arrived_at || now(), updated_at: now(), est_start: d.cargo === 'na_doca' ? now() : x.est_start })); reorder(views); for (const v of Object.values(views) as Row[]) v?.docks?.forEach?.((k: Row) => { k.busy = v.items.some((o: Row) => o.dock_id === k.id && o.cargo === 'na_doca'); }); return { id: d.id, state: d.cargo }; }
  return undefined;
};
const dockLink: SimHandler = ({ p_hash, p_action, p_data }) => {
  const l = LINKS.get(p_hash); if (!l || !queue) return { invalid: true }; if (!l.on) return { revoked: true }; if (T(l.until) < Date.now()) return { expired: true }; const row = () => (queue!.admin.items as Row[]).find((x) => x.id === l.id); if (!row()) return { closed: true };
  const replayed = p_action === 'eta' && l.seen.has(p_data.request); if (p_action === 'eta' && !replayed) { setEta(queue, l.id, p_data.eta_at, 'link'); l.seen.add(p_data.request); each(queue, 'items', l.id, (r) => { r.link_used = now(); }); }
  const r = row()!; return { ok: true, replayed, place: 'Residencial Demonstração', timezone: 'America/Sao_Paulo', dock: r.dock, cargo: r.cargo, starts_at: r.starts_at, ends_at: r.ends_at, expires_at: l.until, eta_at: r.eta_at, est_start: r.est_start, updated_at: r.updated_at, as_of: now(), can_update: ['agendada', 'atrasada'].includes(r.cargo) };
};

/* X1: a mesma amostra fictícia do banco, com o relógio de quem assiste ------------------------------------------------ */
const local = (t: number) => { const s = new Date(t - 3 * H); return { h: s.getUTCHours(), day0: Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) + 3 * H, day: s.toISOString().slice(0, 10) }; };
const one = (rule: string, p: Row, a: number, b: number | null, c: number | null, f: number, t: number) => {
  if (rule === 'reminder') { const r: number[] = []; let x = Math.max(a + p.after * H, b || 0); while (p.on && r.length < p.max) { const l = local(x); if (l.h < p.start) x = l.day0 + p.start * H; else if (l.h >= p.end) x = l.day0 + 24 * H + p.start * H; if (x > t || (c && x >= c)) break; r.push(x); x += p.interval * H; } const days = r.filter((k) => k >= f).map((k) => local(k).day); return { n: days.length, bad: !r.length && (c ?? t) >= a + 72 * H, days }; }
  const lim = rule === 'stay' ? a + p.hours * H : p.minutes == null ? b! : a + p.minutes * MIN, over = (c ?? t) > lim; return { n: Number(over), bad: over && c != null && c <= lim + (rule === 'stay' ? 2 * H : 10 * MIN), days: over ? [local(lim).day] : [] };
};
function simulate(view: Row, d: Row): Row {
  const t = Date.now(), f = t - 168 * H, f0 = Math.floor(f / H) * H, cur = view.policies[d.rule], pro: Row = Object.fromEntries(Object.keys(cur).map((k) => [k, k === 'on' ? !!d.on : Number(d[k] ?? cur[k])])); if (d.rule === 'reminder' && pro.start >= pro.end) fail('O horário inicial precisa ser antes do final.');
  const S: Record<string, [number, number, number, (i: number) => [number | null, number | null]]> = { reminder: [60, 7919, 8640, (i) => [60, i % 7 ? (3 + ((i * i * 37) % 160)) * 60 : null]], stay: [40, 6131, 8640, (i) => [null, i % 9 ? 30 + ((i * i * 53) % 1500) : null]], alert: [30, 4409, 9360, (i) => [10, i % 8 ? 1 + ((i * i * 13) % 45) : null]] }, [n, mul, mod, fn] = S[d.rule];
  const ev = Array.from({ length: n }, (_, k) => { const i = k + 1, a = f0 + ((i * mul) % mod) * MIN, [b, c] = fn(i); return { ref: `F-${String(i).padStart(3, '0')}`, a, b: b == null ? null : a + b * MIN, c: c == null ? null : a + c * MIN }; }).map((e) => ({ ...e, x: one(d.rule, cur, e.a, e.b, e.c, f, t), y: one(d.rule, pro, e.a, e.b, e.c, f, t) })), diff = (p: Row, q: Row) => p.n !== q.n || p.days.join() !== q.days.join();
  const g = ev.filter((e) => diff(e.x, e.y)).map((e) => { const why = Object.keys(pro).filter((k) => pro[k] !== cur[k] && diff(e.x, one(d.rule, { ...cur, [k]: pro[k] }, e.a, e.b, e.c, f, t))).sort(); return { ...e, why: why.length ? why : ['combinacao'] }; }), sum = (k: 'x' | 'y', fnn: (r: Row) => number) => ev.reduce((m, e) => m + fnn(e[k]), 0), side = (k: 'x' | 'y', policy: Row) => ({ policy, volume: sum(k, (r) => r.n), affected: sum(k, (r) => Number(r.n > 0)), false_blocks: sum(k, (r) => Number(r.bad)) });
  const causes: Record<string, number> = {}; g.forEach((e) => e.why.forEach((w) => { causes[w] = (causes[w] || 0) + 1; })); const days = Array.from({ length: 8 }, (_, i) => local(f + i * 24 * H).day);
  return { rule: d.rule, source: 'ficticia', base: 0, from: iso(f), until: iso(t), items: n, current: side('x', cur), proposed: side('y', pro), changed: g.length, fewer: g.filter((e) => e.y.n < e.x.n).length, more: g.filter((e) => e.y.n > e.x.n).length, new_false: ev.filter((e) => e.y.bad && !e.x.bad).length, causes: Object.entries(causes).map(([cause, items]) => ({ cause, items })).sort((a, b) => b.items - a.items),
    days: days.map((day) => ({ day, current: sum('x', (r) => r.days.filter((k: string) => k === day).length), proposed: sum('y', (r) => r.days.filter((k: string) => k === day).length) })), sample: g.sort((a, b) => Number(b.y.bad) - Number(a.y.bad) || Math.abs(b.x.n - b.y.n) - Math.abs(a.x.n - a.y.n) || a.a - b.a).slice(0, 12).map((e) => ({ ref: e.ref, at: iso(e.a), ended_at: e.c ? iso(e.c) : null, current: e.x.n, proposed: e.y.n, why: e.why, false_block: e.y.bad })) };
}
const rules: AreaSim = (a, d, { id, view }) => {
  if (a === 'preview') return { ...view, result: simulate(view, d) };
  if (a === 'review') { const r = simulate(view, d); if (d.verdict === 'rever' && String(d.note || '').trim().length < 4) fail('Observação: informe de 4 a 300 caracteres.'); view.reviews.unshift({ id, rule: d.rule, verdict: d.verdict, note: d.note || null, by: 'Carla Mendes', at: now(), summary: { source: r.source, items: r.items, changed: r.changed, current: r.current.volume, proposed: r.proposed.volume, new_false: r.new_false } }); return { id, state: 'conferida' }; }
  return undefined;
};

/* X2: trechos do mesmo regimento fictício da amostra ----------------------------------------------------------------- */
const TEXT: { title: string; section: string; page: number | null; excerpt: string; about: RegExp }[] = [
  { title: 'Regimento das áreas comuns', section: 'Capítulo II - Da piscina · Art. 14', page: 4, excerpt: 'Art. 14. A piscina funciona das 8h às 21h, todos os dias. É proibido levar garrafas de vidro.', about: /piscina|garrafa/ },
  { title: 'Regimento das áreas comuns', section: 'Capítulo II - Da piscina · Art. 15', page: 4, excerpt: 'Art. 15. Cada unidade pode levar até 4 convidados à piscina.', about: /convidado|visitante.*piscina/ },
  { title: 'Regimento das áreas comuns', section: 'Capítulo III - Dos animais · Art. 18', page: 5, excerpt: 'Art. 18. Animais circulam pelo elevador de serviço, sempre com guia.', about: /cachorro|cao|caes|gato|animal|animais|pet/ },
  { title: 'Regulamento interno', section: 'Trecho 1', page: null, excerpt: 'Horário de silêncio das 22h às 8h. Obras de segunda a sexta, das 9h às 17h.', about: /barulho|silencio|som|musica|obra|reforma/ }];
const assistant: AreaSim = (a, d, { id, role, view, views }) => {
  if (a === 'ask') {
    const q = String(d.question).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), hit = TEXT.filter((x) => x.about.test(q)).sort((x, y) => Number(/convidado/.test(q) && y.section.includes('15')) - Number(/convidado/.test(q) && x.section.includes('15'))), m = views.admin.metrics; m.asks++;
    if (hit.length) { m.answered++; return { id, state: 'respondida', secret: { state: 'respondida', sources: hit.slice(0, 2).map((x) => { const doc = view.docs.find((k: Row) => k.title === x.title); return { doc_id: doc?.id, title: x.title, version: doc?.version || 1, published_at: doc?.published_at || now(), section: x.section, page: x.page, excerpt: x.excerpt, cut: false, files: [] }; }) } }; }
    m.abstained++; const dup = view.doubts.some((x: Row) => x.mine && x.state === 'aberta' && x.question.toLowerCase() === String(d.question).toLowerCase()), doubt = role === 'admin' ? undefined : dup ? 'ja_aberta' : 'aberta'; if (doubt === 'aberta') for (const r of [role, 'admin']) views[r].doubts.unshift({ id, question: d.question, cause: 'sem_fonte', state: 'aberta', at: now(), mine: r === role, by: r === 'admin' ? (role === 'morador' ? 'João Silva' : 'José Santos') : null }); return { id, state: 'sem_fonte', doubt, secret: { state: 'sem_fonte', sources: [], open: [], doubt } };
  }
  if (a === 'rate') { views.admin.metrics[d.ok ? 'right' : 'wrong']++; return { id: d.id, state: 'avaliada' }; }
  if (a === 'answer') { each(views, 'doubts', d.id, (r) => Object.assign(r, { state: 'respondida', answer: d.answer, answered_by: 'Carla Mendes', answered_at: now(), doc: view.docs.find((k: Row) => k.id === d.doc_id)?.title || null })); return { id: d.id, state: 'respondida' }; }
  if (a === 'withdraw') { each(views, 'doubts', d.id, (r) => { r.state = 'retirada'; }); return { id: d.id, state: 'retirada' }; }
  if (a === 'text_save') { each(views, 'docs', d.id, (r) => { r.state = d.origin === 'ocr' && Number(d.confidence) < 85 ? 'texto_incerto' : 'pesquisavel'; }); return { id: d.id, state: 'salvo' }; }
  return undefined;
};

/* X5 ---------------------------------------------------------------------------------------------------------------- */
const watch: AreaSim = (a, d, { id, view, views }) => {
  if (a === 'open') return { case: (view.cases as Row[]).find((c) => c.order_id === d) || null };
  if (a === 'meter_save') { const row = { ...d, asset: view.assets.find((x: Row) => x.id === d.asset_id)?.name || null }; if (d.id) each(views, 'items', d.id, (r) => Object.assign(r, row)); else push(views, 'items', { ...row, id, state: 'sem_leitura', points: [] }); return { id: d.id || id, state: 'ativo' }; }
  if (a === 'meter_stop') { for (const v of Object.values(views) as Row[]) if (Array.isArray(v?.items)) v.items = v.items.filter((r: Row) => r.id !== d.id); return { id: d.id, state: 'parado' }; }
  if (a === 'import') {
    const m = (view.items as Row[]).find((r) => r.id === d.meter_id) || fail('Escolha o medidor.'), counts: Row = {}, flags: Row = {}, add: Row[] = []; let prev: Row | undefined = m.points[m.points.length - 1]; const max = m.interval_minutes * 1.5 * MIN;
    for (const r of [...d.rows].sort((x: Row, y: Row) => T(x.at) - T(y.at))) {
      const at = T(r.at), v = Number(r.value), old = [...m.points, ...add].find((p: Row) => T(p.at) === at), k = at > Date.now() + 5 * MIN ? 'horario_futuro' : r.value === '' ? 'sem_sinal' : !/^\d+(\.\d+)?$/.test(r.value) ? 'valor_invalido' : r.unit !== m.measure ? 'unidade_incorreta' : old ? (Number(old.v) === v ? 'duplicada' : 'divergente') : 'nova'; counts[k] = (counts[k] || 0) + 1; if (k !== 'nova') continue;
      const gap = prev ? at - T(prev.at) : 0, q = !prev ? 'inicio' : v < Number(prev.v) ? 'reinicio' : gap > max ? 'lacuna' : 'ok'; if (q !== 'ok') flags[q] = (flags[q] || 0) + 1; prev = { at: r.at, v, r: q === 'ok' ? ((v - Number(prev!.v)) * H) / gap : null, m: null, b: null, d: null, q }; add.push(prev);
    }
    if (add.length) each(views, 'items', m.id, (r) => { r.points = [...r.points, ...structuredClone(add)]; r.last_at = prev!.at; r.last_value = prev!.v; if (r.state === 'sem_leitura') r.state = 'sem_base'; }); push(views, 'imports', { id, meter: m.name, counts, by: 'Equipe', at: now() }); return { id, state: m.state === 'desvio' ? 'desvio' : 'sem_base', counts, flags };
  }
  if (a === 'inspect') { const c = each(views, 'cases', d.id, (r) => Object.assign(r, { state: 'encerrado', result: d.result, note: d.note, inspected_at: now(), inspected_by: 'Equipe' })); each(views, 'items', c.meter_id, (r) => { r.state = 'normal'; }); for (const v of Object.values(views) as Row[]) if (v?.metrics && 'losses' in v.metrics) { if (d.result === 'perda_confirmada') v.metrics.losses++; if (d.result === 'alarme_falso') v.metrics.false_alarms++; v.metrics.hours_to_inspect ??= 1; } return { id: d.id, state: 'encerrado' }; }
  return undefined;
};

/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = { event_planner: events, dock_queue: docks, rule_simulator: rules, rules_assistant: assistant, consumption_watch: watch };
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = { dock_link: dockLink };
