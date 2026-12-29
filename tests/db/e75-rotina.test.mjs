// Entrega 75 · A5 resumo do turno, A6 meu dia, S1 previsão de lotação e S7 ajuda com retorno humano.
import { createHash } from 'node:crypto';
import { world, item, denied, assert, uuid, parcels } from './ops-fixture.mjs';
import { history } from '../lab/e75/rotina.mjs';

const MIN = 60e3, H = 3600e3, D = 24 * H, iso = (t) => new Date(t).toISOString();
/** Retira uma trava só nesta base descartável, para provar que o teste acusa a falta dela. */
async function without(w, fn, needle, replacement) {
  const [{ src }] = await w.db.sql('select pg_get_functiondef($1::regprocedure) src', [fn]);
  assert.equal(src.split(needle).length, 2, `trecho da trava não encontrado em ${fn}`);
  await w.db.sql(src.replace(needle, () => replacement));
}
const row = (v, ref) => v.items.find((i) => i.ref === ref);
const seen = (v) => Object.fromEntries(v.items.map((i) => [i.ref, i.stamp]));
const shift = (w, uid, fn, args = {}) => w.db.rpc(uid, `concierge_shift_${fn}`, { p_tenant: w.A, ...args });
/** Passagem completa: encerra, a outra pessoa assume e devolve o turno que espera aceite. */
async function handover(w, from, to) { const e = await shift(w, from, 'end', { p_note: 'Turno sem novidade grave.' }); await shift(w, to, 'start'); return e.id; }
const inside = async (w, name, post = null) => (await w.one("insert into visitor_visits (tenant_id, unit_id, visitor_name, kind, method, checked_in_at, authorized_by_name, idempotency_key, post_in) values ($1,$2,$3,'visita','manual',now() - interval '3 hours','Interfone',$4,$5) returning id", [w.A, w.uA, name, uuid(), post])).id;

// ------------------------------------------------------------------ A5
item(['A5', 'PP-14', 'PP-15', 'PP-16'], 'resumo por regra desde o último aceite: mesma entrada, mesmo resultado; pendência antiga continua; troca de responsável não apaga nem duplica; link revalidado', async () => {
  const w = await world(); const { db, A, B, sindA, sindB, porA, porA2, morA, view, act } = w;
  await shift(w, porA, 'start');
  const old = await act(porA, 'cases', 'open', { title: 'Vazamento na garagem', category: 'manutencao', severity: 'media' }), ref = `case:${old.id}`;
  await db.sql("update incidents set created_at = now() - interval '2 days' where id = $1", [old.id]);
  const vref = `visit:${await inside(w, 'Nina Visitante')}`;
  const first = await view(porA, 'shift_digest'); assert.equal(first.since, null); assert.equal(row(first, ref).change, 'segue'); assert.equal(row(first, ref).area, 'ocorrencias');
  const v0 = row(first, vref); assert.equal(v0.unowned, true, 'sem dono fica destacado'); assert.equal(v0.owner, null); assert.equal(first.counts.unowned, first.items.filter((i) => i.unowned).length);
  const plain = (v) => JSON.stringify(v.items.map(({ late, ...x }) => x)); assert.equal(plain(await view(porA, 'shift_digest')), plain(first), 'mesmos fatos, mesmo resumo');
  assert.equal(plain(await view(porA2, 'shift_digest')), plain(first), 'não depende de quem lê');

  // Aceite pelo caminho existente: um só, com a fotografia do que estava na tela.
  const h1 = await handover(w, porA, porA2), v1 = await view(porA2, 'shift_digest'); assert.equal(v1.last.id, h1); assert.equal(v1.last.received_at, null);
  await denied(act(porA2, 'shift_digest', 'ack', { id: h1 }), /Abra o resumo/); await denied(act(porA2, 'shift_digest', 'ack', { id: h1, seen: { 'case:x': '1' } }), /inválido/);
  const ack = await act(porA2, 'shift_digest', 'ack', { id: h1, seen: seen(v1) }); assert.deepEqual([ack.state, ack.arrived], ['lida', 0]);
  assert.equal((await w.one('select received_by from concierge_shifts where id=$1', [h1])).received_by, porA2, 'é o aceite do plantão existente');
  const again = await act(porA, 'shift_digest', 'ack', { id: h1, seen: {} }); assert.equal(again.repeated, true); assert.equal((await w.one('select count(*)::int n from e75_shift_reads')).n, 1, 'um aceite por passagem');
  assert.doesNotMatch((await w.one('select seen::text t from e75_shift_reads')).t, /Nina|Vazamento/, 'a fotografia não guarda nome nem título');

  // Depois do aceite: antiga continua, mudança de estado e de responsável aparecem, encerrada sai com o resultado.
  const v2 = await view(porA2, 'shift_digest'); assert(v2.since); assert.equal(row(v2, ref).change, 'segue', 'pendência antiga não resolvida continua');
  await act(porA2, 'shift_digest', 'assign', { ref, user_id: porA }); let v3 = await view(porA2, 'shift_digest');
  assert.equal(v3.items.filter((i) => i.ref === ref).length, 1); assert.equal(row(v3, ref).change, 'responsavel'); assert.equal(row(v3, ref).owner, 'pa');
  assert.equal((await w.one('select count(*)::int n from incidents where tenant_id=$1', [A])).n, 1, 'nenhum segundo chamado'); assert.equal((await w.one('select count(*)::int n from shift_owners')).n, 1);
  await act(porA2, 'shift_digest', 'assign', { ref: vref, user_id: porA2 }); v3 = await view(porA2, 'shift_digest'); assert.equal(row(v3, vref).unowned, false); assert.equal(v3.items.length, v2.items.length);
  await act(porA, 'cases', 'accept', { id: old.id }); v3 = await view(porA2, 'shift_digest'); assert.deepEqual([row(v3, ref).change, row(v3, ref).from, row(v3, ref).state], ['mudou', 'aberta', 'em_atendimento']);
  await act(porA, 'cases', 'close', { id: old.id, resolution: 'Registro trocado pelo zelador' }); v3 = await view(porA2, 'shift_digest'); assert.deepEqual([row(v3, ref).change, row(v3, ref).open, row(v3, ref).state], ['encerrado', false, 'encerrada']);
  // Alerta que virou ocorrência é um fato só.
  const { id: al } = await w.one("select app.ops_raise($1,'teste.alerta','urgente','Portão aberto',null,null,'t:1') id", [A]); await act(porA, 'alerts', 'to_incident', { id: al });
  v3 = await view(porA, 'shift_digest'); assert.equal(v3.items.filter((i) => /Portão aberto/.test(i.title)).length, 1); assert.equal(v3.items.find((i) => /Portão aberto/.test(i.title)).change, 'novo');

  // Abrir a origem confere de novo papel, módulo e condomínio.
  assert.equal((await view(porA, 'shift_digest', { ref })).record.text, 'Registro trocado pelo zelador');
  await denied(view(morA, 'shift_digest')); await denied(view(morA, 'shift_digest', { ref })); await denied(view(sindB, 'shift_digest', { ref }, B), /não contratado/);
  for (const m of ['shift_digest', 'portaria_plus', 'concierge']) await w.setModule(B, m, true);
  await denied(view(sindB, 'shift_digest', { ref }, B), /não encontrado/); assert.deepEqual((await view(sindB, 'shift_digest', {}, B)).items, []);
  const m = await w.one('select id from tenant_memberships where tenant_id=$1 and user_id=$2', [A, porA]); await db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'incident', p_paused: false, p_member: m.id, p_deny: true });
  await denied(view(porA, 'shift_digest', { ref }), /contratado/); assert.equal((await view(porA2, 'shift_digest', { ref })).record.state, 'encerrada');
  await w.setModule(A, 'shift_digest', false); await denied(view(porA, 'shift_digest'), /não contratado/); assert(await view(porA2, 'handover'), 'plantão existente segue sem o resumo');
});

