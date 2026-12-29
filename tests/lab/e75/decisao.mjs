// Cenário fictício de S4, S6, X1, X2 e X5. ctx = o mesmo de seedOps (act, recent, u, p, emails, parcels, camera).
import { at, DAY } from '../ops-seed.mjs';

const H = 3600e3;
const hour = (n = 0) => new Date(Math.floor(Date.now() / H) * H + n * H).toISOString();
export async function seed(ctx, step) {
  const { act, u, done } = ctx, sind = (...x) => act('sind', ...x), por = (...x) => act('por', ...x), mor = (...x) => act('mor', ...x);
  await step('e75_eventos', async () => {
    await sind('event_planner', 'spots_save', { source: 'novas', count: 6 }); if (done?.setores?.norte) await sind('event_planner', 'limit_save', { sector_id: done.setores.norte, max_events: 2, max_people: 80 });
    const e = await mor('event_planner', 'confirm', { kind: 'evento', title: 'Chá de bebê da Lia', resource_id: done.agenda.salao, extras: [done.agenda.elev], people: 30, vehicles: 3, unit_id: u.a101, starts_at: at(5, 14), ends_at: at(5, 17), accept_rules: true }); if (e.state === 'conflito') throw new Error(JSON.stringify(e));
    return { evento: e.id };
  });
  await step('e75_docas', async () => {
    const d2 = (await sind('booking', 'resource_save', { kind: 'doca', name: 'Doca 2' })).id, d3 = (await sind('booking', 'resource_save', { kind: 'doca', name: 'Doca 3' })).id, load = (title, resource_id, a, b, x = {}) => sind('booking', 'book', { resource_id, title, starts_at: hour(a), ends_at: hour(b), ...x }).then((r) => r.id);
    const a = await load('Móveis do salão', d2, 1, 2, { carrier: 'Transportadora Exemplo', driver: 'Caio Motorista', driver_doc4: '1234', plate: 'ABC1D23' }), b = await load('Material de limpeza', d2, 2, 3, { carrier: 'Distribuidora Exemplo' }), c = await load('Peças do elevador', d3, 3, 4, { carrier: 'Peças Exemplo' });
    await por('dock_queue', 'link', { id: b }); await por('dock_queue', 'eta', { id: b, eta_at: hour(4), note: 'Motorista ligou' }); await por('booking', 'cargo', { id: a, cargo: 'chegou' }); return { a, b, c };
  });
  await step('e75_simulador', async () => {
    // Lembrete ligado pela própria conta do síndico, com os mesmos valores da demonstração, para haver regra atual a comparar.
    if (ctx.db) await ctx.db.as(ctx.p.sind, 'update public.tenant_settings set reminder_enabled = true, reminder_after_hours = 24, reminder_interval_hours = 24, reminder_max = 3, reminder_start_hour = 8, reminder_end_hour = 20 where tenant_id = (select tenant_id from public.units where id = $1)', [u.a101]);
    await sind('rule_simulator', 'review', { rule: 'reminder', source: 'ficticia', on: true, after: 96, interval: 48, max: 1, start: 8, end: 20, verdict: 'rever', note: 'Alguns volumes ficariam sem aviso.' }); });
  await step('e75_regimento', async () => {
    await sind('documents', 'publish', { kind: 'regulamento', title: 'Regimento das áreas comuns', body: 'Página 4\nCapítulo II - Da piscina\nArt. 14. A piscina funciona das 8h às 21h, todos os dias. É proibido levar garrafas de vidro.\nArt. 15. Cada unidade pode levar até 4 convidados à piscina.\nPágina 5\nCapítulo III - Dos animais\nArt. 18. Animais circulam pelo elevador de serviço, sempre com guia.' });
    const q = await mor('rules_assistant', 'ask', { question: 'Posso instalar rede de proteção na varanda?' }); await mor('rules_assistant', 'ask', { question: 'Até que horas posso usar a piscina?' }); return { duvida: q.id };
  });
  await step('e75_consumo', async () => {
    const pump = (await sind('maintenance', 'asset_save', { name: 'Bomba de recalque' })).id, m = (await sind('consumption_watch', 'meter_save', { name: 'Hidrômetro geral', kind: 'agua', measure: 'm3', asset_id: pump, calibrated_until: DAY(300) })).id, end = Math.floor(Date.now() / H) * H, rows = [];
    let v = 1000; for (let i = 24 * 28, s = 1; i >= 0; i--, s++) { const t = end - i * H, h = new Date(t - 3 * H).getUTCHours(); v += (h < 6 ? 0.2 : 1.1) + (s % 3) * 0.03 + (i < 4 ? 2.6 : 0); rows.push({ at: new Date(t).toISOString(), value: v.toFixed(3), unit: 'm3', seq: String(s) }); }
    for (let i = 0; i < rows.length; i += 700) await por('consumption_watch', 'import', { meter_id: m, rows: rows.slice(i, i + 700) }); await sind('consumption_watch', 'meter_save', { name: 'Medidor de luz do hall', kind: 'energia', measure: 'kWh', calibrated_until: DAY(200) }); return { medidor: m };
  });
}

