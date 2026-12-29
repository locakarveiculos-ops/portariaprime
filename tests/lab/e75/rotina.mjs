// Cenário fictício de A5, A6, S1 e S7. ctx = o mesmo de seedOps (act, recent, u, p, emails, parcels, camera).
import assert from 'node:assert/strict';

const MIN = 60e3, H = 3600e3, D = 24 * H, iso = (t) => new Date(t).toISOString();
/** Histórico fictício de 8 semanas: chegam volumes às 10h e saem 24 h depois; quinta e sexta recebem mais; a rotina cresce a cada semana.
 *  Grava direto, sem gatilho: só para banco descartável em memória. */
export async function history(db, { tenant, unit, loc, shelf, by, weeks = 8 }) {
  const base = Date.parse(`${iso(Date.now() - 3 * H).slice(0, 10)}T00:00:00-03:00`), rows = [];
  for (let d = weeks * 7 + 1; d >= 0; d--) {
    const day = base - d * D, dow = new Date(day).getUTCDay(), count = ([4, 5].includes(dow) ? 9 : 3) + Math.max(0, weeks - Math.ceil(d / 7));
    for (let i = 0; i < count; i++) { const at = day + 10 * H + i * MIN, out = at + D, gone = out < Date.now(); if (at > Date.now()) continue; rows.push({ status: gone ? 'RETIRADA' : 'ARMAZENADA', received_at: iso(at), picked_up_at: gone ? iso(out) : null, picked_up_by_name: gone ? 'Morador Fictício' : null, pickup_method: gone ? 'manual' : null, manual_reason: gone ? 'Histórico fictício de ensaio' : null }); }
  }
  await db.sql('set session_replication_role = replica');
  await db.sql(`insert into packages (tenant_id, unit_id, concierge_location_id, storage_location_id, received_by, delivered_by, idempotency_key, status, received_at, picked_up_at, picked_up_by_name, pickup_method, manual_reason)
    select $1, $2, $3, $4, $5, $5, 'hist-' || gen_random_uuid(), x.status, x.received_at, x.picked_up_at, x.picked_up_by_name, x.pickup_method, x.manual_reason from jsonb_to_recordset($6::jsonb) x(status text, received_at timestamptz, picked_up_at timestamptz, picked_up_by_name text, pickup_method text, manual_reason text)`, [tenant, unit, loc, shelf, by, JSON.stringify(rows)]);
  await db.sql('set session_replication_role = default');
}
const seen = (v) => Object.fromEntries(v.items.map((i) => [i.ref, i.stamp]));