item(['A5', 'PP-14'], 'evento durante o aceite fica no próximo resumo, aceite pela tela antiga também fotografa, troca de posto não esconde nada, repetição após perda de conexão', async () => {
  const w = await world(); const { db, A, sindA, porA, porA2, view, act } = w;
  const north = (await act(sindA, 'sites', 'post_save', { name: 'Guarita Norte' })).id, south = (await act(sindA, 'sites', 'post_save', { name: 'Guarita Sul' })).id;
  await db.sql('alter table visitor_visits disable trigger visitor_visits_route'); const a = await inside(w, 'Ana Norte', north), b = await inside(w, 'Beto Sul', south);
  await shift(w, porA, 'start'); await act(porA2, 'sites', 'my_post', { post_id: north }); let v = await view(porA2, 'shift_digest');
  assert.equal(v.post, 'Guarita Norte'); assert.deepEqual([row(v, `visit:${a}`).here, row(v, `visit:${b}`).here, row(v, `visit:${b}`).post], [true, false, 'Guarita Sul']);
  await act(porA2, 'sites', 'my_post', { post_id: south }); const moved = await view(porA2, 'shift_digest'); assert.deepEqual(moved.items.map((i) => i.ref).sort(), v.items.map((i) => i.ref).sort(), 'trocar de posto não some com pendência'); assert.equal(row(moved, `visit:${b}`).here, true);

  // A pessoa abre o resumo; enquanto lê, outra registra uma ocorrência; o aceite avisa e o fato volta como novo.
  const h1 = await handover(w, porA, porA2), screen = await view(porA2, 'shift_digest'); const late = await act(porA, 'cases', 'open', { title: 'Vidro quebrado no hall', category: 'seguranca', severity: 'alta' }), lref = `case:${late.id}`;
  const request = uuid(), sent = { id: h1, seen: seen(screen) }, ack = await act(porA2, 'shift_digest', 'ack', sent, { request }); assert.equal(ack.arrived, 1); assert.match(ack.note, /próximo resumo/);
  const replay = await act(porA2, 'shift_digest', 'ack', sent, { request }); assert.equal(replay.replayed, true, 'conexão caiu na resposta: repetir devolve o mesmo aceite'); assert.equal(replay.arrived, 1);
  assert.equal((await w.one("select count(*)::int n from audit_logs where action='concierge.handover_received'")).n, 1);
  v = await view(porA2, 'shift_digest'); assert.equal(row(v, lref).change, 'novo'); assert.equal(row(v, `visit:${a}`).change, 'segue');
  // Mudou de estado depois de lido: vale o estado que estava na tela.
  const h2 = await handover(w, porA2, porA), s2 = await view(porA, 'shift_digest'); await act(porA2, 'cases', 'accept', { id: late.id }); assert.equal((await act(porA, 'shift_digest', 'ack', { id: h2, seen: seen(s2) })).arrived, 1);
  v = await view(porA, 'shift_digest'); assert.deepEqual([row(v, lref).change, row(v, lref).from], ['mudou', 'aberta']);
  await act(porA2, 'cases', 'close', { id: late.id, resolution: 'Vidro isolado e fornecedor avisado' }); const h3 = await handover(w, porA, porA2), s3 = await view(porA2, 'shift_digest'); assert.equal(row(s3, lref).change, 'encerrado');
  assert.equal((await act(porA2, 'shift_digest', 'ack', { id: h3, seen: seen(s3) })).arrived, 0); assert.equal(row(await view(porA2, 'shift_digest'), lref), undefined, 'encerrado e lido não volta');
  const h4 = await handover(w, porA2, porA), s4 = await view(porA, 'shift_digest'); assert.equal((await act(porA, 'shift_digest', 'ack', { id: h4, seen: seen(s4) })).arrived, 0); assert.equal(row(await view(porA, 'shift_digest'), lref), undefined, 'nem no aceite seguinte');
  // Aceite pela tela de passagem da entrega 51: fotografa sozinho e trata como novo o que acabou de chegar.
  const h5 = await handover(w, porA, porA2), fresh = await act(porA, 'cases', 'open', { title: 'Lâmpada do portão', category: 'manutencao' }); await act(porA2, 'handover', 'ack', { id: h5 }); v = await view(porA2, 'shift_digest');
  assert.equal((await w.one('select via from e75_shift_reads where shift_id=$1', [h5])).via, 'passagem'); assert.equal(row(v, `case:${fresh.id}`).change, 'novo'); assert.equal(row(v, `visit:${a}`).change, 'segue');
  const m = (await view(sindA, 'shift_digest')).metrics; assert.equal(m.reads, 5); assert.equal(Number(m.arrived), 2); assert(Number(m.unowned) >= 8); assert.equal((await view(porA2, 'shift_digest')).metrics, undefined);
  // Desligado: a tela antiga aceita normalmente e nada é gravado.
  await w.setModule(A, 'shift_digest', false); const h6 = await handover(w, porA2, porA); await act(porA, 'handover', 'ack', { id: h6 }); assert.equal((await w.one('select count(*)::int n from e75_shift_reads')).n, 5); await w.setModule(A, 'shift_digest', true);
  // Prova vermelha: sem restringir ao que estava na tela, o fato do meio do aceite sumiria.
  const h7 = await handover(w, porA, porA2), s7 = await view(porA2, 'shift_digest'); const lost = await act(porA, 'cases', 'open', { title: 'Porta do depósito aberta', category: 'seguranca' });
  await without(w, 'app.shift_digest_do(uuid,text,jsonb,uuid)', 'from jsonb_each_text(shown) where app.digest_origin', "from (select x->>'ref' as key, x->>'stamp' as value from jsonb_array_elements(app.digest_facts(p_tenant, null, null)) x) z where app.digest_origin");
  await act(porA2, 'shift_digest', 'ack', { id: h7, seen: seen(s7) }); assert.equal(row(await view(porA2, 'shift_digest'), `case:${lost.id}`).change, 'segue', 'sem a trava o fato passaria por já lido');
});

