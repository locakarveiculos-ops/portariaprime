/** Simulação das ações de E4, X3, X4 e X6 na demonstração. Só muda a memória da aba: nada é enviado nem ligado. */
import { fail } from '../rpc';
import { store } from '../store';
import type { AreaSim, SimHandler } from './types';

const now = () => new Date().toISOString();
const find = (list: any[], id: string) => list.find((x) => x.id === id) || fail('Registro não encontrado na demonstração.');
const VIDEO = ['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'rede'];
const drop = (rows: any[], hit: (r: any) => boolean, why: string) => { let n = 0; for (const r of rows) if (hit(r) && r.origin && r.status !== 'invalidado') { Object.assign(r, { status: 'invalidado', invalid: why, pending: 'Repetir o ensaio' }); n++; } return n; };
const unproved = (i: any) => { i.unproved = i.promised.filter((p: string) => !i.rows.some((r: any) => r.fn === p && r.status === 'ok' && ['bancada', 'campo'].includes(r.origin))); };
/** Mesmo recorte do servidor: sem nome, pessoa, observação ou identificador. */
const commercial = (items: any[]) => items.map((i, n) => ({ number: n + 1, kind: i.kind, vendor: i.vendor, model: i.model, firmware: i.firmware, rows: i.rows.map((r: any) => ({ fn: r.fn, channel: r.channel, status: r.status, origin: r.origin, on: r.at?.slice(0, 10), protocol: r.protocol, capability: r.capability, pending: r.pending, manual: r.manual, drop_seconds: r.drop_seconds, back_seconds: r.back_seconds, stale_shown: r.stale_shown })) }));

const survey: AreaSim = (action, d, { id, view: v }) => {
  if (action === 'open') { const [kind, ref] = String(d).split(':'), r = find(v.reports, ref), items = v.items.map((i: any) => ({ ...i })); return { kind, words: v.words, number: r.number, issued_at: r.issued_at, stale: r.stale, doc: { synthetic: r.synthetic, items: kind === 'comercial' ? commercial(items) : items } }; }
  const w = v.words, stale = () => v.reports.forEach((r: any) => { r.stale = true; });
  if (['item_add', 'item_import', 'from_gateway'].includes(action)) {
    if (!d.authorized) fail('Confirme que você tem autorização para registrar este inventário.');
    const list = action === 'item_add' ? [d] : d.rows || [];
    for (const [n, x] of list.entries()) { if (/\d+\.\d+\.\d+\.\d+|:\/\/|@|senha/i.test(`${x.label}`)) fail('Nome: não registre endereço de rede, usuário ou senha.'); v.items.push({ id: n ? crypto.randomUUID() : id, label: x.label, kind: x.kind, vendor: x.vendor, model: x.model, firmware: x.firmware, channels: Number(x.channels) || 1, channel: 1, simulated: false, linked: false, promised: [], unproved: [], visits: 0, done_at: null, rows: Object.keys(w.fns).map((fn) => ({ fn, channel: 1, status: 'sem_evidencia', origin: null, pending: 'Fazer o ensaio', manual: w.manual[fn] })) }); }
    if (action === 'from_gateway') v.unlinked = 0; stale(); return { id, state: 'registrado', count: list.length };
  }
  if (action === 'issue') { const number = Math.max(0, ...v.reports.map((r: any) => r.number)) + 1; v.reports.unshift({ id, number, issued_at: now(), by: store.user.full_name, items: v.items.length, synthetic: v.synthetic, stale: false }); return { id, state: 'emitido', number }; }
  const i = find(v.items, d.id);
  if (action === 'test') {
    const cap = d.capability === 'nao_suportado' ? ['', 'O equipamento não oferece', 'nao_suportado'] : w.capability[d.fn]?.find((c: string[]) => c[0] === d.capability); if (!cap) fail('Escolha o que foi observado nesta função.');
    const origin = i.simulated || d.protocol === 'simulador' ? 'sintetico' : d.origin, pending = d.pending && d.pending !== 'nenhuma' ? d.pending : origin === 'campo' ? 'nenhuma' : 'campo'; if (['parcial', 'falhou'].includes(cap[2]) && pending === 'nenhuma') fail('Informe a pendência quando a função não funcionou por completo.');
    const channel = Number(d.channel) || i.channel, row = { fn: d.fn, channel, source: 'ensaio', status: cap[2], origin, at: now(), protocol: w.protocol[d.protocol], capability: cap[1], pending: w.pending[pending], manual: w.manual[d.fn], note: d.note, by: store.user.full_name, ...(d.fn === 'rede' ? { drop_seconds: Number(d.drop_seconds), back_seconds: d.back_seconds == null ? null : Number(d.back_seconds), stale_shown: !!d.stale_shown } : {}) };
    const at = i.rows.findIndex((r: any) => r.fn === d.fn && (r.channel === channel || !r.origin)); if (at < 0) i.rows.splice(i.rows.map((r: any) => r.fn).lastIndexOf(d.fn) + 1, 0, row); else i.rows[at] = row;
    if (origin === 'sintetico') v.synthetic = true; unproved(i); stale(); return { id, state: cap[2], origin };
  }
  if (action === 'item_update') { const same = i.vendor === d.vendor && i.model === d.model, old = i.firmware; Object.assign(i, { vendor: d.vendor, model: d.model, firmware: d.firmware }); const n = same && old === d.firmware ? 0 : drop(i.rows, () => true, same ? `A versão mudou: ensaio feito na ${old}.` : 'O equipamento mudou.'); unproved(i); stale(); return { id: i.id, state: 'atualizado', invalidated: n }; }
  if (action === 'remap') { const from = Number(d.from), to = Number(d.to), fns = d.what === 'imagem' ? VIDEO : d.what === 'entrada' ? ['eventos'] : ['atuacao']; if (from === to) fail('Informe um canal diferente do atual.'); const n = drop(i.rows, (r) => fns.includes(r.fn) && [from, to].includes(r.channel), `O canal mudou de ${from} para ${to}.`); i.rows.forEach((r: any) => { if (fns.includes(r.fn) && r.channel === from) r.channel = to; }); if (d.what === 'imagem' && i.channel === from) i.channel = to; unproved(i); stale(); return { id: i.id, state: 'remapeado', invalidated: n }; }
  if (action === 'promise') { i.promised = d.functions || []; unproved(i); return { id: i.id, state: 'salvo', unproved: i.unproved }; }
  if (action === 'visit') { if (!i.visits) { v.first_visit.installed++; if (d.done) v.first_visit.first++; } i.visits++; if (d.done) i.done_at = now(); return { id, state: 'registrada' }; }
  if (action === 'item_archive') { v.items.splice(v.items.indexOf(i), 1); stale(); return { id: i.id, state: 'retirado' }; }
};
const board: AreaSim = (action, d, { view: v }) => {
  if (action === 'check') return { state: 'conferido', changed: 0 };
  const t = find(v.tickets, d.id);
  if (t.closed_at) fail('Chamado já encerrado.');
  if (action === 'take') { Object.assign(t, { state: t.recovered_at ? 'recuperado' : 'em_atendimento', assumed_at: now(), assumed_by: store.user.full_name, assignee: store.user.full_name, mine: true }); return { id: t.id, state: t.state }; }
  if (action === 'assign') { Object.assign(t, { state: t.recovered_at ? 'recuperado' : 'aberto', assumed_at: null, assumed_by: null, assignee: v.team.find((p: any) => p.id === d.user_id)?.name, mine: false }); return { id: t.id, state: t.state }; }
  if (action === 'close') { if (!t.recovered_at) fail('A falha continua ou o sinal está incerto. Encerre depois que o sinal voltar.'); Object.assign(t, { state: 'encerrado', closed_at: now(), note: d.note }); return { id: t.id, state: 'encerrado' }; }
};
const rollout: AreaSim = (action, d, { id, view: v }) => {
  const c = v.costs, sum = () => { const by: any = {}; for (const i of c.items) by[i.currency] = (by[i.currency] || 0) + Number(i.amount); c.partial = c.unknown.length > 0; c.state = !c.items.length ? 'desconhecido' : v.operations < c.min_operations ? 'amostra_insuficiente' : 'conhecido'; c.per_thousand = c.state === 'conhecido' ? Object.fromEntries(Object.entries(by).map(([k, n]) => [k, Math.round((1e5 * (n as number)) / v.operations) / 100])) : null; };
  if (action === 'cost_save') { c.items = c.items.filter((i: any) => i.kind !== d.kind); c.items.push({ id, kind: d.kind, currency: 'BRL', amount: Number(d.amount_cents) / 100, source: d.source }); c.unknown = c.unknown.filter((k: string) => k !== d.kind); sum(); return { id, state: 'salvo' }; }
  if (action === 'cost_remove') { const i = find(c.items, d.id); c.items = c.items.filter((k: any) => k !== i); c.unknown.push(i.kind); sum(); return { id: i.id, state: 'removido' }; }
  if (action === 'baseline_remove') { v.baselines = v.baselines.filter((b: any) => b.id !== d.id); return { id: d.id, state: 'removido' }; }
  if (action === 'baseline_save') { if (Number(d.p95) < Number(d.p50)) fail('Dados fora do permitido.'); v.baselines.push({ id, ...d }); return { id, state: 'salvo' }; }
  if (action === 'mark_save') { Object.assign(v.compare, { starts_on: d.starts_on, weeks: Number(d.weeks) }); return { id, state: 'salvo' }; }
};
/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = { site_survey: survey, continuity_board: board, rollout_results: rollout };
/** RPCs públicas próprias do grupo. A conferência usa a resposta real do banco descartável e as pausas feitas na aba. */
export const RPC: Record<string, SimHandler> = {
  release_check: async () => {
    if (store.user.role !== 'admin') fail('Requer permissão de configurações.');
    const s: any = await (await import('../rpc-ops')).load(), r = structuredClone(s.release); if (!r) fail('Conferência indisponível na demonstração.');
    for (const m of r.modules) { const live = s.diagnostics.modules.find((x: any) => x.key === m.key); if (live) Object.assign(m, { paused: !!live.paused, active: m.contracted && !live.paused, configured: m.contracted && !live.paused && !m.missing.length }); }
    return r;
  },
};