export async function seed(ctx, step) {
  const { act, u, p, db } = ctx, tenant = db && (await db.sql('select tenant_id from units where id = $1', [u.a101]))[0].tenant_id;
  await step('ajuda_humana', async () => {
    await act('sind', 'assisted_help', 'settings_save', { place: 'Guarita Norte, ao lado do portão social', print_note: 'Se preferir, aperte o botão azul do interfone.' });
    await act('mor', 'assisted_help', 'ask', { need: 'retirada', unit_id: u.a101 });
    const b = await act('por', 'assisted_help', 'ask', { need: 'informacao', channel: 'balcao', person: 'Lúcia Ferreira', unit_id: u.b101, detail: 'Não usa celular e quer saber do elevador.' }); await act('por', 'assisted_help', 'take', { id: b.id, minutes: 10 }); return { balcao: b.id };
  });
  await step('meu_dia', async () => {
    await act('sind', 'documents', 'publish', { kind: 'comunicado', title: 'Regras da piscina', body: 'Exame médico em dia e uso de touca. Horário das 8h às 22h.', needs_ack: true, valid_until: iso(Date.now() + 5 * D) });
    const q = (await act('sind', 'booking', 'resource_save', { kind: 'espaco', name: 'Quadra' })).id; await act('mor', 'booking', 'book', { resource_id: q, unit_id: u.a101, title: 'Treino', starts_at: iso(Date.now() + 30 * MIN), ends_at: iso(Date.now() + 90 * MIN) });
    const r = await act('mor', 'requests', 'open', { unit_id: u.a101, title: 'Controle do portão falhando', category: 'acesso', severity: 'baixa' }); await act('por', 'cases', 'close', { id: r.id, resolution: 'Bateria do controle trocada no balcão.' });
  });
  if (!db) return;
  await step('resumo_turno', async () => {
    const shift = (who, fn, args = {}) => db.rpc(p[who], `concierge_shift_${fn}`, { p_tenant: tenant, ...args }), view = () => db.rpc(p.por2, 'ops_view', { p_tenant: tenant, p_area: 'shift_digest', p_args: {} });
    await shift('por', 'start'); const h = await shift('por', 'end', { p_note: 'Visitante da B 101 ainda no condomínio.' }); await shift('por2', 'start'); await act('por2', 'shift_digest', 'ack', { id: h.id, seen: seen(await view()) });
    const c = await act('por2', 'cases', 'open', { title: 'Lâmpada queimada no hall', category: 'manutencao', severity: 'baixa' }); await act('por2', 'cases', 'accept', { id: c.id }); await act('por2', 'cases', 'close', { id: c.id, resolution: 'Lâmpada trocada pelo zelador.' });
    await act('por2', 'cases', 'open', { title: 'Portão de serviço com ruído', category: 'manutencao', severity: 'alta' }); const g = (await view()).items.find((i) => /Vidro do hall/.test(i.title)); if (g) await act('por2', 'shift_digest', 'assign', { ref: g.ref, user_id: p.sind });
    await shift('por2', 'end', { p_note: 'Fornecedor do portão chega amanhã cedo.' }); await shift('por', 'start');
  });
  await step('previsao', async () => {
    const loc = (await db.sql("insert into concierge_locations (tenant_id, name) values ($1, 'Guarita Sul') returning id", [tenant]))[0].id, shelf = async (code, capacity, k) => (await db.sql('insert into storage_locations (tenant_id, concierge_location_id, code, capacity, is_contingency) values ($1,$2,$3,$4,$5) returning id', [tenant, loc, code, capacity, k]))[0].id;
    const s = await shelf('Estante S1', 14, false); await shelf('Reserva', 20, true); await history(db, { tenant, unit: u.a102, loc, shelf: s, by: p.por });
  });
}
// Disputas em conexões independentes (PostgreSQL real): lista de [nome, async (w) => {...}], w = condo() de stack-world.mjs.
const settle = async (calls) => { const r = await Promise.allSettled(calls.map((f) => f())); return { ok: r.filter((x) => x.status === 'fulfilled').map((x) => x.value), no: r.filter((x) => x.status === 'rejected').map((x) => x.reason.message) }; };
const turn = async (w, from, to) => { const s = (who, fn, a = {}) => who.rpc(`concierge_shift_${fn}`, { p_tenant: w.T, ...a }); await s(from, 'start'); const e = await s(from, 'end', { p_note: 'Passagem de ensaio.' }); await s(to, 'start'); return e.id; };
export const DISPUTES = [
  ['S7 · dois porteiros assumem o mesmo pedido: um atende', async (w) => {
    for (let i = 0; i < 5; i++) {
      const a = await w.act(w.por, 'assisted_help', 'ask', { need: 'outro', person: `Pessoa ${i}` }), r = await settle([w.por, w.por2, w.por, w.por2].map((by) => () => w.act(by, 'assisted_help', 'take', { id: a.id })));
      assert.equal(r.ok.length, 1, r.no.join(' | ')); for (const m of r.no) assert.match(m, /Já assumido/); const mine = (await w.view(w.por, 'assisted_help')).items.find((x) => x.id === a.id); await w.act(mine.mine ? w.por : w.por2, 'assisted_help', 'finish', { id: a.id, outcome: 'Orientada no balcão' });
    }
  }],
  ['S7 · quatro toques do mesmo morador em aparelhos diferentes: um protocolo', async (w) => {
    const r = await settle([1, 2, 3, 4].map(() => () => w.act(w.mor, 'assisted_help', 'ask', { need: 'retirada', unit_id: w.u.a101 }))); assert.equal(r.no.length, 0, r.no.join(' | ')); assert.equal(new Set(r.ok.map((x) => x.id)).size, 1); await w.act(w.mor, 'assisted_help', 'cancel', { id: r.ok[0].id });
  }],
  ['A5 · dois aceites da mesma passagem: um vale', async (w) => {
    const id = await turn(w, w.por, w.por2), v = await w.view(w.por2, 'shift_digest'), r = await settle([w.por2, w.por, w.por2, w.por].map((by) => () => w.act(by, 'shift_digest', 'ack', { id, seen: seen(v) }))); assert.equal(r.no.length, 0, r.no.join(' | ')); assert.equal(r.ok.filter((x) => !x.repeated).length, 1);
  }],
  ['A5 · fatos gravados por outras conexões durante o aceite voltam no próximo resumo', async (w) => {
    for (let i = 0; i < 5; i++) {
      const id = await turn(w, w.por, w.por2), v = await w.view(w.por2, 'shift_digest'), r = await settle([() => w.act(w.por2, 'shift_digest', 'ack', { id, seen: seen(v) }), ...[1, 2, 3].map((n) => () => w.act(w.por, 'cases', 'open', { title: `Durante o aceite ${i}.${n}`, category: 'outro', severity: 'baixa' }))]); assert.equal(r.no.length, 0, r.no.join(' | '));
      const next = await w.view(w.por2, 'shift_digest'); for (const c of r.ok.slice(1)) assert.equal(next.items.find((x) => x.ref === `case:${c.id}`)?.change, 'novo', 'nenhum fato se perde');
    }
  }],
];