// ------------------------------------------------------------------ A6
item(['A6', 'PP-07', 'PP-12', 'PP-36', 'PP-37'], 'meu dia reúne só módulos ligados e vínculo vigente; vencido não autoriza; resolvido em outro aparelho sai; várias unidades, ex-morador e pausa', async () => {
  const w = await world(); const { db, A, B, uA, uA2, uA3, sindA, sindB, porA, morA, morA2, view, act } = w; const p = await parcels(w);
  await db.sql('insert into unit_memberships (tenant_id, unit_id, user_id) values ($1,$2,$3)', [A, uA3, morA]);
  const day = async (args = {}, who = morA) => (await view(who, 'my_day', args)).items, of = (l, s) => l.filter((i) => i.source === s);
  assert.deepEqual(await day(), []);
  // Volumes chegam no relógio real; o resto do cenário corre a partir do meio-dia de amanhã, para "hoje" não depender da hora do ensaio.
  await p.receive(uA); await p.receive(uA); const held = await p.receive(uA3); await db.sql("update packages set resident_release_at = now() + interval '9 days' where id = $1", [held]);
  const t0 = Date.parse(iso(Date.now() - 3 * H + D).slice(0, 10) + 'T12:00:00-03:00'), at = (m) => db.setNow(iso(t0 + m * MIN)); at(0);
  const ask = (unit_id, visitor_name, extra = {}) => act(porA, 'visit_desk', 'request', { unit_id, visitor_name, kind: 'visita', ...extra });
  const v1 = await ask(uA, 'Carlos Dias'), v2 = await ask(uA3, 'Rosa Lima'); await ask(uA2, 'De Outra Unidade');
  const doc = await act(sindA, 'documents', 'publish', { kind: 'regulamento', title: 'Regulamento interno', body: 'Silêncio das 22h às 8h.', needs_ack: true, valid_until: iso(t0 + 2 * D) });
  const room = await act(sindA, 'booking', 'resource_save', { kind: 'espaco', name: 'Salão' }), book = (title, h) => act(morA, 'booking', 'book', { resource_id: room.id, unit_id: uA, title, starts_at: iso(t0 + h * H), ends_at: iso(t0 + (h + 2) * H) }); await book('Aniversário', 3); await book('Outro dia', 48);
  const poll = await act(sindA, 'assembly', 'create', { kind: 'enquete', title: 'Cor da fachada', opens_at: iso(t0 - H), closes_at: iso(t0 + D), questions: [{ question: 'Tons claros?' }] }); await act(sindA, 'assembly', 'call', { id: poll.id });

  let l = await day(); assert.deepEqual(of(l, 'visita').map((i) => [i.title, i.state]).sort(), [['Autorizar Carlos Dias?', 'decidir'], ['Autorizar Rosa Lima?', 'decidir']]); assert(of(l, 'visita').every((i) => i.due_at && i.go === 'areas?a=autorizar-visitas' && !i.can_dismiss));
  assert.deepEqual(of(l, 'encomenda').map((i) => [i.n, i.go]), [[2, 'inicio']], 'volume ainda não liberado não aparece'); assert.equal(of(l, 'documento')[0].state, 'decidir'); assert.equal(of(l, 'assembleia').length, 2, 'uma por unidade'); assert.deepEqual(of(l, 'reserva').map((i) => i.title), ['Salão: Aniversário'], 'só a atividade de hoje');
  assert.equal(l[0].state, 'decidir'); assert.equal(l[0].source, 'visita', 'o prazo mais curto vem primeiro'); assert.doesNotMatch(JSON.stringify(l), /De Outra Unidade/);
  // Unidade escolhida, unidade alheia, outra conta e outro condomínio.
  assert.deepEqual(of(await day({ unit_id: uA3 }), 'visita').map((i) => i.title), ['Autorizar Rosa Lima?']); await denied(day({ unit_id: uA2 }), /não está mais/); assert.deepEqual(of(await day({}, morA2), 'visita').map((i) => i.title), ['Autorizar De Outra Unidade?']);
  await denied(view(morA, 'my_day', {}, B)); await denied(view(sindB, 'my_day', {}, B), /não contratado/); assert.deepEqual(await day({}, porA), [], 'equipe não tem dia de morador');
  // Resolvido em outro aparelho sai da lista na consulta seguinte.
  await act(morA, 'visit_approval', 'approve', { id: v1.id }); await act(morA, 'documents', 'accept', { id: doc.id }); l = await day(); assert.equal(of(l, 'visita').length, 1); assert.equal(of(l, 'documento').length, 0);
  const q = (await view(morA, 'assembly')).items[0].questions[0].id; await act(morA, 'assembly', 'vote', { id: poll.id, item_id: q, unit_id: uA, choice: 1 }); assert.equal(of(await day(), 'assembleia').length, 1);
  await denied(act(morA, 'my_day', 'dismiss', { ref: `visit:${v2.id}` }), /depende da sua resposta/);
  // Vencido aparece como vencido e continua sem autorizar.
  at(10); l = await day(); const x = of(l, 'visita')[0]; assert.equal(x.state, 'vencido'); assert.match(x.detail, /não foi autorizada/); await denied(act(morA, 'visit_approval', 'approve', { id: v2.id }), /venceu/); await denied(act(porA, 'visit_desk', 'enter', { id: v2.id }), /vencido/);
  assert.equal((await act(morA, 'my_day', 'dismiss', { ref: x.ref })).state, 'visto'); assert.equal(of(await day(), 'visita').length, 0); assert.equal((await act(morA, 'my_day', 'dismiss', { ref: x.ref })).state, 'fora_da_lista'); assert.equal((await w.one('select state from visit_requests where id=$1', [v2.id])).state, 'pendente', 'marcar como visto não decide nada'); assert.equal((await w.one('select count(*)::int n from visitor_visits')).n, 0);
  at(2 * 1440); l = await day(); assert.equal(of(l, 'assembleia')[0].state, 'vencido', 'convocação vencida'); await denied(act(morA, 'assembly', 'vote', { id: poll.id, item_id: q, unit_id: uA3, choice: 1 }), /não está aberta/); at(11);
  // Contestação respondida avisa uma vez e some quando a pessoa marca como visto, em qualquer aparelho.
  const pk = (await w.one('select id from packages where tenant_id=$1 and unit_id=$2 limit 1', [A, uA])).id, dis = await act(morA, 'parcels', 'dispute', { package_id: pk, reason: 'avariada' }); assert.equal(of(await day(), 'contestacao').length, 0); await act(porA, 'parcels', 'answer', { id: dis.id, result: 'procedente', answer: 'Foto confirma a avaria' });
  const c = of(await day(), 'contestacao')[0]; assert.equal(c.state, 'respondido'); await act(morA, 'my_day', 'dismiss', { ref: c.ref }); assert.equal(of(await day(), 'contestacao').length, 0);
  // Módulo pausado: a categoria some e a tabela da categoria nem é lida.
  const pause = (m, on) => db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: m, p_paused: on, p_reason: 'Ensaio de pausa' });
  await ask(uA, 'Paula Nova'); assert.equal(of(await day(), 'visita').length, 1); await pause('portaria_plus', true); assert.equal(of(await day(), 'visita').length, 0); await pause('assembly', true); await db.sql('alter table assemblies rename to assemblies_fora'); assert.equal(of(await day(), 'assembleia').length, 0); await db.sql('alter table assemblies_fora rename to assemblies'); await pause('portaria_plus', false); assert.equal(of(await day(), 'visita').length, 1);
  await pause('my_day', true); await denied(day(), /não contratado/); await pause('my_day', false);
  // Métrica com conjunto conhecido: 1 resposta pelo aplicativo entre 2 respondidas.
  const sp = await ask(uA2, 'Pelo Interfone'); await act(porA, 'visit_desk', 'assist', { id: sp.id, approve: true, person: 'Dona Rita', channel: 'interfone', verification: 'Voz reconhecida' }); const m = (await view(sindA, 'my_day')).metrics; assert.deepEqual([m.answered, m.self, Number(m.self_pct)], [2, 1, 50]);
  // Perdeu o vínculo com uma unidade, depois com o condomínio.
  await db.sql("update unit_memberships set status='revoked' where unit_id=$1 and user_id=$2", [uA, morA]); l = await day(); assert.equal(of(l, 'encomenda').length, 0); assert.equal(of(l, 'visita').length, 0); await denied(day({ unit_id: uA }), /não está mais/);
  await db.sql("update tenant_memberships set status='revoked' where tenant_id=$1 and user_id=$2", [A, morA]); await denied(day());
  // Prova vermelha: sem separar o vencido, a tela ofereceria uma decisão que já passou.
  await ask(uA2, 'Prazo Curto', { minutes: 1 }); at(20); assert(of(await day({}, morA2), 'visita').every((i) => i.state === 'vencido')); await without(w, 'app.day_items(uuid,uuid)', 'when v.expires_at > t then', 'when true then'); assert(of(await day({}, morA2), 'visita').some((i) => i.state === 'decidir'), 'sem a trava, vencido viraria decisão'); db.setNow(null);
});

