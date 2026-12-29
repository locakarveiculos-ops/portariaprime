// Entrega 75 · achados da revisão independente de consistência. Cada caso reproduz o defeito apontado e prova a correção.
import { world, item, denied, assert, uuid, parcels } from './ops-fixture.mjs';
const H = 36e5, iso = (t) => new Date(t).toISOString(), day = (n) => new Date(Date.now() - 3 * H + n * 24 * H).toISOString().slice(0, 10);

item(['S5', 'PP-31'], 'reserva aprovada que perde o pernoite volta para revisão; aceitar é recusado e encerrar corta os convites', async () => {
  const w = await world(), { act, view, uA, sindA, morA } = w; await act(sindA, 'lodging', 'rules_save', { allowed: true, needs_approval: false, max_guests: 4, max_nights: 20 });
  const D = (n, h) => `${day(n)}T${h}:00:00-03:00`, ev = (uid, a, b, seq = 0) => ({ uid, rid: '', seq, status: 'confirmado', all_day: false, start: a, end: b }), rev = async () => (await view(morA, 'calendar_review')).reviews.filter((r) => r.state === 'pendente');
  const c = await act(morA, 'calendar_review', 'import', { unit_id: uA, name: 'Agenda', events: [ev('r1', D(2, '14'), D(5, '12')), ev('r2', D(10, '14'), D(12, '12'))] }); await act(morA, 'calendar_review', 'accept', { id: (await rev()).find((r) => r.after.day_in === day(2)).id, guests: ['Hugo Hóspede'] });
  const s = await act(morA, 'calendar_review', 'import', { calendar_id: c.id, events: [ev('r1', D(2, '10'), D(2, '18'), 5), ev('r2', D(10, '10'), D(10, '18'), 5)], full: true }); assert.equal(s.reviews, 1, 'só a estadia vigente abre revisão');
  const [r] = await rev(); assert.equal(r.kind, 'horario'); assert.equal(r.no_night, true); await denied(act(morA, 'calendar_review', 'accept', { id: r.id }), /sem pernoite/); const e = await act(morA, 'calendar_review', 'cancel_stay', { id: r.id }); assert.equal(e.passes_revoked, 1); assert.equal((await view(morA, 'lodging')).items[0].state, 'cancelada'); assert.equal((await rev()).length, 0, 'sugestão antiga sem pernoite não pode mais ser aceita');
});
item(['X5', 'PP-39'], 'reimportar com desvio aberto ou sem histórico não vira notícia boa', async () => {
  const w = await world(), { act, sindA, porA } = w, end = Math.floor(Date.now() / H) * H, id = (await act(sindA, 'consumption_watch', 'meter_save', { name: 'Hidro', kind: 'agua', measure: 'm3', calibrated_until: '2030-01-01' })).id;
  const use = (t) => (new Date(t - 3 * H).getUTCHours() < 6 ? 0.2 : 1) + ((t / H) % 3) * 0.02, rows = []; let acc = 1000; for (let t = end - 30 * 24 * H; t <= end; t += H) { acc += use(t) + (t > end - 5 * H ? 3 : 0); rows.push({ at: iso(t), value: acc.toFixed(3), unit: 'm3' }); }
  const imp = (m, r) => act(porA, 'consumption_watch', 'import', { meter_id: m, rows: r }); let last; for (let i = 0; i < rows.length; i += 700) last = await imp(id, rows.slice(i, i + 700)); assert.equal(last.state, 'desvio'); assert.equal(last.open, true);
  const again = await imp(id, rows.slice(-20)); assert.equal(again.state, 'sem_novidade'); assert.equal(again.open, true, 'a tela mostra o desvio, não o verde');
  const two = (await act(sindA, 'consumption_watch', 'meter_save', { name: 'Novo', kind: 'agua', measure: 'm3', calibrated_until: '2030-01-01' })).id, n = await imp(two, rows.slice(-30)); assert.equal(n.state, 'sem_base'); assert.equal(n.open, false);
});
item(['A2', 'PP-21'], 'segundo pedido renova previsão e prazo, com teto de uma hora', async () => {
  const w = await world(), { db, uA, morA, act } = w, p = await parcels(w), a = await p.receive(uA), b = await p.receive(uA), t = Date.now() + 6e4, min = (x, from) => Math.round((Date.parse(x) - from) / 6e4); db.setNow(iso(t)); const one = await act(morA, 'pickup_eta', 'request', { packages: [a], minutes: 10 });
  const t2 = t + 19 * 6e4; db.setNow(iso(t2)); const r = await act(morA, 'pickup_eta', 'request', { packages: [b], minutes: 10 }); assert.equal(r.id, one.id); assert.equal(min(r.eta_at, t2), 10); assert.equal(min(r.expires_at, t2), 20);
  const t3 = t + 38 * 6e4; db.setNow(iso(t3)); await denied(act(morA, 'pickup_eta', 'request', { packages: [b], minutes: 30 }), /só vai até \d\d:\d\d/); const z = await act(morA, 'pickup_eta', 'request', { packages: [b], minutes: 20 }); assert.equal(min(z.expires_at, t), 60, 'nunca passa de uma hora');
});
item(['A1', 'PP-20'], 'protocolo emitido durante a leitura ganha versão nova quando as fotos terminam', async () => {
  const w = await world(), { db, A, porA, uA, act, view, tick } = w, b = await db.rpc(porA, 'batch_create', { p_tenant: A, p_courier: 'Carlos', p_carrier: 'Loja', p_received_by_name: 'José' }), items = [];
  for (let i = 1; i <= 3; i++) { const path = `${A}/batches/${b.id}/${String(i).padStart(32, '0')}.jpg`; await db.service("insert into storage.objects (bucket_id,name,owner) values ('tenant-private',$1,$2)", [path, porA]); items.push((await db.rpc(porA, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: String(i).padStart(64, 'c') })).id); }
  await db.rpc(porA, 'batch_submit', { p_batch: b.id }); const d = { batch_id: b.id, declared: 3, physical: 2 }, r = await act(porA, 'batch_receipt', 'issue', d); assert.equal(r.public.reading, 3); assert.equal((await tick()).tick_batch_receipt, 0, 'ainda lendo: não muda');
  await db.service('select public.batch_claim_items(40,$1::uuid)', [b.id]); for (const i of [0, 1]) await db.service("select public.batch_receive($1,$2,'Pessoa A','Loja','BRX1000001ZZ')", [items[i], uA]); await db.service("select public.batch_item_result($1,'review','not_found',null,null)", [items[2]]);
  assert.equal((await tick()).tick_batch_receipt, 1); const v = (await view(porA, 'batch_receipt', { batch_id: b.id })).receipt; assert.deepEqual([v.public.version, v.public.reading, v.public.repeated, v.public.review, v.declared, v.physical, v.state], [2, 0, 1, 1, 3, 2, 'divergente']); assert.deepEqual(v.versions.map((x) => x.outcome), ['leitura_concluida', 'emissao']); assert.equal((await tick()).tick_batch_receipt, 0, 'uma vez só');
});
item(['A5', 'PP-15'], 'resumo longo mostra os 40 encerramentos mais recentes, avisa quantos ficaram e traz o resto depois', async () => {
  const w = await world(), { db, A, porA, porA2, view, act } = w, sh = (u, f, a = {}) => db.rpc(u, `concierge_shift_${f}`, { p_tenant: A, ...a }), seen = (v) => Object.fromEntries(v.items.map((i) => [i.ref, i.stamp])), T = Date.now();
  await sh(porA, 'start'); const e0 = await sh(porA, 'end', { p_note: 'Turno.' }); await sh(porA2, 'start'); await act(porA2, 'shift_digest', 'ack', { id: e0.id, seen: {} });
  await db.sql("insert into ops_tasks (tenant_id, title, state, closed_at, closed_by, created_at) select $1, 'Tarefa ' || g, 'concluida', $3::timestamptz + make_interval(mins => 30 + g), $2, now() from generate_series(1, 55) g", [A, porA, iso(T)]);
  db.setNow(iso(T + 4 * H)); const e1 = await sh(porA2, 'end', { p_note: 'Turno dois.' }); await sh(porA, 'start'); const v = await view(porA, 'shift_digest'); assert.equal(v.items.length, 40); assert.equal(v.more, 15); assert.ok(v.items.some((i) => i.title === 'Tarefa 55') && !v.items.some((i) => i.title === 'Tarefa 1'), 'primeiro os mais recentes');
  const k = await act(porA, 'shift_digest', 'ack', { id: e1.id, seen: seen(v) }); assert.match(k.note, /15 fatos não estavam nesta tela/); db.setNow(iso(T + 4 * H + 6e4)); const n = await view(porA, 'shift_digest'); assert.equal(n.items.length, 15); assert.equal(n.more, 0);
});
item(['X1', 'PP-10'], 'comparação com a base cortada avisa e diz o total', async () => {
  const w = await world(), { db, A, uA, sindA } = w; await db.sql("insert into visitor_visits (tenant_id, unit_id, visitor_name, kind, method, checked_in_at, checked_out_at, authorized_by_name, idempotency_key) select $1,$2,'V'||g,'visita','manual', now() - make_interval(mins => g*10), now() - make_interval(mins => g*10) + interval '9 minutes','Interfone', gen_random_uuid()::text from generate_series(1,900) g", [A, uA]);
  const r = (await w.view(sindA, 'rule_simulator', { preview: { rule: 'stay', hours: 4 } })).result; assert.deepEqual([r.items, r.base, r.cut], [500, 900, true]); const f = (await w.view(sindA, 'rule_simulator', { preview: { rule: 'stay', hours: 4, source: 'ficticia' } })).result; assert.equal(f.cut, false);
});
item(['X2', 'PP-36'], 'pergunta cujo assunto principal não está no trecho vai para uma pessoa; o que está escrito continua respondido', async () => {
  const w = await world(), { act, sindA, morA, porA, db } = w; await act(sindA, 'documents', 'publish', { kind: 'regulamento', title: 'Regimento interno', body: `Regimento Interno
Art. 1º É proibido fumar nas áreas comuns fechadas.
Art. 2º O horário de silêncio é das 22h às 8h.
Art. 3º A piscina funciona das 8h às 21h. Menores de 10 anos só entram acompanhados.
Art. 4º O salão de festas comporta 40 pessoas e deve ser reservado com 7 dias de antecedência.
Art. 5º Mudanças ocorrem de segunda a sexta, das 9h às 17h, com agendamento.
Art. 6º Cada unidade tem direito a uma vaga de garagem. É proibido lavar carro na garagem.
Art. 7º O lixo deve ser levado à lixeira do subsolo até as 20h.
Art. 8º Animais circulam pelo elevador de serviço, com guia.
Art. 9º Obras são permitidas das 9h às 17h, de segunda a sexta.
Art. 10. A academia funciona das 6h às 23h, para moradores.` });
  const ask = async (q) => { await db.sql("update e75_rule_asks set at = at - interval '5 minutes'"); const r = await act(sindA, 'rules_assistant', 'ask', { question: q }); return [r.state, (r.secret.sources || []).map((s) => s.excerpt).join(' ')]; };
  for (const q of ['Quanto custa o salão de festas?', 'Posso alugar minha vaga?', 'Tem wifi na piscina?', 'Quem paga o conserto da obra?', 'Posso carregar carro elétrico na garagem?', 'Posso levar bebida para o salão de festas?']) assert.equal((await ask(q))[0], 'sem_fonte', q);
  for (const [q, re] of [['Até que horas posso usar a piscina?', /8h às 21h/], ['Que horas fecha a academia?', /6h às 23h/], ['Quantas pessoas cabem no salão de festas?', /40 pessoas/], ['Posso lavar carro na garagem?', /proibido lavar carro/], ['Onde deixo o lixo?', /lixeira do subsolo/], ['Qual o horário de silêncio?', /22h às 8h/], ['Posso fazer barulho à noite?', /silêncio/], ['Quando posso fazer mudança?', /Mudanças ocorrem/]]) { const [s, t] = await ask(q); assert.equal(s, 'respondida', q); assert.match(t, re, q); }
});
item(['PP-05', 'PP-49', 'E1'], 'pop-up da Análise e da Central: total e casos saem do mesmo conjunto do cartão, com os filtros da tela', async () => {
  const w = await world(), { db, A, uA, uA2, sindA, morA, porA } = w, at = (h) => iso(Date.now() + h * H), det = (card, args = {}) => db.rpc(sindA, 'painel_detalhe', { p_tenant: A, p_card: card, p_args: args });
  await db.sql(`insert into packages (tenant_id, unit_id, carrier, status, received_at, picked_up_at, picked_up_by_name, pickup_method, resolved_at, resolution_reason, idempotency_key, received_by) select $1::uuid, case g % 2 when 0 then $2::uuid else $3::uuid end, case g % 3 when 0 then 'Correios' else 'Loja' end, case when g % 5 = 0 then 'DEVOLVIDA' when g % 2 = 0 then 'RETIRADA' else 'RECEBIDA' end, now() - make_interval(hours => g * 11), case when g % 5 <> 0 and g % 2 = 0 then now() - make_interval(hours => g * 11) + make_interval(hours => 3 + g) end, case when g % 5 <> 0 and g % 2 = 0 then 'Morador' end, case when g % 5 <> 0 and g % 2 = 0 then 'qr' end, case when g % 5 = 0 then now() end, case when g % 5 = 0 then 'Devolvida no ensaio' end, gen_random_uuid()::text, $4::uuid from generate_series(1, 40) g`, [A, uA, uA2, porA]).catch(async (e) => { throw new Error(e.message + ' ' + (e.detail || '')); });
  const to = day(0), from = day(-9), sum = (d, k) => (d.groups.find((g) => g.key === k)?.rows || []).reduce((s, r) => s + r.n, 0);
  for (const filters of [{}, { carrier: 'Correios' }, { unit: uA }, { status: 'PENDENTES' }]) {
    const d = await db.rpc(sindA, 'dashboard_executive', { p_tenant: A, p_from: from, p_to: to, p_filters: filters });
    for (const [card, want] of [['a_received', d.received.value], ['a_rate', d.cohort.received], ['a_delivered', d.delivered.value], ['a_time', d.pickup_time.n], ['a_48h', d.pickup_time.n], ['a_units', d.units_moved.value]]) { const r = await det(card, { from, to, filters }); assert.equal(r.total, want, `${card} ${JSON.stringify(filters)}`); if (card !== 'a_units') assert.equal(sum(r, 'cause'), want, `${card}: causas somam o total`); assert.equal(r.items.length, Math.min(12, want)); }
    const rate = await det('a_rate', { from, to, filters }); assert.equal(rate.groups[0].rows.find((r) => r.k === 'retirada')?.n || 0, d.cohort.picked); const fast = (await det('a_48h', { from, to, filters })).groups[0].rows.filter((r) => r.k !== 'mais_de_48h').reduce((s, r) => s + r.n, 0); if (d.delivered.value) assert.equal(Number((fast / d.delivered.value).toFixed(3)), Number(d.efficiency.within_48h));
  }
  await denied(det('a_rate', { from: 'x', to }), /Período inválido/); await denied(det('a_rate', { from: '2020-01-01', to }), /Período inválido/); await denied(db.rpc(morA, 'painel_detalhe', { p_tenant: A, p_card: 'a_rate', p_args: { from, to } }), /administração/);
  const mk = (n, x = {}) => db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: n, p_kind: 'visita', p_valid_until: at(5), p_max_uses: 1, ...x }); await mk('Hoje'); const r = await mk('Revogado'); await db.rpc(morA, 'visitor_pass_revoke', { p_tenant: A, p_pass: r.id }); await mk('Daqui a dias', { p_valid_from: at(72), p_valid_until: at(76) }); await mk('Mais tarde', { p_valid_from: at(6), p_valid_until: at(9) });
  const o = await db.rpc(sindA, 'concierge_overview', { p_tenant: A }), e = await det('expected'); assert.equal(e.total, o.visitors.expected_today); assert.equal(e.total, 2); assert.deepEqual(e.items.map((i) => i.cause), ['valido_agora', 'proximas_horas']);
});
item(['S7', 'PP-24'], 'contingência longa continua chamando a escala, uma vez por hora', async () => {
  const w = await world(), { db, act, sindA, morA, tick, A } = w, T = Date.now(); await act(sindA, 'unattended', 'plan_save', { fallback_phone: '1140000000', local_instructions: 'Quadro.', parcel_instructions: 'Hall.', accessible_instructions: 'Braile.', human_hours: 'Das 6h às 22h', step_seconds: 60 }).catch(() => {});
  const h = await act(morA, 'assisted_help', 'ask', { need: 'acesso' }), told = async () => (await w.one("select count(*)::int n from notifications where tenant_id=$1 and title='Pedido de ajuda aberto'", [A])).n; let m = 1; const go = async (until) => { for (; m <= until; m++) { db.setNow(iso(T + m * 6e4)); await tick(); } };
  await go(75); const a = await told(); await go(150); assert.ok(await told() > a, 'depois da primeira hora ainda chama'); assert.equal((await w.one('select state from e75_help_requests where id=$1', [h.id])).state, 'contingencia');
});
