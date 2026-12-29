/** Simulação das ações de A5, A6, S1 e S7 na demonstração. Só muda a memória da aba. */
import type { AreaSim, SimHandler } from './types';

type Row = Record<string, any>;
const no = (m: string): never => { throw new Error(m); };
const now = () => new Date().toISOString(), soon = (min: number) => new Date(Date.now() + min * 6e4).toISOString(), hm = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
const all = (views: Row) => Object.values(views).filter((v) => v && typeof v === 'object') as Row[];

const recount = (v: Row) => { const n = (f: (i: Row) => boolean) => v.items.filter(f).length; v.counts = { open: n((i) => i.open), unowned: n((i) => i.unowned), news: n((i) => ['novo', 'mudou', 'responsavel'].includes(i.change)), closed: n((i) => !i.open) }; };
const digest: AreaSim = (a, d, { views, view }) => {
  if (a === 'open') { const i = view.items.find((x: Row) => x.ref === d) || no('Registro não encontrado neste condomínio.'); return { record: { ref: i.ref, title: i.title, state: i.state, open: i.open, at: i.at, by: i.open ? null : i.owner, post: i.post, area: i.area } }; }
  if (a === 'assign') { const who = view.team.find((x: Row) => x.id === d.user_id) || no('Escolha uma pessoa ativa da equipe deste condomínio.'); for (const v of all(views)) { const i = v.items.find((x: Row) => x.ref === d.ref); if (i) { Object.assign(i, { before: i.owner, owner: who.name, owner_id: who.id, unowned: false, change: 'responsavel', due_at: d.due_at || i.due_at }); recount(v); } } return { id: d.ref, state: 'atribuida' }; }
  if (a === 'ack') { if (view.last?.received_at) return { id: d.id, state: 'lida', repeated: true, arrived: 0 }; for (const v of all(views)) { Object.assign(v, { since: now(), since_by: view.shift?.by, items: v.items.filter((i: Row) => i.open).map((i: Row) => ({ ...i, change: 'segue', from: null, before: null })), parcels: { received: 0, picked: 0 } }); v.last.received_at = v.since; v.last.received_by = view.shift?.by; recount(v); } return { id: d.id, state: 'lida', arrived: 0, note: 'Aceite registrado.' }; }
};
const day: AreaSim = (a, d, { id, view }) => { if (a !== 'dismiss') return; const i = view.items.find((x: Row) => x.ref === d.ref); if (i && !i.can_dismiss) no('Esta tarefa depende da sua resposta na tela de origem.'); view.items = view.items.filter((x: Row) => x.ref !== d.ref); return { id, state: 'visto' }; };
const forecast: AreaSim = (a, d, { id, view }) => { if (a !== 'plan') return; const l = view.locations.find((x: Row) => x.id === d.location_id), k = l?.suggestion ? `capacity:${l.id}:${l.suggestion.day}` : no('A previsão atual não indica pico. Atualize a tela.'); if (view.plans.includes(k)) return { id, state: 'aberta', repeated: true, note: 'Esta tarefa já está no plantão.' }; view.plans.push(k); return { id, state: 'aberta', note: 'Tarefa criada no plantão.' }; };

const say = (r: Row) => ({ na_fila: `Alguém deve assumir até ${hm(r.due_at || now())}.`, assumido: `Uma pessoa assumiu. Retorno até ${hm(r.due_at || now())}.`, em_contato: 'Uma pessoa já está atendendo você.', concluido: 'Atendimento encerrado.', cancelado: 'Pedido cancelado.' } as Row)[r.state];
const help: AreaSim = (a, d, { id, role, view, views }) => {
  const staff = [views.admin, views.porteiro].filter(Boolean) as Row[], me = role === 'morador' ? null : role === 'admin' ? 'Carla Mendes' : 'José Santos';
  if (a === 'ask') {
    const r: Row = { id, code: `AJ${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`, need: d.need || 'outro', channel: role === 'morador' ? 'app' : d.channel || 'balcao', voice: d.voice || 'sem_voz', state: 'na_fila', due_at: soon(5), at: now(), closed_at: null, off_duty: false, back: false, outcome: null, released: false, unit: view.units.find((u: Row) => u.id === d.unit_id)?.name || null, can_again: false };
    r.message = say(r); if (role === 'morador') views.morador.items.unshift({ ...r });
    for (const v of staff) v.items.unshift({ ...r, person: role === 'morador' ? 'João Silva' : d.person || no('Nome: informe de 2 a 120 caracteres.'), contact: d.contact || null, detail: d.detail || null, target: 'José Santos', owner: null, mine: false, called: v === views.porteiro, requeued: 0, post: null, log: [{ kind: 'aberto', note: null, by: me, at: now() }] }); return r;
  }
  if (a === 'settings_save') { for (const v of all(views)) { v.public.place = d.place || null; v.public.print_note = d.print_note || null; if (v.gaps) v.gaps = v.gaps.filter((g: string) => !/onde encontrar/i.test(g)); } return { id, state: 'salvo' }; }
  if (a === 'phone_check') { if (!d.answered) no('Confirme só depois que uma pessoa atender a ligação.'); for (const v of staff) v.gaps = v.gaps.filter((g: string) => !/confirme que alguém/.test(g)); return { id, state: 'conferido' }; }
  const patch: Record<string, () => Row> = {
    take: () => ({ state: 'assumido', owner: me, target: null, due_at: soon(Number(d.minutes) || 10) }), contact: () => ({ state: 'em_contato', due_at: soon(30) }), finish: () => ({ state: 'concluido', owner: null, closed_at: now(), outcome: d.outcome, can_again: true }),
    requeue: () => ({ state: 'na_fila', owner: null, target: 'Rita Nunes', due_at: soon(5) }), cancel: () => ({ state: 'cancelado', owner: null, closed_at: now(), outcome: d.reason || null }), again: () => ({ state: 'na_fila', closed_at: null, outcome: null, can_again: false, target: 'José Santos', due_at: soon(5) }) };
  if (!patch[a]) return; const p = patch[a](); let hit: Row | undefined;
  for (const [k, v] of Object.entries(views)) { const r = v?.items?.find((x: Row) => x.id === d.id); if (!r) continue; Object.assign(r, p); r.message = say(r); if (k !== 'morador') { r.mine = !!p.owner && k === role ? true : a === 'contact' ? r.mine : false; r.called = false; if (a === 'requeue' || a === 'again') r.requeued++; r.log.push({ kind: { take: 'assumido', contact: 'em_contato', finish: 'concluido', requeue: 'devolvido', cancel: 'cancelado', again: 'reaberto' }[a], note: d.outcome || d.reason || null, by: me, at: now() }); } else { delete r.owner; delete r.target; } hit = r; }
  return hit || no('Pedido não encontrado.');
};
/** area -> ação simulada; devolver undefined usa a simulação padrão. */
export const DO: Record<string, AreaSim> = { shift_digest: digest, my_day: day, capacity_forecast: forecast, assisted_help: help };
/** RPCs públicas próprias do grupo. */
export const RPC: Record<string, SimHandler> = {};