// ------------------------------------------------------------------ S1
const past = (w, loc, shelf) => history(w.db, { tenant: w.A, unit: w.uA, loc, shelf, by: w.porA });
item(['S1', 'PP-11', 'PP-49'], 'capacidade por local, faixa com janela e amostra, falta de base, estante cheia, sugestão sem mover nada e sem comparar pessoas', async () => {
  const w = await world(); const { db, A, B, sindA, sindB, porA, morA, view, act } = w; const main = await w.one('select id from concierge_locations where tenant_id=$1', [A]);
  let v = await view(sindA, 'capacity_forecast'); assert.equal(v.locations[0].reason, 'sem_capacidade'); assert.deepEqual(v.locations[0].days, []); assert.equal(v.locations[0].capacity, null); assert.equal(v.locations[0].sample.weeks, 0);
  await denied(view(porA, 'capacity_forecast')); await denied(view(morA, 'capacity_forecast')); await denied(view(sindB, 'capacity_forecast', {}, B), /não contratado/);
  const shelf = async (code, capacity, k = false) => (await w.one('insert into storage_locations (tenant_id, concierge_location_id, code, capacity, is_contingency) values ($1,$2,$3,$4,$5) returning id', [A, main.id, code, capacity, k])).id;
  const s1 = await shelf('E1', 14); await shelf('Reserva', 20, true); v = await view(sindA, 'capacity_forecast'); assert.equal(v.locations[0].reason, 'historico_curto'); assert.equal(v.locations[0].capacity, 14, 'contingência não entra na capacidade comum'); assert.equal(v.locations[0].check, null); await denied(act(sindA, 'capacity_forecast', 'plan', { location_id: main.id }), /não indica pico/);
  await past(w, main.id, s1); const where = () => db.sql('select id, storage_location_id, concierge_location_id, status from packages order by id'), before = await where();
  const t = Date.now(); v = await view(sindA, 'capacity_forecast'); const ms = Date.now() - t; const l = v.locations[0]; assert.equal(l.reason, null); assert.equal(l.sample.weeks, 8); assert(l.sample.in > 200 && l.sample.out > 200 && l.sample.from < l.sample.until); assert(l.days.length >= 7); assert(ms < 8000, `consulta em ${ms} ms`);
  for (const d of l.days) { assert(d.low <= d.likely && d.likely <= d.high, 'mín. ≤ provável ≤ máx.'); assert(d.weeks >= 7); } assert(l.days.some((d) => d.low < d.high), 'há margem de incerteza'); assert(l.days.some((d) => d.level !== 'folga')); assert(l.hours_over > 0, 'horas acima da capacidade medidas');
  assert(l.flow.filter((f) => f.in > 0).every((f) => f.hour === 10), 'hora no fuso do condomínio'); assert(l.flow.filter((f) => [4, 5].includes(f.dow) && f.in > 0).every((f) => f.in > 9));
  assert(l.suggestion.missing > 0); assert(l.suggestion.help_from <= l.suggestion.peak_at); assert.deepEqual(l.suggestion.areas[0], { name: 'Reserva', free: 20, contingency: true });
  await db.sql('update storage_locations set capacity = 1 where id = $1', [s1]); const tight = (await view(sindA, 'capacity_forecast')).locations[0]; assert.equal(tight.shelves.find((s) => s.name === 'E1').full, true, 'estante cheia'); assert.equal(tight.full, 1); await db.sql('update storage_locations set capacity = 14 where id = $1', [s1]);
  // Conferência em período posterior ao treino, contra a média histórica.
  assert.equal(l.check.train_until, l.check.test_from); assert(l.check.test_from < l.check.test_until); assert.equal(l.check.hours, 168); assert(l.check.weeks >= 6); assert(Number(l.check.error) < Number(l.check.mean_error), `modelo ${l.check.error} x média ${l.check.mean_error}`); assert.equal(l.check.result, 'melhor');
  // Uma pessoa pode transformar em tarefa; repetir não duplica; nada muda de lugar.
  const k = await act(sindA, 'capacity_forecast', 'plan', { location_id: main.id }), k2 = await act(sindA, 'capacity_forecast', 'plan', { location_id: main.id }); assert.equal(k.id, k2.id); assert.equal(k2.repeated, true); assert.equal((await w.one("select count(*)::int n from ops_tasks where ref_type='capacity'")).n, 1); assert.deepEqual(await where(), before, 'nenhuma encomenda movida');
  assert.doesNotMatch(JSON.stringify(v), new RegExp([porA, 'received_by', 'delivered_by', '"pa"', 'Morador Fictício'].join('|')), 'sem funcionário nem morador');
  // Outra guarita sem estante não herda capacidade.
  await db.sql("insert into concierge_locations (tenant_id, name) values ($1,'Guarita Sul')", [A]); v = await view(sindA, 'capacity_forecast'); assert.deepEqual(v.locations.map((x) => [x.name, x.reason]), [['Portaria principal', null], ['Guarita Sul', 'sem_capacidade']]);
  await w.setModule(A, 'capacity_forecast', false); await denied(view(sindA, 'capacity_forecast'), /não contratado/);
});
item(['S1', 'PP-49'], 'a previsão de um instante não muda com o que aconteceu depois; outro fuso muda a hora; a conferência diz quando a média acerta mais', async () => {
  const w = await world(); const { db, A, porA, uA, sindA, view } = w; const main = await w.one('select id from concierge_locations where tenant_id=$1', [A]), { id: s1 } = await w.one("insert into storage_locations (tenant_id, concierge_location_id, code, capacity) values ($1,$2,'E1',14) returning id", [A, main.id]); await past(w, main.id, s1);
  const origin = Date.parse(iso(Date.now() - 3 * H).slice(0, 10) + 'T00:00:00-03:00') - 5 * D, at = () => db.sql('select at, likely, low, high, hist, weeks from app.cap_predict($1,$2,$3,24)', [A, main.id, iso(origin)]); const was = await at(); assert.equal(was.length, 24); assert.equal(was[0].weeks, 7);
  const mean = (await view(sindA, 'capacity_forecast')).locations[0].check;
  // Depois daquele instante: 60 volumes inesperados e a retirada de tudo.
  await db.sql('set session_replication_role = replica');
  await db.sql("insert into packages (tenant_id, unit_id, concierge_location_id, status, idempotency_key, received_at, received_by) select $1, $2, $3, 'RECEBIDA', 'depois-' || g, $4::timestamptz + make_interval(mins => g), $5 from generate_series(1, 60) g", [A, uA, main.id, iso(origin + 5 * H), porA]);
  await db.sql("update packages set status='RETIRADA', picked_up_at=now(), picked_up_by_name='Fictício', pickup_method='manual', manual_reason='Ensaio de dado futuro' where tenant_id=$1 and status='ARMAZENADA'", [A]); await db.sql('set session_replication_role = default');
  assert.deepEqual(await at(), was, 'chegada e retirada posteriores não entram'); const after = (await view(sindA, 'capacity_forecast')).locations[0].check; assert(Number(after.error) > Number(mean.error), 'o erro mede o que aconteceu de verdade'); assert.equal(after.result, Number(after.error) < Number(after.mean_error) ? 'melhor' : Number(after.error) > Number(after.mean_error) ? 'pior' : 'igual');
  // O mesmo instante cai em outra hora local.
  await db.sql("update tenants set timezone='America/Manaus' where id=$1", [A]); const f = (await view(sindA, 'capacity_forecast')).locations[0].flow; assert(f.some((x) => x.hour === 9 && x.in > 2) && !f.some((x) => x.hour === 10 && x.in > 2)); await db.sql("update tenants set timezone='America/Sao_Paulo' where id=$1", [A]);
  // Prova vermelha: sem o corte no instante da previsão, o futuro contaminaria a conferência.
  await without(w, 'app.cap_series(uuid,uuid,timestamptz,timestamptz)', 'k.received_at <= least(p_until, (select app.now()))', 'true'); await without(w, 'app.cap_series(uuid,uuid,timestamptz,timestamptz)', 'where r <= p_from)', 'where true)'); assert.notDeepEqual(await at(), was, 'sem a trava, o resultado mudaria');
});