const base = async (w) => { const r = (d) => w.act(w.sind, 'booking', 'resource_save', d).then((x) => x.id); const tag = crypto.randomUUID().slice(0, 6), salao = await r({ kind: 'espaco', name: `Salão ${tag}` }), quadra = await r({ kind: 'espaco', name: `Quadra ${tag}` }), elev = await r({ kind: 'elevador', name: `Elevador ${tag}` }); return { salao, quadra, elev, r, tag }; };
const only = (l, ok) => { if (!ok) throw new Error(l); };
// Disputas em conexões independentes (PostgreSQL real): lista de [nome, async (w) => {...}], w = condo() de stack-world.mjs.
export const DISPUTES = [
  ['S4: dois eventos pelo mesmo elevador, em ordens diferentes, reservam um só e nada pela metade', async (w) => {
    const b = await base(w); await w.act(w.sind, 'event_planner', 'spots_save', { source: 'novas', count: 3 });
    for (let i = 1; i <= 5; i++) {
      const go = (who, unit_id, resource_id) => w.act(who, 'event_planner', 'confirm', { kind: 'evento', title: `Festa ${i}`, resource_id, extras: [b.elev], vehicles: 2, unit_id, starts_at: at(i, 10), ends_at: at(i, 12), accept_rules: true });
      const r = await Promise.all([go(w.mor, w.u.a101, b.salao), go(w.mor2, w.u.b101, b.quadra), go(w.mor, w.u.a101, b.salao), go(w.mor2, w.u.b101, b.quadra)]); only(`rodada ${i}: ${r.map((x) => x.state)}`, r.filter((x) => x.state === 'confirmada').length === 1);
      const v = await w.view(w.sind, 'event_planner'), e = v.items.find((x) => x.title === `Festa ${i}`); only('partes', e.parts.length === 4 && v.items.filter((x) => x.title === `Festa ${i}`).length === 1);
    }
  }],
  ['S4: cancelar e reservar ao mesmo tempo não trava nem mistura eventos', async (w) => {
    const b = await base(w), day = 9, data = (title, resource_id, unit_id) => ({ kind: 'evento', title, resource_id, extras: [b.elev], unit_id, starts_at: at(day, 10), ends_at: at(day, 12), accept_rules: true }), a = await w.act(w.mor, 'event_planner', 'confirm', data('Antes', b.salao, w.u.a101));
    const r = await Promise.all([w.act(w.mor, 'event_planner', 'cancel', { id: a.id }), w.act(w.mor2, 'event_planner', 'confirm', data('Depois', b.quadra, w.u.b101))]); only('resultado', r[0].state === 'cancelada' && ['confirmada', 'conflito'].includes(r[1].state));
    const v = await w.view(w.sind, 'event_planner'); only('antigo encerrado', v.items.find((x) => x.id === a.id).parts.every((p) => p.state === 'cancelada')); if (r[1].state === 'confirmada') only('novo inteiro', v.items.find((x) => x.id === r[1].id).parts.every((p) => p.state === 'confirmada'));
  }],
  ['S6: gerar link em paralelo deixa um link ativo por carga', async (w) => {
    const b = await base(w), d = await b.r({ kind: 'doca', name: `Doca ${b.tag}` }), c = await w.act(w.sind, 'booking', 'book', { resource_id: d, title: 'Carga X', starts_at: at(1, 9), ends_at: at(1, 10) }), r = await Promise.all([w.por, w.por2, w.por, w.por2].map((who) => w.act(who, 'dock_queue', 'link', { id: c.id }))); only('segredos diferentes', new Set(r.map((x) => x.secret)).size === 4); only('um ativo', !!(await w.act(w.por, 'dock_queue', 'revoke', { id: c.id })).id); let left = true; try { await w.act(w.por, 'dock_queue', 'revoke', { id: c.id }); } catch { left = false; } only('sobrou link ativo', !left);
  }],
  ['X2: a mesma pergunta enviada quatro vezes abre uma dúvida', async (w) => { const r = await Promise.all([1, 2, 3, 4].map(() => w.act(w.mor, 'rules_assistant', 'ask', { question: 'Posso criar abelhas na cobertura?' }))); only('uma aberta', r.filter((x) => x.doubt === 'aberta').length === 1 && (await w.view(w.mor, 'rules_assistant')).doubts.length === 1); }],
  ['X5: importações simultâneas do mesmo período contam cada leitura uma vez e abrem um chamado', async (w) => {
    const m = (await w.act(w.sind, 'consumption_watch', 'meter_save', { name: `Medidor ${crypto.randomUUID().slice(0, 6)}`, kind: 'agua', measure: 'm3', calibrated_until: DAY(300) })).id, end = Math.floor(Date.now() / H) * H, rows = []; let v = 10; for (let i = 24 * 28; i >= 0; i--) { v += 1 + (i < 5 ? 5 : 0); rows.push({ at: new Date(end - i * H).toISOString(), value: v.toFixed(3), unit: 'm3' }); }
    const r = await Promise.all([w.por, w.por2, w.sind].map((who) => w.act(who, 'consumption_watch', 'import', { meter_id: m, rows }))); only('novas', r.reduce((a, x) => a + (x.counts.nova || 0), 0) === rows.length); const c = (await w.view(w.por, 'consumption_watch')).cases.filter((x) => x.meter_id === m); only(`casos ${c.length}`, c.length === 1);
  }],
];