// ------------------------------------------------------------------ S7
const PLAN = { fallback_phone: '1140000000', local_instructions: 'Senha do cofre no quadro 2.', parcel_instructions: 'Entregas no armário do hall.', accessible_instructions: 'Botão em braile à direita.', human_hours: 'Das 6h às 22h', step_seconds: 60 };
const get = (w, id) => w.one('select * from e75_help_requests where id=$1', [id]);
const alerts = async (w, id) => (await w.one('select count(*)::int n from ops_alerts where dedupe=$1', [`help:${id}`])).n;
item(['S7', 'PP-07', 'PP-25', 'PP-27'], 'ajuda com protocolo e prazo: escala, atendente que cai volta à fila, contingência humana local, um atendente por pedido e nunca abertura', async () => {
  const w = await world(); const { db, A, B, uA, uA2, sindA, sindB, porA, porA2, morA, morA2, view, act, tick } = w; const t0 = Date.now(), at = (m) => db.setNow(iso(t0 + m * MIN)), help = (who, a, d) => act(who, 'assisted_help', a, d);
  assert((await view(sindA, 'assisted_help')).gaps.length >= 3); await act(sindA, 'unattended', 'plan_save', PLAN); await act(sindA, 'alerts', 'duty_add', { user_id: porA, position: 1, phone: '11900000011' }); await act(sindA, 'alerts', 'duty_add', { user_id: porA2, position: 2 });
  await denied(help(porA, 'settings_save', { place: 'Guarita' })); await help(sindA, 'settings_save', { place: 'Guarita Norte, ao lado do portão', print_note: 'Fale devagar no interfone.' }); await denied(help(sindA, 'phone_check', {}), /atender a ligação/); assert.deepEqual((await help(sindA, 'phone_check', { answered: true })).gaps, ['Há plantonista sem telefone na escala.']);
  await act(sindA, 'unattended', 'plan_save', { ...PLAN, fallback_phone: '1140000001' }); assert((await view(sindA, 'assisted_help')).gaps.some((x) => /confirme que alguém atende/.test(x)), 'telefone trocado precisa ser conferido de novo');
  const opened = async () => (await w.one('select ((select count(*) from visitor_visits) + (select count(*) from access_commands) + (select count(*) from visitor_passes))::int n')).n; const none = await opened();

  // Morador: protocolo, prazo visível, dois aparelhos = um pedido.
  const [a, a2] = await Promise.all([1, 2].map(() => help(morA, 'ask', { need: 'retirada', unit_id: uA, voice: 'recusada' }))); assert.equal(a.id, a2.id); assert.match(a.code, /^AJ\d{5}$/); assert.equal(a.state, 'na_fila'); assert(a.due_at); assert.match(a.message, /Alguém deve assumir até \d\d:\d\d/); assert.equal(a.released, false); assert.equal(a.voice, 'recusada', 'microfone recusado não impede o pedido');
  await denied(help(morA, 'ask', { need: 'visita', unit_id: uA2 }), /sua unidade/); await denied(help(morA2, 'cancel', { id: a.id }), /não encontrado/); await denied(help(morA, 'take', { id: a.id }), /equipe/); assert.deepEqual((await view(morA2, 'assisted_help')).items, []); await denied(view(sindB, 'assisted_help', {}, B), /não contratado/);
  const desk = (await view(porA, 'assisted_help')).items.find((i) => i.id === a.id); assert.equal(desk.called, true); assert.equal(desk.voice, 'recusada'); assert.equal((await view(morA, 'assisted_help')).items[0].target, undefined, 'morador não vê nome da equipe');
  assert((await view(porA, 'handover')).items.some((i) => i.ref === `help:${a.id}`), 'entra nas pendências do plantão'); assert((await view(porA2, 'shift_digest')).items.some((i) => i.ref === `help:${a.id}` && i.area === 'ajuda-humana')); assert.equal((await view(morA, 'my_day')).items.find((i) => i.source === 'ajuda').state, 'aguardando');
  // Sem resposta: passa para a próxima pessoa; depois, contingência com alerta único.
  at(1.2); assert.equal((await tick()).tick_help, 1); assert.equal((await get(w, a.id)).target, porA2); at(2.5); const c = (await view(morA, 'assisted_help')).items[0]; assert.equal(c.state, 'contingencia', 'o prazo anda mesmo sem a rotina'); assert.match(c.message, /Guarita Norte.*1140000001.*entrada continua fechada.*segue aberto/s); assert.doesNotMatch(JSON.stringify(c), /cofre|quadro 2/); assert.equal(await alerts(w, a.id), 1);
  at(8); await tick(); at(14); await tick(); assert.equal(await alerts(w, a.id), 1); let q = await get(w, a.id); assert.equal(q.state, 'contingencia'); assert.equal(q.rounds, 2, 'a escala é chamada de novo, sem encerrar'); assert.equal((await view(porA, 'shift_digest')).items.filter((i) => /ajuda/i.test(i.title)).length, 1, 'alerta e pedido são um fato só');
  // Dois porteiros assumem ao mesmo tempo: um vence.
  at(15); const r = await Promise.allSettled([porA, porA2].map((p) => help(p, 'take', { id: a.id, minutes: 10 }))); assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1); assert.match(r.find((x) => x.status === 'rejected').reason.message, /Já assumido/); assert((await w.one('select resolved_at from ops_alerts where dedupe=$1', [`help:${a.id}`])).resolved_at); q = await get(w, a.id); const [own, other] = q.owner === porA ? [porA, porA2] : [porA2, porA];
  // Quem atende perde a conexão: volta à fila e vai para outra pessoa.
  at(17); await view(own, 'assisted_help'); at(19); await tick(); assert.equal((await get(w, a.id)).state, 'assumido', 'enquanto a tela responde, segue com a mesma pessoa'); at(20.5); await tick(); q = await get(w, a.id); assert.deepEqual([q.state, q.target, q.requeued], ['na_fila', other, 1]); const back = (await view(morA, 'assisted_help')).items[0]; assert.equal(back.back, true); assert.match(back.message, /voltou para a fila/);
  await denied(help(own, 'finish', { id: a.id, outcome: 'Entreguei o volume' }), /voltou para a fila/); await help(other, 'take', { id: a.id }); if (own !== sindA) await denied(help(own, 'contact', { id: a.id }), /está com/); assert.equal((await help(other, 'contact', { id: a.id })).state, 'em_contato'); at(30); await tick(); assert.equal((await get(w, a.id)).state, 'em_contato', 'já com a pessoa: não precisa da tela aberta'); await denied(help(other, 'finish', { id: a.id }), /O que foi feito/);
  assert.equal((await help(other, 'finish', { id: a.id, outcome: 'Conferi o documento e acompanhei a retirada' })).state, 'concluido'); await denied(help(own, 'take', { id: a.id }), /encerrado/); const re = await help(morA, 'again', { id: a.id }); assert.deepEqual([re.id, re.code, re.state], [a.id, a.code, 'na_fila']); assert.equal((await help(morA, 'cancel', { id: a.id })).state, 'cancelado');
  // Prazo de retorno vencido também devolve.
  const b = await help(porA, 'ask', { need: 'informacao', person: 'Dona Lúcia', contact: '(11) 98888-7777', unit_id: uA2 }); assert.equal(b.channel, 'balcao'); await denied(help(porA, 'ask', { need: 'informacao' }), /Nome/); await help(porA, 'take', { id: b.id, minutes: 2 }); await help(porA, 'contact', { id: b.id }); at(65); await tick(); assert.equal((await get(w, b.id)).state, 'na_fila'); await help(porA2, 'take', { id: b.id }); assert.equal((await help(porA2, 'requeue', { id: b.id, reason: 'Emergência no portão' })).state, 'na_fila');
  // Assinatura restrita não registra novo, mas termina o que começou.
  await db.sql("update subscriptions set status='suspended' where tenant_id=$1", [A]); await denied(help(morA, 'ask', { need: 'outro' }), /restrito/); await help(porA, 'take', { id: b.id }); await help(porA, 'finish', { id: b.id, outcome: 'Orientada no balcão' }); await db.sql("update subscriptions set status='active' where tenant_id=$1", [A]);
  assert.equal(await opened(), none, 'nenhuma visita, convite ou comando de acesso criado'); assert.doesNotMatch((await w.one("select string_agg(title||body,' ') t from notifications where kind='ops_notice'")).t, /Lúcia|AJ\d|101/, 'aviso sem nome, unidade ou protocolo');
  const m = (await view(sindA, 'assisted_help')).metrics; assert.equal(m.reduce((s, x) => s + x.total, 0), 2); assert(m.every((x) => x.total === x.assumed && Number(x.abandon_pct) === 0)); assert.equal((await view(porA, 'assisted_help')).metrics, undefined);
  // Dados de contato saem 30 dias depois; protocolo e resultado ficam.
  db.setNow(iso(t0 + 32 * D)); await tick(); q = await get(w, b.id); assert.deepEqual([q.person, q.contact, q.outcome], [null, null, 'Orientada no balcão']); db.setNow(null);
});
item(['S7', 'PP-27'], 'fora de escala, sem ninguém, módulo pausado e totem pareado: sempre uma pessoa ou a contingência local, sem nome da equipe e sem abrir', async () => {
  const w = await world(); const { db, A, B, uA, uB, sindA, sindB, porA, morA, view, act, tick } = w; const t0 = Date.now(), at = (m) => db.setNow(iso(t0 + m * MIN)), sha = (s) => createHash('sha256').update(s).digest('hex'), help = (who, a, d) => act(who, 'assisted_help', a, d);
  await act(sindA, 'unattended', 'plan_save', PLAN); await help(sindA, 'settings_save', { place: 'Guarita Norte' });
  // Escala que não cobre agora: administração chamada, alerta imediato e texto claro.
  const local = new Date(t0 - 3 * H), hour = (h) => `${String((local.getUTCHours() + h + 24) % 24).padStart(2, '0')}:00`; await act(sindA, 'alerts', 'duty_add', { user_id: porA, position: 1, time_from: hour(3), time_until: hour(5), phone: '11900000011' });
  const a = await help(morA, 'ask', { need: 'acesso', unit_id: uA }); assert.equal(a.off_duty, true); assert.match(a.message, /Fora do horário da escala/); assert.equal((await get(w, a.id)).target, sindA); assert.equal((await w.one("select count(*)::int n from ops_alerts where kind='help.off_duty' and resolved_at is null")).n, 1); at(1.2); await tick(); assert.equal((await get(w, a.id)).state, 'contingencia'); assert.equal(await alerts(w, a.id), 1);
  // Ninguém ativo na equipe: contingência na hora, pedido aberto.
  await db.sql("update tenant_memberships set status='revoked' where tenant_id=$1 and role in ('admin','porteiro')", [A]); const n = await help(morA, 'ask', { need: 'outro' }); assert.equal(n.state, 'contingencia'); assert.match(n.message, /Procure: Guarita Norte/); await db.sql("update tenant_memberships set status='active' where tenant_id=$1 and role in ('admin','porteiro')", [A]);
  // Pausar com pedido aberto não abandona: contingência uma vez e alerta para a administração; novos são recusados.
  db.setNow(null); const pause = (on) => db.rpc(sindA, 'module_configure', { p_tenant: A, p_module: 'assisted_help', p_paused: on, p_reason: 'Ensaio de pausa' }), p = await help(morA, 'ask', { need: 'visita' }); await pause(true); await denied(help(morA, 'ask', { need: 'informacao' }), /não contratado/); at(3); await tick(); assert.equal((await get(w, p.id)).state, 'contingencia'); assert.equal(await alerts(w, p.id), 1); assert.equal((await view(porA, 'handover')).items.filter((i) => i.kind === 'ajuda').length, 0);
  // Totem: só com a credencial do aparelho e só os pedidos dele.
  const pair = async (T) => { const h = sha(uuid()); await db.sql("insert into device_enrollments (tenant_id, name, status, secret_hash) values ($1,'Totem do hall','active',$2)", [T, h]); return h; }, dev = (h, act_, d = {}) => db.service('select public.help_device($1,$2,$3) r', [h, act_, d]).then((x) => x[0].r), plan51 = (h) => db.service("select public.unattended_device($1,'plan','{}') r", [h]).then((x) => x[0].r); const hA = await pair(A), hA2 = await pair(A), hB = await pair(B);
  assert.deepEqual(await dev(hA, 'plan'), { enabled: false }); assert.equal((await plan51(hA)).assist, undefined, 'desligado: o contexto do totem fica igual'); await pause(false); assert.equal((await plan51(hA)).assist, true); assert.deepEqual(await dev(hB, 'plan'), { enabled: false }); await denied(dev(sha('x'), 'plan'), /pareado/);
  db.setNow(null); const request = uuid(), body = { request, person: 'Leo Visitante', need: 'visita', unit_id: uA }, k = await dev(hA, 'ask', body), k2 = await dev(hA, 'ask', body); assert.equal(k.id, k2.id, 'rede caiu na resposta: o mesmo pedido'); assert.match(k.code, /^AJ/); await denied(dev(hA, 'ask', { ...body, request: uuid(), unit_id: uB }), /Unidade/); await denied(dev(hA2, 'status', { id: k.id }), /não encontrado/); assert.equal((await dev(hB, 'status', { id: k.id })).enabled, false);
  at(3); const s = await dev(hA, 'status', { id: k.id }); assert.equal(s.state, 'contingencia'); assert.equal(s.released, false); assert.match(s.message, /entrada continua fechada/); assert.doesNotMatch(JSON.stringify([k, s]), /cofre|quadro 2|"sa"|"pa"|target|owner"/); assert.equal((await dev(hA, 'cancel', { id: k.id })).state, 'cancelado');
  await assert.rejects(db.as(morA, 'select public.help_device($1,$2)', [hA, 'plan']), /permission denied/); await db.sql("update device_enrollments set status='revoked' where secret_hash=$1", [hA]); await denied(dev(hA, 'status', { id: k.id }), /pareado/);
  assert.equal((await w.one('select ((select count(*) from visitor_visits) + (select count(*) from access_commands))::int n')).n, 0); assert.match((await w.one("select data::text t from audit_logs where action='ops.assisted_help.device'")).t, /device/);
  // Ex-morador perde o acesso ao pedido; a equipe continua com ele.
  db.setNow(null); await db.sql("update tenant_memberships set status='revoked' where tenant_id=$1 and user_id=$2", [A, morA]); await denied(view(morA, 'assisted_help')); assert((await view(porA, 'assisted_help')).items.some((i) => i.id === p.id)); await denied(act(sindB, 'assisted_help', 'take', { id: p.id }, { T: B }), /não contratado/);
  // Prova vermelha: sem o escalonamento, o pedido ficaria na fila em silêncio.
  await without(w, 'app.help_step(uuid)', "elsif r.state = 'na_fila' and r.due_at <= app.now() then perform app.help_next(r.id, 'escalado', 'Sem resposta no prazo');", ''); const d = await help(porA, 'ask', { need: 'outro', person: 'Caso Sem Trava' }); at(30); await tick(); assert.equal((await get(w, d.id)).state, 'na_fila', 'sem a trava, ninguém seria chamado de novo'); db.setNow(null);
});
