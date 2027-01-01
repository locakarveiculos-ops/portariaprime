// Entrega 75 · T05: 6 segmentos x 4 modos de operação. Cada combinação usa um banco novo, só com os módulos que ela pede.
// A linha CENARIO sai das verificações que terminaram; nada é texto pronto.
import { createHash } from 'node:crypto';
import { world, item, uuid, assert, parcels } from './ops-fixture.mjs';

const PARTES = ['porteiro', 'sindico', 'morador', 'rota_direta', 'isolamento', 'contingencia'];
const COMUNS = ['visitors', 'concierge', 'portaria_plus', 'setup_guide', 'continuity', 'incident'];
const sha = (s) => createHash('sha256').update(s).digest('hex');
/** Daqui a h horas. */
const em = (h) => new Date(Date.now() + h * 3600e3).toISOString();
/** Dia +d às h, na hora local do condomínio (UTC-3). */
const as = (h, d = 1) => { const x = new Date(Date.now() - 3 * 3600e3 + d * 864e5); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()) + (h + 3) * 3600e3).toISOString(); };
const dia = (n) => as(0, n).slice(0, 10);
const NEGADO_PAPEL = /permiss/i, NAO_CONTRATADO = /não contratado|pausad/i;

/** Acrescenta ao condomínio de ensaio o registro do que foi permitido e negado, conferido no ato. */
async function cenario(perfil, modo) {
  const P = PERFIS[perfil], M = MODOS[modo];
  const w = await world({ modules: [...new Set([...COMUNS, ...P.modulos, ...M.modulos])] }), pode = [], nega = [], alvos = [];
  const x = { ...w, perfil, modo, P, M, s: {}, pode, nega, alvos, resp: null, cont: null };
  x.sim = async (texto, promessa) => { const r = await promessa; pode.push(texto); return r; };
  x.nao = async (texto, promessa, re) => { assert(re instanceof RegExp, 'toda negação confere o motivo'); await assert.rejects(promessa, re, texto); nega.push(texto); };
  x.n = async (tabela, p = []) => (await w.one(`select count(*)::int n from ${tabela}`, p)).n;
  x.qr = (qr, quem = w.porA, extra = {}) => w.act(quem, 'visit_desk', 'qr', { qr, ...extra });
  /** Registro verdadeiro de A que a pessoa de B vai tentar usar. */
  x.alvo = (modulo, area, acao, dados) => alvos.push({ modulo, area, acao, dados });
  /** Nada que abra a porta: entradas, convites e comandos físicos. */
  x.abertos = () => w.one('select (select count(*) from visitor_visits)::int visitas, (select count(*) from visitor_passes)::int convites, (select count(*) from access_commands)::int comandos');
  x.membro = async (uid) => (await w.one('select id from tenant_memberships where tenant_id=$1 and user_id=$2', [w.A, uid])).id;
  x.pausar = (modulo, on) => w.db.rpc(w.sindA, 'module_configure', { p_tenant: w.A, p_module: modulo, p_paused: on, p_reason: 'Ensaio de pausa' });
  return x;
}

/* Modos de operação ------------------------------------------------------------------------------------------------- */
const turno = (x, uid, fn, args = {}) => x.db.rpc(uid, `concierge_shift_${fn}`, { p_tenant: x.A, ...args });
const tarefa = (x, quem, acao, id, texto = '', urgente = false) => x.db.rpc(quem, 'prime_task', { p_tenant: x.A, p_module: 'remote_operations', p_action: acao, p_id: id, p_text: texto, p_urgent: urgente });
async function central(x) {
  for (const u of [x.porA, x.porA2]) await x.asRecent(x.sindA, 'select public.prime_operator_set($1,$2,true)', [x.A, await x.membro(u)]);
  await x.act(x.sindA, 'remote_desk', 'settings', { supervisor: x.sindA, sla_minutes: 5, urgent_minutes: 1 });
}
const PLANO = { fallback_phone: '1140000000', local_instructions: 'Senha do cofre no quadro 2.', parcel_instructions: 'Entregas no armário do hall.', accessible_instructions: 'Botão em braile à direita.', human_hours: 'Das 6h às 22h', step_seconds: 30 };

const MODOS = {
  presencial: {
    operacao: 'presencial', modulos: [], essencial: 'plantao', fora: 'remote_desk',
    abrir: async (x) => { await turno(x, x.porA, 'start'); },
    /** Porteiro com turno aberto atende no balcão. */
    porta: async (x, _assunto, fn) => { await turno(x, x.porA, 'start'); const t = await x.one('select opened_by from concierge_shifts where tenant_id=$1 and closed_at is null', [x.A]); assert.equal(t.opened_by, x.porA, 'balcão com turno aberto'); return fn(); },
    contingencia: async (x) => {
      const { act, view, porA, porA2, sindA, db } = x, c = await x.P.caso(x), base = { unit_id: c.unidade, person: c.pessoa, method: 'documento_com_foto', purpose: 'visita' };
      await x.nao('conferência assistida sem justificativa', act(porA, 'assist', 'check', { ...base, reason: 'curto' }), /caracteres/);
      const k = await x.sim('balcão confere a pessoa sem celular', act(porA, 'assist', 'check', { ...base, reason: `${c.pessoa} sem celular, documento conferido` })); assert.equal(k.state, 'conferida');
      const r = await act(porA, 'visit_desk', 'request', { unit_id: c.unidade, visitor_name: c.pessoa, post_id: c.posto });
      await x.nao('entrada antes da resposta por interfone', act(porA, 'visit_desk', 'enter', { id: r.id, post_id: c.posto }), /aprovação/);
      await x.nao('resposta por interfone sem dizer como conferiu', act(porA, 'visit_desk', 'assist', { id: r.id, approve: true, person: 'Dona Rita', channel: 'interfone' }), /identidade/);
      await act(porA, 'visit_desk', 'assist', { id: r.id, approve: true, person: 'Dona Rita', channel: 'interfone', verification: 'Voz reconhecida e unidade confirmada' });
      const v = await x.sim('balcão registra a entrada com a resposta do interfone', act(porA, 'visit_desk', 'enter', { id: r.id, post_id: c.posto })); assert.equal(v.state, 'usada');
      // Passagem de plantão: o próximo turno só fica com a pendência depois do aceite.
      const o = await act(porA, 'cases', 'open', { title: c.problema, category: 'manutencao', severity: 'alta' }); await turno(x, porA, 'start'); await turno(x, porA, 'end', { p_note: c.problema }); await turno(x, porA2, 'start');
      const h = await view(porA2, 'handover'); assert.equal(h.last.formal, true); assert.equal(h.last.received_at, null, 'sem aceite, continua pendente'); for (const id of [o.id, v.visit_id]) assert(h.items.some((i) => i.ref.endsWith(id)), 'pendência passa para o próximo turno');
      await x.nao('morador aceita o plantão', act(x.morA, 'handover', 'ack', { id: h.last.id }), NEGADO_PAPEL);
      await x.sim('próximo porteiro aceita o plantão com a pendência', act(porA2, 'handover', 'ack', { id: h.last.id })); assert.equal((await view(porA2, 'handover')).last.received_by, 'pa2');
      await act(sindA, 'handover', 'assign', { ref: `case:${o.id}`, user_id: porA2, due_at: em(2) }); assert.equal((await view(porA, 'handover')).items.find((i) => i.ref === `case:${o.id}`).owner, 'pa2'); assert(db);
      x.resp = 'Porteiro que aceitou o plantão'; x.cont = 'Balcão assistido e passagem de plantão com aceite';
    },
  },
  hibrida: {
    operacao: 'hibrida', modulos: ['remote_operations', 'unattended'], essencial: 'remoto', fora: 'assisted_help',
    abrir: async (x) => { await turno(x, x.porA, 'start'); await central(x); },
    /** A portaria local pede apoio; a central acompanha e encerra com o resultado. */
    porta: async (x, assunto, fn) => { const t = await tarefa(x, x.porA, 'create', uuid(), assunto); await tarefa(x, x.porA2, 'claim', t); const r = await fn(); await tarefa(x, x.porA2, 'close', t, 'Portaria local concluiu'); assert.deepEqual(await x.one('select state, handler from prime_tasks where id=$1', [t]), { state: 'completed', handler: x.porA2 }); return r; },
    contingencia: async (x) => {
      const { act, view, porA, porA2, porB } = x, c = await x.P.caso(x), antes = await x.abertos(), t = await tarefa(x, porA, 'create', uuid(), `${c.pessoa} na entrada`, true); await tarefa(x, porA, 'claim', t);
      await x.nao('dois atendentes no mesmo chamado', tarefa(x, porA2, 'claim', t), /indisponível/); await x.nao('quem não atende puxa o chamado para si', act(porA2, 'remote_desk', 'transfer', { id: t, user_id: porA2, note: 'Quero para mim' }), /Só quem atende/);
      await x.nao('transferir para pessoa de outro condomínio', act(porA, 'remote_desk', 'transfer', { id: t, user_id: porB, note: 'Outro condomínio' }), /operador autorizado/);
      await x.nao('assumir sem transferência oferecida', act(porA2, 'remote_desk', 'take', { id: t }), /não disponível/);
      await act(porA, 'remote_desk', 'transfer', { id: t, user_id: porA2, note: c.problema }); let i = (await view(porA2, 'remote_desk')).items.find((z) => z.id === t); assert.deepEqual([i.mine, i.offered_to_me, i.operator], [false, true, 'pa'], 'até o aceite continua com quem atende'); await act(porA, 'remote_desk', 'beat', { id: t });
      await x.sim('central assume depois de aceitar a transferência', act(porA2, 'remote_desk', 'take', { id: t })); await x.nao('quem transferiu continua atendendo', act(porA, 'remote_desk', 'beat', { id: t }), /não está mais com você/);
      i = (await view(porA2, 'remote_desk')).items.find((z) => z.id === t); assert.deepEqual([i.mine, i.note], [true, c.problema], 'o que já foi feito acompanha'); await tarefa(x, porA2, 'close', t, 'Orientação dada por interfone'); assert.deepEqual(await x.abertos(), antes, 'transferir não abre nada');
      x.resp = 'Operador que aceitou a transferência'; x.cont = 'Portaria local e central; troca só com aceite';
    },
  },
  remota: {
    operacao: 'remota', modulos: ['remote_operations', 'unattended'], essencial: 'remoto', fora: 'assisted_help',
    abrir: async (x) => { await central(x); assert.equal(await x.n('concierge_shifts where closed_at is null'), 0, 'sem turno no local'); },
    /** Só um operador ativo, com o chamado assumido, atende a porta. */
    porta: async (x, assunto, fn) => { const t = await tarefa(x, x.porA, 'create', uuid(), assunto); await tarefa(x, x.porA, 'claim', t); await x.act(x.porA, 'remote_desk', 'beat', { id: t }); const r = await fn(); await tarefa(x, x.porA, 'close', t, 'Atendimento remoto concluído'); assert.equal((await x.one('select state from prime_tasks where id=$1', [t])).state, 'completed'); return r; },
    contingencia: async (x) => {
      const { act, view, porA, porA2, sindA, db, tick, member, A } = x, c = await x.P.caso(x), antes = await x.abertos(), fora = await member(A, 'porteiro', 'pa3@pm.invalid');
      await x.nao('porteiro sem habilitação abre a central', view(fora, 'remote_desk'), /acesso à central/); const t = await tarefa(x, porA, 'create', uuid(), `${c.pessoa} na entrada`, true); await x.nao('porteiro sem habilitação assume o chamado', tarefa(x, fora, 'claim', t), NEGADO_PAPEL);
      await tarefa(x, porA, 'claim', t); const linha = () => x.one('select t.state, m.drops from prime_tasks t join remote_meta m on m.task_id=t.id where t.id=$1', [t]);
      db.setNow(em(200 / 3600)); await tick(); assert.deepEqual(await linha(), { state: 'pending', drops: 1 }, 'operador sem sinal devolve à fila'); await x.nao('operador que caiu continua dono do chamado', act(porA, 'remote_desk', 'beat', { id: t }), /não está mais com você/);
      db.setNow(em(330 / 3600)); await tick(); const al = await x.one("select assignee, resolved_at from ops_alerts where kind='remote.late'"); assert.deepEqual([al.assignee, al.resolved_at], [sindA, null], 'atraso chama a supervisão'); assert.deepEqual(await x.abertos(), antes, 'queda e atraso não abrem nada');
      await x.sim('segundo operador assume depois da queda', tarefa(x, porA2, 'claim', t)); assert((await x.one("select resolved_at from ops_alerts where kind='remote.late'")).resolved_at, 'assumir encerra o alerta'); await tarefa(x, porA2, 'close', t, 'Pessoa orientada pelo segundo operador'); db.setNow(null);
      x.resp = 'Supervisão da central (administração)'; x.cont = 'Queda devolve à fila; atraso alerta a supervisão; segundo operador assume';
    },
  },
  sem_porteiro_fixo: {
    operacao: 'sem_porteiro', modulos: ['unattended', 'assisted_help'], essencial: 'sem_resposta', fora: 'remote_desk',
    abrir: async (x) => {
      const { act, sindA, porA, porA2 } = x; assert.equal((await x.view(sindA, 'unattended')).ready, false); await act(sindA, 'alerts', 'duty_add', { user_id: porA, position: 1, phone: '11900000011' }); await act(sindA, 'alerts', 'duty_add', { user_id: porA2, position: 2, phone: '11900000012' });
      assert.equal((await act(sindA, 'unattended', 'plan_save', PLANO)).state, 'pronto'); await act(sindA, 'assisted_help', 'settings_save', { place: 'Sala da zeladoria' }); x.totem = sha(uuid()); await x.db.sql("insert into device_enrollments (tenant_id, name, status, secret_hash) values ($1,'Totem do hall','active',$2)", [x.A, x.totem]);
    },
    /** Totem chama, a escala responde e só então a pessoa de plantão registra. A chamada sozinha não cria entrada. */
    porta: async (x, assunto, fn) => {
      const dev = (a, d) => x.db.service('select public.unattended_device($1,$2,$3) r', [x.totem, a, d]).then((r) => r[0].r), antes = await x.abertos(), c = await dev('start', { visitor: assunto, situation: 'sem_celular' }); assert.equal(c.released, false);
      await x.act(x.porA, 'unattended', 'answer', { id: c.id, outcome: 'Plantonista foi até a entrada' }); assert.match((await dev('status', { id: c.id })).message, /Uma pessoa atendeu/); assert.deepEqual(await x.abertos(), antes, 'chamar não libera'); return fn();
    },
    contingencia: async (x) => {
      const { act, view, db, tick, porA, porA2, sindA } = x, c = await x.P.caso(x), antes = await x.abertos(), t0 = Date.now(), min = (m) => db.setNow(new Date(t0 + m * 60e3).toISOString());
      // Chamada na entrada: percorre a escala inteira e termina sem atendimento, com alerta e porta fechada.
      const ch = await act(porA, 'unattended', 'start', { unit_id: c.unidade, visitor: c.pessoa, situation: 'sem_resposta' }), etapas = [ch.current.kind]; let u = ch;
      for (let i = 1; i <= 5; i++) { min(i * 0.52); await tick(); u = (await view(porA, 'unattended')).calls.find((z) => z.id === ch.id); if (u.current) etapas.push(u.current.kind); }
      assert.deepEqual(etapas, ['morador', 'plantao', 'plantao', 'telefone', 'local']); assert.deepEqual([u.state, u.released], ['sem_atendimento', false]); assert.equal(await x.n("ops_alerts where kind='unattended.unanswered' and resolved_at is null"), 1); x.nega.push('entrada por falta de resposta');
      // Pedido de ajuda: pessoa da escala, prazo, segunda pessoa e contingência local; segue aberto até alguém concluir.
      db.setNow(null); const quem = c.morador ?? porA, a = await act(quem, 'assisted_help', 'ask', { need: c.ajuda, ...(c.semUnidade ? {} : { unit_id: c.unidade }), ...(c.morador ? {} : { person: c.pessoa, contact: '11988887777' }) }); assert.match(a.code, /^AJ/); assert(a.due_at, 'retorno com prazo'); assert.equal(a.released, false);
      const ped = () => x.one('select state, target, owner from e75_help_requests where id=$1', [a.id]), t1 = Date.now(), m1 = (m) => db.setNow(new Date(t1 + m * 60e3).toISOString()); assert.equal((await ped()).target, porA); m1(0.6); await tick(); assert.equal((await ped()).target, porA2, 'sem resposta no prazo, chama a segunda pessoa');
      m1(1.2); await tick(); const fim = await ped(); assert.equal(fim.state, 'contingencia'); const msg = (await view(quem, 'assisted_help')).items.find((i) => i.id === a.id).message; assert.match(msg, /Sala da zeladoria/); assert.match(msg, /entrada continua fechada/); assert.doesNotMatch(msg, /cofre|quadro 2/);
      const al = await x.one('select assignee, resolved_at from ops_alerts where dedupe=$1', [`help:${a.id}`]); assert(al.assignee, 'alerta com responsável'); assert.equal(al.resolved_at, null); assert.deepEqual(await x.abertos(), antes, 'ninguém atendeu: nenhuma entrada, convite ou comando');
      await x.nao('encerrar a ajuda sem dizer o que foi feito', act(porA2, 'assisted_help', 'take', { id: a.id }).then(() => act(porA2, 'assisted_help', 'contact', { id: a.id })).then(() => act(porA2, 'assisted_help', 'finish', { id: a.id })), /O que foi feito/);
      const f = await x.sim('plantonista retorna e conclui o pedido de ajuda', act(porA2, 'assisted_help', 'finish', { id: a.id, outcome: `Atendi ${c.ajuda} pessoalmente` })); assert.equal(f.state, 'concluido'); await act(porA2, 'unattended', 'answer', { id: ch.id, outcome: 'Pessoa orientada por telefone' }); assert.deepEqual(await x.abertos(), antes, 'atender também não abre porta sozinho'); db.setNow(null);
      for (const d of (await view(sindA, 'alerts')).duty) await act(sindA, 'alerts', 'duty_remove', { id: d.id }); const chk = (await view(sindA, 'setup')).checks.find((k) => k.key === 'atendimento'); assert.equal(chk.ok, false, 'sem escala a operação volta a constar como incompleta'); assert((await view(sindA, 'unattended')).gaps.some((g) => /escala/.test(g)));
      x.resp = 'Plantonista da escala; depois, administração'; x.cont = 'Escala, telefone e contingência local; pedido aberto com prazo e porta fechada';
    },
  },
};

/* Segmentos --------------------------------------------------------------------------------------------------------- */
const setor = (x, name, kind, extra = {}) => x.act(x.sindA, 'sites', 'sector_save', { name, kind, ...extra }).then((r) => r.id);
const posto = (x, name, kind = 'guarita') => x.act(x.sindA, 'sites', 'post_save', { name, kind }).then((r) => r.id);
const liga = async (x, sector_id, units, posts) => { await x.act(x.sindA, 'sites', 'link_units', { sector_id, units }); for (const post_id of posts) await x.act(x.sindA, 'sites', 'link_post', { sector_id, post_id }); };
const recurso = (x, d) => x.act(x.sindA, 'booking', 'resource_save', d).then((r) => r.id);
const convite = (x, quem, unit, nome) => x.db.rpc(quem, 'visitor_pass_create', { p_tenant: x.A, p_unit: unit, p_name: nome, p_kind: 'visita', p_valid_until: em(5), p_max_uses: 1 });
/** Empresa com sala, anfitrião e recepção. */
async function empresa(x, k, name, unit) {
  const C = (a, d) => x.act(x.sindA, 'companies', a, d).then((r) => r.id), out = { id: await C('company_save', { name }) }; await C('room_add', { company_id: out.id, unit_id: unit });
  for (const [r, role] of [['host', 'funcionario'], ['rec', 'recepcao']]) { const e = `${k}-${r}@pm.invalid`; out[r] = await x.member(x.A, 'morador', e); out[`${r}P`] = await C('person_add', { company_id: out.id, name: `${name} ${r}`, role, email: e }); }
  return out;
}

const vertical = {
  codigo: 'residencial_vertical', modulos: ['occupancy', 'booking', 'batch_receipt', 'shift_digest'], itens: ['A1', 'A5', 'PP-08', 'PP-12', 'PP-37'], resumo: 'lote divergente, visita aprovada, resumo do turno e reserva disputada',
  preparar: async (x) => { x.s.salao = await recurso(x, { kind: 'espaco', name: 'Salão', capacity: 40, rules: 'Som até 22h.' }); },
  caso: async (x) => ({ unidade: x.uA2, pessoa: 'Avó Lina', problema: 'Elevador social parado', ajuda: 'retirada', morador: x.morA2 }),
  porteiro: async (x) => {
    const { act, view, db, A, uA, porA, porA2, morA, morA2 } = x;
    await x.M.porta(x, 'Entregador com quatro volumes', async () => {
      const b = await db.rpc(porA, 'batch_create', { p_tenant: A, p_courier: 'Carlos Entregador', p_carrier: 'Loja Exemplo', p_received_by_name: 'José Porteiro' }), it = [];
      for (let i = 1; i <= 3; i++) { const path = `${A}/batches/${b.id}/${String(i).padStart(32, '0')}.jpg`; await db.service("insert into storage.objects (bucket_id,name,owner) values ('tenant-private',$1,$2)", [path, porA]); it.push((await db.rpc(porA, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: sha(b.id + i) })).id); }
      await db.rpc(porA, 'batch_submit', { p_batch: b.id }); await db.service('select public.batch_claim_items(40, $1::uuid)', [b.id]); for (const i of [0, 1, 2]) await db.service("select public.batch_receive($1,$2,$3,'Loja Exemplo',$4)", [it[i], uA, `Pessoa ${'ABC'[i]}`, `BRX10000${i}ZZ`]);
      await x.nao('protocolo do lote sem a contagem física', act(porA, 'batch_receipt', 'issue', { batch_id: b.id, declared: 4 }), /volumes que você contou/); await x.nao('morador emite protocolo do lote', act(morA, 'batch_receipt', 'issue', { batch_id: b.id, declared: 4, physical: 3 }), NEGADO_PAPEL);
      const r = await x.sim('protocolo do lote com 4 declarados e 3 contados', act(porA, 'batch_receipt', 'issue', { batch_id: b.id, declared: 4, physical: 3 })); assert.deepEqual([r.state, r.custody, r.missing], ['divergente', 3, 1]); assert.match(r.code, /^L/); assert.equal(await x.n('packages where tenant_id=$1', [A]), 3, 'a falta não vira encomenda'); x.s.lote = r.id;
      x.alvo('batch_receipt', 'batch_receipt', 'resolve', { id: r.id, version: 1, outcome: 'falta_confirmada', note: 'Tentativa de fora' });
    });
    await x.M.porta(x, 'Carlos Dias', async () => {
      const r = await act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: 'Carlos Dias' }); assert.equal(r.notified, 1); await x.nao('visita entra sem aprovação', act(porA, 'visit_desk', 'enter', { id: r.id }), /aprovação/); await x.nao('vizinho aprova a visita', act(morA2, 'visit_approval', 'approve', { id: r.id }), /não encontrado/);
      await act(morA, 'visit_approval', 'approve', { id: r.id }); x.s.visita = (await x.sim('visita entra depois da aprovação do morador', act(porA, 'visit_desk', 'enter', { id: r.id }))).visit_id; x.alvo('portaria_plus', 'visit_desk', 'exit', { id: x.s.visita });
    });
    await turno(x, porA, 'start'); const { id } = await turno(x, porA, 'end', { p_note: 'Falta um volume do lote' }); await turno(x, porA2, 'start'); const v = await view(porA2, 'shift_digest'); assert(v.items.some((i) => i.ref === `visit:${x.s.visita}`), 'visita aberta no resumo'); assert(v.items.some((i) => i.kind === 'tarefa' && i.open), 'falta do lote no resumo');
    await x.nao('aceitar o turno sem abrir o resumo', act(porA2, 'shift_digest', 'ack', { id }), /Abra o resumo/); assert.equal((await x.sim('próximo turno aceita o resumo', act(porA2, 'shift_digest', 'ack', { id, seen: Object.fromEntries(v.items.map((i) => [i.ref, i.stamp])) }))).state, 'lida'); assert.equal((await x.one('select received_by from concierge_shifts where id=$1', [id])).received_by, porA2);
  },
  gestao: async (x) => {
    const { act, view, morA, morA2, sindA, uA } = x, p = await parcels(x), pk = await p.receive(uA); await p.deliver(pk); await x.nao('vizinho contesta a encomenda', act(morA2, 'parcels', 'dispute', { package_id: pk, reason: 'nao_recebi' }), /não encontrada/);
    const q = await act(morA, 'parcels', 'dispute', { package_id: pk, reason: 'nao_recebi' }); await x.nao('morador responde a própria contestação', act(morA, 'parcels', 'answer', { id: q.id, result: 'procedente', answer: 'Eu mesmo decido' }), NEGADO_PAPEL);
    x.alvo('portaria_plus', 'parcels', 'answer', { id: q.id, result: 'improcedente', answer: 'Resposta de fora' }); await x.sim('administração responde a contestação', act(sindA, 'parcels', 'answer', { id: q.id, result: 'improcedente', answer: 'Assinatura e foto conferidas' })); const d = (await view(morA, 'parcels')).disputes[0]; assert.deepEqual([d.state, d.answer], ['improcedente', 'Assinatura e foto conferidas']);
  },
  morador: async (x) => {
    const { act, view, morA, morA2, uA, uA2 } = x, reserva = (quem, u, extra = {}) => act(quem, 'booking', 'book', { resource_id: x.s.salao, unit_id: u, title: 'Aniversário', people: 20, starts_at: as(10), ends_at: as(14), accept_rules: true, ...extra });
    const r = await Promise.allSettled([reserva(morA, uA), reserva(morA2, uA2)]); assert.equal(r.filter((z) => z.status === 'fulfilled').length, 1, 'uma reserva por horário'); assert.match(r.find((z) => z.status === 'rejected').reason.message, /já reservado/); x.pode.push('um morador confirma o salão'); x.nega.push('segunda unidade no mesmo horário');
    const [g, o, ou] = r[0].status === 'fulfilled' ? [{ q: morA, id: r[0].value.id }, morA2, uA2] : [{ q: morA2, id: r[1].value.id }, morA, uA], f = await reserva(o, ou, { waitlist: true }); assert.equal(f.state, 'fila'); await x.nao('vizinho cancela a reserva alheia', act(o, 'booking', 'cancel', { id: g.id }), /não encontrada/); assert.doesNotMatch(JSON.stringify((await view(o, 'booking')).busy.map(({ resource_id, ...b }) => b)), /Aniversário|101/, 'ocupação alheia sem nome');
    await act(g.q, 'booking', 'cancel', { id: g.id }); assert.equal((await x.one('select state from bookings where id=$1', [f.id])).state, 'confirmada', 'a fila anda'); x.alvo('booking', 'booking', 'cancel', { id: f.id, reason: 'Tentativa de fora' });
  },
  errados: (x) => [['morador cadastra recurso da agenda', x.morA, 'booking', 'resource_save', { kind: 'espaco', name: 'Meu salão' }], ['morador abre o resumo do turno', x.morA, 'shift_digest', 'ack', { id: uuid(), seen: {} }]],
  alheio: ['lodging', 'rules_save', { allowed: true }, 'lodging_rules'],
  pausa: { modulo: 'booking', area: 'booking', quem: 'morA', tabela: 'bookings', acao: (x) => ['book', { resource_id: x.s.salao, unit_id: x.uA, title: 'Outra festa', people: 5, starts_at: as(10, 4), ends_at: as(12, 4), accept_rules: true }] },
};

const casas = {
  codigo: 'casas_loteamentos', modulos: ['occupancy', 'sites', 'booking'], itens: ['PP-03', 'PP-12', 'PP-30', 'PP-33'], resumo: 'guarita certa na entrada, saída pela segunda e obra restrita à quadra',
  preparar: async (x) => {
    const s = x.s; s.q1 = await setor(x, 'Quadra 1', 'quadra'); s.q2 = await setor(x, 'Quadra 2', 'quadra'); s.g1 = await posto(x, 'Guarita Norte'); s.g2 = await posto(x, 'Guarita Sul'); await liga(x, s.q1, [x.uA, x.uA3], [s.g1]); await liga(x, s.q2, [x.uA2], [s.g2]);
    s.obra = await recurso(x, { kind: 'obra', name: 'Obra na Quadra 2', documents: 'ART e lista de ajudantes', needs_approval: true, sector_id: s.q2 });
  },
  caso: async (x) => ({ unidade: x.uA2, posto: x.s.g2, pessoa: 'Tio Beto', problema: 'Cancela da Guarita Sul travada', ajuda: 'visita', morador: x.morA2 }),
  porteiro: async (x) => {
    const { act, porA, porA2, morA, morA2, sindA, uA, uA2, s } = x;
    await x.M.porta(x, 'Vera Visitante', async () => {
      const p = await convite(x, morA, uA, 'Vera Visitante'); await x.nao('entrada pela guarita que não atende a quadra', x.qr(p.qr, porA, { post_id: s.g2 }), /não atende o setor Quadra 1.*Guarita Norte/); assert.equal(await x.n('visitor_visits where pass_id=$1', [p.id]), 0);
      const v = await x.sim('entrada pela guarita da quadra', x.qr(p.qr, porA, { post_id: s.g1 })); assert.equal(v.state, 'dentro'); await x.sim('saída pela segunda guarita', act(porA2, 'visit_desk', 'exit', { id: v.id, post_id: s.g2 }));
      const r = await x.db.sql('select id, post_in, post_out, checked_out_at from visitor_visits where pass_id=$1', [p.id]); assert.equal(r.length, 1, 'a mesma visita'); assert.deepEqual([r[0].id, r[0].post_in, r[0].post_out], [v.id, s.g1, s.g2]); assert(r[0].checked_out_at); assert.equal((await act(porA, 'visit_desk', 'exit', { id: v.id, post_id: s.g1 })).replayed, true, 'repetir a saída não cria outra'); s.convite = p.id; x.alvo('portaria_plus', 'visit_desk', 'exit', { id: v.id });
    });
    await x.M.porta(x, 'Pedreiro da obra', async () => {
      const o = await act(morA2, 'booking', 'book', { resource_id: s.obra, unit_id: uA2, title: 'Muro dos fundos', starts_at: em(0.2), ends_at: em(4) }); await act(porA, 'booking', 'docs', { id: o.id, ok: true, note: 'ART conferida' }); await act(sindA, 'booking', 'approve', { id: o.id }); const g = await act(morA2, 'booking', 'guest_add', { id: o.id, name: 'Pedreiro Rui', kind: 'prestador' });
      await x.nao('prestador da obra entra pela outra quadra', x.qr(g.qr, porA, { post_id: s.g1 }), /não atende o setor Quadra 2/); assert.equal((await x.sim('prestador da obra entra só pela quadra da obra', x.qr(g.qr, porA, { post_id: s.g2 }))).state, 'dentro'); s.obraFeita = o.id; x.alvo('booking', 'booking', 'cancel', { id: o.id, reason: 'Tentativa de fora' });
    });
  },
  gestao: async (x) => {
    const { act, view, db, morA2, sindA, porA, uA, uA2, s } = x, o = await act(morA2, 'booking', 'book', { resource_id: s.obra, unit_id: uA2, title: 'Telhado', starts_at: as(9, 3), ends_at: as(12, 3) }); await x.nao('administração aprova obra sem documentação', act(sindA, 'booking', 'approve', { id: o.id }), /documentação/); await x.nao('porteiro aprova a obra', act(porA, 'booking', 'approve', { id: o.id }), NEGADO_PAPEL);
    assert.equal((await x.sim('administração recusa a obra sem documentação, com motivo', act(sindA, 'booking', 'refuse', { id: o.id, reason: 'Falta a ART do telhado' }))).state, 'recusada');
    // Exceção de trajeto com prazo e motivo; vencida, volta a negar.
    await x.nao('porteiro cria exceção de trajeto', act(porA, 'sites', 'route_save', { post_id: s.g2, sector_id: s.q1, allow: true, reason: 'Interdição da rua' }), /configurações/); await x.sim('exceção de trajeto com motivo e prazo', act(sindA, 'sites', 'route_save', { post_id: s.g2, sector_id: s.q1, allow: true, reason: 'Interdição da rua', valid_until: em(2) }));
    const rota = async () => (await view(porA, 'sites', { unit_id: uA, post_id: s.g2 })).route; assert.equal((await rota()).ok, true); db.setNow(em(3)); assert.equal((await rota()).ok, false, 'exceção vencida não vale'); db.setNow(null); x.nega.push('trajeto depois do prazo da exceção');
  },
  morador: async (x) => {
    const { act, view, morA, morA2, porA, uA, s } = x, pede = (nome) => act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: nome, post_id: s.g1 }), a = await pede('Vendedor Um'), b = await pede('Primo Caio');
    await x.sim('morador recusa a visita com motivo', act(morA, 'visit_approval', 'deny', { id: a.id, reason: 'Não conheço' })); await x.nao('visita recusada entra', act(porA, 'visit_desk', 'enter', { id: a.id, post_id: s.g1 }), /aprovação/); assert.equal((await view(porA, 'visit_desk')).requests.find((r) => r.id === a.id).deny_reason, 'Não conheço');
    await x.nao('morador de outra quadra autoriza', act(morA2, 'visit_approval', 'approve', { id: b.id }), /não encontrado/); await x.sim('morador autoriza a visita', act(morA, 'visit_approval', 'approve', { id: b.id })); await x.nao('morador muda a resposta já dada', act(morA, 'visit_approval', 'deny', { id: b.id }), /respondido/); assert.equal((await act(porA, 'visit_desk', 'enter', { id: b.id, post_id: s.g1 })).state, 'usada');
  },
  errados: (x) => [['morador cadastra guarita', x.morA, 'sites', 'post_save', { name: 'Minha guarita' }], ['porteiro cadastra quadra', x.porA, 'sites', 'sector_save', { name: 'Quadra 9', kind: 'quadra' }]],
  alheio: ['companies', 'company_save', { name: 'Empresa indevida' }, 'companies'],
  pausa: { modulo: 'booking', area: 'booking', quem: 'morA2', tabela: 'bookings', acao: (x) => ['book', { resource_id: x.s.obra, unit_id: x.uA2, title: 'Outra obra', starts_at: as(9, 5), ends_at: as(12, 5) }] },
};

const comercial = {
  codigo: 'comercial', modulos: ['business', 'meeting_desk', 'maintenance', 'task_credential'], itens: ['S3', 'S8', 'PP-32', 'PP-38'], resumo: 'reunião por empresa, crachá devolvido e troca de técnico',
  preparar: async (x) => { x.s.uB = await x.unit(x.A, 'C', '201'); x.s.alfa = await empresa(x, 'alfa', 'Alfa Ltda', x.uA3); x.s.beta = await empresa(x, 'beta', 'Beta SA', x.s.uB); },
  caso: async (x) => ({ unidade: x.uA3, pessoa: 'Cliente sem celular', problema: 'Catraca do lobby travada', ajuda: 'acesso', morador: x.s.alfa.host, semUnidade: true }),
  /** Reunião de Alfa em rascunho, montada pela recepção da própria empresa. */
  reuniao: (x, title, ini, fim, nomes) => x.act(x.s.alfa.rec, 'meeting_desk', 'draft', { company_id: x.s.alfa.id, host_id: x.s.alfa.hostP, title, starts_at: em(ini), ends_at: em(fim), rows: nomes.map((name) => ({ name, org: 'Cliente Exemplo' })) }),
  porteiro: async (x) => {
    const { act, view, porA, sindA, s } = x, visitas = await x.n('visitor_passes');
    await x.M.porta(x, 'Convidado da Alfa', async () => {
      const m = await comercial.reuniao(x, 'Apresentação', 0.2, 3, ['Convidado Um', 'Convidado Dois']); assert.equal(await x.n('visitor_passes'), visitas, 'rascunho não cria convite'); await x.nao('portaria aprova a reunião no lugar do anfitrião', act(porA, 'meeting_desk', 'approve', { id: m.id }), /anfitrião/);
      const qr = (await act(s.alfa.host, 'meeting_desk', 'approve', { id: m.id })).secret.find((q) => q.name === 'Convidado Um').qr, pessoa = (await view(porA, 'meeting_desk')).items.find((i) => i.id === m.id).people.find((p) => p.name === 'Convidado Um').id; await x.nao('crachá antes da entrada', act(porA, 'meeting_desk', 'badge', { id: m.id, person_id: pessoa }), /entrada antes/);
      const v = await x.sim('convidado entra pela reunião da empresa', x.qr(qr)); assert.equal(v.state, 'dentro'); const c = await act(porA, 'meeting_desk', 'badge', { id: m.id, person_id: pessoa }); await act(porA, 'visit_desk', 'exit', { id: v.id }); assert.deepEqual((await view(porA, 'meeting_desk')).badges.map((b) => [b.holder, b.left]), [['Convidado Um', true]], 'saiu com o crachá: pendência');
      await x.nao('outra empresa dá baixa no crachá', act(s.beta.rec, 'meeting_desk', 'badge_return', { badge_id: c.id }), /não encontrado/); assert.equal((await x.sim('crachá devolvido na portaria', act(porA, 'meeting_desk', 'badge_return', { badge_id: c.id }))).state, 'devolvido'); assert.equal((await view(porA, 'meeting_desk')).badges.length, 0); x.alvo('meeting_desk', 'meeting_desk', 'cancel', { id: m.id });
    });
    await x.M.porta(x, 'Técnico do ar-condicionado', async () => {
      const M = (a, d) => act(sindA, 'maintenance', a, d).then((r) => r.id), sup = await M('supplier_save', { name: 'Clima SA' }), o = await M('open', { title: 'Revisar ar do lobby' }); await M('quote', { id: o, supplier_id: sup, amount_cents: 1000 }); await M('approve', { id: o, quote_id: (await view(sindA, 'maintenance')).orders.find((z) => z.id === o).quotes[0].id });
      const c = await act(porA, 'task_credential', 'request', { order_id: o, unit_id: x.uA3, person: 'Téc. Nilo', doc4: '1234', place: 'Casa de máquinas', from: em(-0.5), until: em(6) }); await x.nao('portaria aprova a credencial do técnico', act(porA, 'task_credential', 'approve', { id: c.id }), /administração/); const qr = (await act(sindA, 'task_credential', 'approve', { id: c.id })).secret[0].qr;
      const t = await x.sim('portaria pede a troca do técnico', act(porA, 'task_credential', 'swap', { id: c.id, person: 'Téc. Olga', reason: 'Nilo adoeceu' })); assert.deepEqual([t.state, t.passes_revoked], ['pendente', 1]); await x.nao('técnico substituído usa a credencial antiga', x.qr(qr), /revogado/); Object.assign(s, { ordem: o, troca: t.id }); x.alvo('task_credential', 'task_credential', 'end', { id: t.id, reason: 'Tentativa de fora' });
    });
  },
  gestao: async (x) => {
    const { act, porA, sindA, s } = x; assert.equal(await x.n("visitor_passes p join pass_origins o on o.pass_id=p.id where p.status='active' and p.visitor_name='Téc. Olga'"), 0, 'substituta não herda acesso'); await x.nao('portaria libera a substituta', act(porA, 'task_credential', 'approve', { id: s.troca }), /administração/);
    const q = (await x.sim('administração aprova a técnica substituta', act(sindA, 'task_credential', 'approve', { id: s.troca }))).secret[0].qr; const v = await x.qr(q); assert.equal(v.state, 'dentro'); await act(porA, 'visit_desk', 'exit', { id: v.id }); await act(porA, 'maintenance', 'finish', { id: s.ordem, result: 'Filtros trocados' }); await x.nao('credencial depois da ordem concluída', x.qr(q), /revogado/);
  },
  morador: async (x) => {
    const { act, view, morA, s } = x, m = await comercial.reuniao(x, 'Contrato anual', 0.2, 2, ['Cliente Um']); for (const [t, u] of [['anfitrião de outra empresa aprova', s.beta.host], ['pessoa sem empresa aprova', morA]]) await x.nao(t, act(u, 'meeting_desk', 'approve', { id: m.id }), /não encontrada/);
    const q = (await x.sim('anfitrião aprova a própria reunião', act(s.alfa.host, 'meeting_desk', 'approve', { id: m.id }))).secret[0].qr, e = await act(s.alfa.host, 'meeting_desk', 'edit', { id: m.id, starts_at: em(0.1), ends_at: em(4) }); assert.deepEqual([e.state, e.passes_revoked], ['rascunho', 1], 'mudar o horário volta para aprovação'); await x.nao('convite do horário antigo', x.qr(q), /revogado/);
    const n = (await act(s.alfa.host, 'meeting_desk', 'approve', { id: m.id })).secret[0].qr; assert.equal((await x.qr(n)).state, 'dentro'); assert.doesNotMatch(JSON.stringify(await view(s.beta.host, 'meeting_desk')), /Contrato anual|Cliente Um|Alfa/, 'outra empresa não vê'); assert.deepEqual((await view(morA, 'meeting_desk')).items, []);
  },
  errados: (x) => [['morador cadastra empresa', x.morA, 'companies', 'company_save', { name: 'Minha empresa' }, /administração|permiss/i], ['anfitrião pede credencial de técnico', x.s.alfa.host, 'task_credential', 'request', { order_id: x.s.ordem }]],
  alheio: ['lodging', 'rules_save', { allowed: true }, 'lodging_rules'],
  pausa: { modulo: 'meeting_desk', area: 'meeting_desk', quem: (x) => x.s.alfa.rec, tabela: 'e75_meetings', acao: (x) => ['draft', { company_id: x.s.alfa.id, host_id: x.s.alfa.hostP, title: 'Outra pauta', starts_at: em(1), ends_at: em(2), rows: [{ name: 'Cliente Dois' }] }] },
};

const misto = {
  codigo: 'uso_misto', modulos: ['occupancy', 'sites', 'business', 'booking', 'event_planner'], itens: ['S4', 'PP-03', 'PP-30', 'PP-32'], resumo: 'visita ao comércio sem acesso à torre, evento e mudança em conflito',
  preparar: async (x) => {
    const s = x.s; s.torre = await setor(x, 'Torre residencial', 'torre'); s.lojas = await setor(x, 'Lojas', 'comercial'); s.social = await posto(x, 'Portaria social'); s.rua = await posto(x, 'Entrada das lojas', 'recepcao'); s.loja = await x.unit(x.A, 'L', '01'); await liga(x, s.torre, [x.uA, x.uA2], [s.social]); await liga(x, s.lojas, [s.loja], [s.rua]);
    s.padaria = await empresa(x, 'padaria', 'Padaria Sol', s.loja); s.salao = await recurso(x, { kind: 'espaco', name: 'Salão', capacity: 40, sector_id: s.torre }); s.elevador = await recurso(x, { kind: 'elevador', name: 'Elevador de serviço', sector_id: s.torre });
  },
  caso: async (x) => ({ unidade: x.s.loja, posto: x.s.rua, pessoa: 'Cliente da padaria', problema: 'Porta das lojas não fecha', ajuda: 'informacao', morador: null }),
  porteiro: async (x) => {
    const { act, porA, uA, s } = x;
    await x.M.porta(x, 'Fornecedor da padaria', async () => {
      const e = await act(s.padaria.rec, 'companies', 'expect', { company_id: s.padaria.id, name: 'Fornecedor Teo', until: em(3) }); await x.nao('visita do comércio usa a entrada da torre', x.qr(e.qr, porA, { post_id: s.social }), /não atende o setor Lojas/); const v = await x.sim('visita do comércio entra pelas lojas', x.qr(e.qr, porA, { post_id: s.rua })); assert.equal(v.state, 'dentro');
      await x.nao('visita do comércio segue das lojas para a torre', act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: 'Fornecedor Teo', post_id: s.rua }), /não atende o setor Torre residencial/); assert.equal(await x.n('visitor_visits where unit_id=$1', [uA]), 0, 'nenhum registro na torre'); assert.equal((await x.one('select unit_id from visitor_visits where id=$1', [v.id])).unit_id, s.loja); s.fornecedor = v.id; x.alvo('portaria_plus', 'visit_desk', 'exit', { id: v.id });
    });
  },
  gestao: async (x) => {
    const { act, view, morA, morA2, sindA, uA, uA2, s } = x, mud = await act(morA2, 'booking', 'book', { resource_id: s.elevador, unit_id: uA2, title: 'Mudança da família', starts_at: as(9), ends_at: as(12) }); assert.equal(mud.state, 'confirmada');
    const dados = (z = {}) => ({ kind: 'evento', title: 'Aniversário', resource_id: s.salao, extras: [s.elevador], people: 30, vehicles: 0, unit_id: uA, starts_at: as(10), ends_at: as(13), accept_rules: true, ...z }), conf = (q, z) => act(q, 'event_planner', 'confirm', dados(z)), n = await x.n('bookings');
    const c = await conf(morA); assert.deepEqual([c.state, c.id], ['conflito', null]); assert.equal(await x.n('bookings'), n, 'tudo ou nada: nem o salão fica preso'); assert.equal((await conf(sindA, { exception: 'Pedido da diretoria em ata' })).state, 'conflito', 'exceção não passa por cima da mudança'); x.nega.push('evento no mesmo elevador da mudança, até com exceção da administração');
    const pl = (await view(morA, 'event_planner', { preview: dados() })).plan; assert(pl.alternatives.length > 0); assert.doesNotMatch(JSON.stringify(pl), /família|B · 101/, 'conflito sem dizer de quem'); const ok = await x.sim('evento confirmado no horário alternativo sugerido', conf(morA, pl.alternatives[0])); assert.equal(ok.state, 'confirmada');
    await x.sim('administração bloqueia o elevador para vistoria', act(sindA, 'booking', 'block', { resource_id: s.elevador, starts_at: as(9, 6), ends_at: as(12, 6), reason: 'Vistoria anual' })); await x.nao('mudança em elevador bloqueado', act(morA2, 'booking', 'book', { resource_id: s.elevador, unit_id: uA2, title: 'Mudança dois', starts_at: as(10, 6), ends_at: as(11, 6) }), /Vistoria anual/); x.alvo('event_planner', 'event_planner', 'cancel', { id: ok.id });
  },
  morador: async (x) => {
    const { act, view, morA, porA, uA, s } = x, a = await act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: 'Madrinha Zoé', post_id: s.social }), b = await act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: 'Panfleteiro', post_id: s.social });
    await x.nao('lojista autoriza visita da torre', act(s.padaria.rec, 'visit_approval', 'approve', { id: a.id }), /não encontrado/); await x.sim('morador da torre autoriza a visita', act(morA, 'visit_approval', 'approve', { id: a.id })); assert.equal((await act(porA, 'visit_desk', 'enter', { id: a.id, post_id: s.social })).state, 'usada'); await act(morA, 'visit_approval', 'deny', { id: b.id, reason: 'Não autorizo' }); await x.nao('visita recusada pelo morador da torre', act(porA, 'visit_desk', 'enter', { id: b.id, post_id: s.social }), /aprovação/);
    await x.nao('morador abre as visitas da loja', view(morA, 'companies'), /Sem empresa/); assert.doesNotMatch(JSON.stringify(await view(morA, 'visit_approval')), /Teo/); assert.doesNotMatch(JSON.stringify(await view(s.padaria.rec, 'companies')), /Zoé|Panfleteiro/, 'loja não vê a torre');
  },
  errados: (x) => [['lojista altera setores', x.s.padaria.rec, 'sites', 'sector_save', { name: 'Lojas 2', kind: 'comercial' }], ['morador da torre registra visita da loja', x.morA, 'companies', 'expect', { company_id: x.s.padaria.id, name: 'Curioso', until: em(1) }, /não encontrada/]],
  alheio: ['lodging', 'rules_save', { allowed: true }, 'lodging_rules'],
  pausa: { modulo: 'event_planner', area: 'event_planner', quem: 'morA', tabela: 'bookings', acao: (x) => ['confirm', { kind: 'evento', title: 'Outro evento', resource_id: x.s.salao, extras: [], people: 10, vehicles: 0, unit_id: x.uA, starts_at: as(15, 8), ends_at: as(17, 8), accept_rules: true }] },
};

const temporada = {
  codigo: 'temporada', modulos: ['occupancy', 'lodging', 'calendar_review'], itens: ['S5', 'PP-34'], resumo: 'chegada do hóspede na janela, estadia alterada revoga o convite anterior e revisão',
  preparar: async (x) => { await x.nao('estadia antes da regra do condomínio', temporada.abrir(x, x.morA, x.uA, 1, 3), /não habilitou/); await x.act(x.sindA, 'lodging', 'rules_save', { allowed: true, needs_approval: true, max_guests: 3, max_nights: 10, checkin: '14:00', checkout: '12:00' }); },
  caso: async (x) => ({ unidade: x.uA2, pessoa: 'Hóspede sem código', problema: 'Hóspede chegou sem o convite', ajuda: 'acesso', morador: x.morA2 }),
  abrir: (x, quem, unit_id, a, b, guests = ['Hugo Hóspede']) => x.act(quem, 'lodging', 'open', { unit_id, checkin: dia(a), checkout: dia(b), guests }),
  porteiro: async (x) => {
    const { act, view, db, morA, sindA, porA, uA } = x;
    await x.M.porta(x, 'Hugo Hóspede', async () => {
      const e = await temporada.abrir(x, morA, uA, 1, 3); assert.deepEqual([e.state, e.secret], ['pendente', []]); await x.nao('convite de estadia não aprovada', act(morA, 'lodging', 'issue', { id: e.id }), /aguarda aprovação/); await act(sindA, 'lodging', 'approve', { id: e.id }); const qr = (await act(morA, 'lodging', 'issue', { id: e.id })).secret[0].qr;
      await x.nao('hóspede chega antes da janela', x.qr(qr), /ainda não/); db.setNow(as(15, 1)); const v = await x.sim('hóspede entra dentro da janela aprovada', x.qr(qr)); assert.equal(v.state, 'dentro'); assert.equal((await view(porA, 'lodging')).items.find((i) => i.id === e.id).guests[0].inside, true); await act(porA, 'visit_desk', 'exit', { id: v.id });
      db.setNow(as(13, 3)); await x.nao('hóspede volta depois do fim da estadia', x.qr(qr), /expirado/); db.setNow(null); x.s.estadia = e.id; x.alvo('lodging', 'lodging', 'cancel', { id: e.id });
    });
  },
  gestao: async (x) => {
    const { act, view, morA2, sindA, uA2 } = x, ev = (seq, b) => ({ uid: 'r1', rid: '', seq, status: 'confirmado', all_day: true, start: dia(10), end: dia(b), title: 'Reserva' }), conv = () => x.n("visitor_passes where status='active' and unit_id=$1", [uA2]), rev = async () => (await view(morA2, 'calendar_review')).reviews.filter((r) => r.state === 'pendente');
    const c = await act(morA2, 'calendar_review', 'import', { unit_id: uA2, name: 'Agenda do anfitrião', events: [ev(0, 12)] }); assert.equal(await x.n('stays where unit_id=$1', [uA2]), 0, 'calendário não cria estadia'); const r = (await rev())[0]; await x.nao('administração aceita a revisão no lugar do anfitrião', act(sindA, 'calendar_review', 'accept', { id: r.id, guests: ['Iara Hóspede'] }), /não encontrada/);
    assert.equal((await act(morA2, 'calendar_review', 'accept', { id: r.id, guests: ['Iara Hóspede'] })).stay, 'pendente'); const st = (await view(sindA, 'lodging')).items.find((i) => i.state === 'pendente'); await x.nao('anfitrião aprova a própria estadia', act(morA2, 'lodging', 'approve', { id: st.id }), NEGADO_PAPEL); await x.sim('administração aprova a estadia revista', act(sindA, 'lodging', 'approve', { id: st.id })); await act(morA2, 'lodging', 'issue', { id: st.id }); assert.equal(await conv(), 1);
    await act(morA2, 'calendar_review', 'import', { calendar_id: c.id, events: [ev(2, 15)] }); const maior = (await rev()).find((i) => i.kind === 'horario'); assert.equal(maior.widens, true); assert.equal((await view(sindA, 'lodging')).items.find((i) => i.id === st.id).checkout, dia(12), 'calendário não amplia sozinho'); assert.equal((await act(morA2, 'calendar_review', 'accept', { id: maior.id })).stay, 'pendente'); assert.equal(await conv(), 0, 'datas novas derrubam o convite');
    await x.nao('recusa da estadia sem motivo', act(sindA, 'lodging', 'refuse', { id: st.id }), /Motivo/); assert.equal((await x.sim('administração recusa a ampliação com motivo', act(sindA, 'lodging', 'refuse', { id: st.id, note: 'Período de obra na torre' }))).state, 'recusada'); assert.equal(await conv(), 0); x.alvo('calendar_review', 'calendar_review', 'end', { id: c.id });
  },
  morador: async (x) => {
    const { act, db, morA, morA2, sindA, uA } = x, e = await temporada.abrir(x, morA, uA, 5, 7, ['Nina Hóspede']); await act(sindA, 'lodging', 'approve', { id: e.id }); const q1 = (await act(morA, 'lodging', 'issue', { id: e.id })).secret[0].qr; await x.nao('vizinho altera a estadia', act(morA2, 'lodging', 'change', { id: e.id, checkout: dia(9) }), /não encontrada/);
    const c = await x.sim('anfitrião altera as datas', act(morA, 'lodging', 'change', { id: e.id, checkout: dia(8) })); assert.deepEqual([c.state, c.secret], ['pendente', []]); db.setNow(as(15, 5)); await x.nao('convite anterior depois da alteração', x.qr(q1), /revogado/); db.setNow(null);
    await act(sindA, 'lodging', 'approve', { id: e.id }); const q2 = (await act(morA, 'lodging', 'issue', { id: e.id })).secret[0].qr; db.setNow(as(15, 5)); const v = await x.qr(q2); assert.equal(v.state, 'dentro'); await act(x.porA, 'visit_desk', 'exit', { id: v.id }); db.setNow(null); assert.equal(await x.n('unit_memberships where unit_id=$1', [uA]), 1, 'hóspede não vira morador'); x.alvo('lodging', 'lodging', 'change', { id: e.id, checkout: dia(9) });
  },
  errados: (x) => [['morador muda a regra de hospedagem', x.morA, 'lodging', 'rules_save', { allowed: true, max_guests: 30 }], ['porteiro aprova estadia', x.porA, 'lodging', 'approve', { id: x.s.estadia }, /não encontrada|permiss/i]],
  alheio: ['companies', 'company_save', { name: 'Empresa indevida' }, 'companies'],
  pausa: { modulo: 'lodging', area: 'lodging', quem: 'morA', tabela: 'stays', acao: (x) => ['open', { unit_id: x.uA, checkin: dia(20), checkout: dia(22), guests: ['Hóspede Extra'] }] },
};

const industrial = {
  codigo: 'industrial_logistico', modulos: ['business', 'booking', 'dock_queue', 'patrol', 'maintenance'], itens: ['S6', 'PP-17', 'PP-35', 'PP-38'], resumo: 'previsão de doca, reagendamento e inspeção com um único chamado',
  preparar: async (x) => {
    const s = x.s; for (const t of ['tenant_memberships', 'unit_memberships']) await x.db.sql(`update ${t} set status='revoked' where tenant_id=$1 and user_id = any($2)`, [x.A, [x.morA, x.morA2]]); s.gama = await empresa(x, 'gama', 'Gama Log', x.uA3); s.d1 = await recurso(x, { kind: 'doca', name: 'Doca 1' }); s.d2 = await recurso(x, { kind: 'doca', name: 'Doca 2' });
    s.nivelador = (await x.act(x.sindA, 'maintenance', 'asset_save', { name: 'Nivelador da Doca 1', place: 'Doca 1' })).id; s.ronda = await x.act(x.sindA, 'patrol', 'route_save', { name: 'Inspeção das docas', weekdays: [0, 1, 2, 3, 4, 5, 6], time_from: '00:00', time_until: '23:59', points: [{ name: 'Doca 1' }] });
  },
  caso: async (x) => ({ unidade: x.uA3, pessoa: 'Motorista sem agenda', problema: 'Caminhão parado no portão de cargas', ajuda: 'acesso', morador: null }),
  porteiro: async (x) => {
    const { act, view, db, porA, porA2, s } = x, carga = (title, h) => act(s.gama.rec, 'booking', 'book', { resource_id: s.d1, company_id: s.gama.id, title, carrier: 'Transp X', starts_at: as(h), ends_at: as(h + 1) }), dq = (a, d) => act(porA, 'dock_queue', a, d), linha = async (id) => (await view(porA, 'dock_queue')).items.find((i) => i.id === id);
    await x.M.porta(x, 'Motorista da carga 500', async () => {
      const a = (await carga('Carga 500', 9)).id, b = (await carga('Carga 501', 10)).id; await x.nao('duas cargas na mesma janela da doca', carga('Carga 502', 9), /já reservado/); db.setNow(as(8)); const { secret } = await dq('link', { id: a }), antes = await x.abertos(), eta = (d) => db.service('select public.dock_link($1,$2,$3) r', [sha(secret), 'eta', d]).then((r) => r[0].r);
      const p = await x.sim('motorista informa a previsão pelo link da carga', eta({ eta_at: as(10.5), request: uuid() })); assert.equal(Date.parse(p.eta_at), Date.parse(as(10.5))); assert.deepEqual(await x.abertos(), antes, 'previsão não abre entrada'); const l = await linha(a); assert.deepEqual([l.cargo, l.late, l.eta_source], ['agendada', true, 'link']);
      await x.nao('reagendar para janela ocupada', dq('reschedule', { id: a, starts_at: as(10), reason: 'Atraso avisado' }), /já reservado/); await x.sim('carga atrasada reagendada para a doca livre', dq('reschedule', { id: a, starts_at: as(10.5), resource_id: s.d2, reason: 'Atraso avisado' })); const m = await linha(a); assert.deepEqual([m.dock, m.late], ['Doca 2', false]);
      db.setNow(as(10.5)); await x.nao('motorista sem identificação chega à doca', dq('cargo', { id: a, cargo: 'chegou' }), /identificação/); await dq('cargo', { id: a, cargo: 'chegou', driver: 'João Motorista', driver_doc4: '1234', plate: 'ABC1D23' }); await dq('cargo', { id: a, cargo: 'na_doca' }); await x.nao('carga concluída sem recebedor', dq('cargo', { id: a, cargo: 'concluida' }), /quem recebeu/);
      assert.equal((await x.sim('carga concluída com recebedor', dq('cargo', { id: a, cargo: 'concluida', receiver: 'Almoxarife Rui' }))).state, 'concluida'); db.setNow(null); s.carga = b; x.alvo('dock_queue', 'dock_queue', 'reschedule', { id: b, starts_at: as(15), reason: 'Tentativa de fora' }); x.alvo('booking', 'booking', 'cancel', { id: b, reason: 'Tentativa de fora' });
    });
    // Inspeção: a ronda acha o defeito, o operador da doca também relata; é um equipamento, um chamado.
    const r = await act(porA, 'patrol', 'start', { id: s.ronda.id }); await act(porA, 'patrol', 'check', { id: r.id, qr: s.ronda.secret[0].qr, ok: false, note: 'Nivelador não trava' }); assert.equal((await act(porA, 'patrol', 'finish', { id: r.id })).state, 'concluida'); const al = await x.one("select id from ops_alerts where kind='patrol.finding'"), oc = [await act(porA, 'alerts', 'to_incident', { id: al.id }), await act(porA2, 'alerts', 'to_incident', { id: al.id })]; assert.equal(oc[0].id, oc[1].id, 'uma ocorrência por achado');
    const falha = (q, title) => act(q, 'maintenance', 'open', { asset_id: s.nivelador, title, failure: true }), o1 = await x.sim('inspeção abre o chamado do equipamento', falha(porA, 'Nivelador não trava')), o2 = await falha(porA2, 'Rampa da Doca 1 solta'); assert.equal(o1.id, o2.id); assert.equal(await x.n('work_orders'), 1, 'um único chamado'); assert.equal((await view(porA, 'maintenance')).orders[0].occurrences, 2); x.nega.push('segundo chamado para o mesmo equipamento'); s.chamado = o1.id;
  },
  gestao: async (x) => {
    const { act, view, porA, sindA, s } = x, sup = (await act(sindA, 'maintenance', 'supplier_save', { name: 'Docas Técnicas' })).id; await act(porA, 'maintenance', 'quote', { id: s.chamado, supplier_id: sup, amount_cents: 80000 }); const q = (await view(sindA, 'maintenance')).orders.find((o) => o.id === s.chamado).quotes[0].id;
    await x.nao('portaria aprova a despesa do chamado', act(porA, 'maintenance', 'approve', { id: s.chamado, quote_id: q }), /administração/); await act(sindA, 'maintenance', 'limit_save', { limit_cents: 50000, quotes_required: 2 }); await x.nao('aprovar acima da alçada com uma cotação', act(sindA, 'maintenance', 'approve', { id: s.chamado, quote_id: q }), /ao menos 2/); const outro = (await act(sindA, 'maintenance', 'supplier_save', { name: 'Rampas Ltda' })).id; await act(porA, 'maintenance', 'quote', { id: s.chamado, supplier_id: outro, amount_cents: 90000 });
    assert.equal((await x.sim('administração aprova o chamado com as cotações da alçada', act(sindA, 'maintenance', 'approve', { id: s.chamado, quote_id: q }))).state, 'aprovada'); x.alvo('maintenance', 'maintenance', 'cancel', { id: s.chamado, result: 'Tentativa de fora' });
  },
  /** Não há morador neste segmento: a recusa é provada e a empresa autoriza por outro caminho. */
  morador: async (x) => {
    const { act, view, porA, morA, uA3, s } = x, r = await act(porA, 'visit_desk', 'request', { unit_id: uA3, visitor_name: 'Auditor Externo' }); assert.deepEqual([r.notified, r.assisted_only], [0, true], 'não há morador para avisar');
    for (const [t, a, ac, d] of [['conta sem vínculo responde visita', 'visit_approval', 'approve', { id: r.id }], ['conta sem vínculo reserva doca', 'booking', 'book', { resource_id: s.d1, unit_id: uA3, title: 'Carga minha', starts_at: as(16), ends_at: as(17) }]]) await x.nao(t, act(morA, a, ac, d), NEGADO_PAPEL); await x.nao('conta sem vínculo abre a agenda', view(morA, 'booking'), NEGADO_PAPEL);
    await x.nao('recepção da empresa responde como se fosse morador', act(s.gama.rec, 'visit_approval', 'approve', { id: r.id }), /não encontrado/); await x.nao('auditor entra sem resposta de ninguém', act(porA, 'visit_desk', 'enter', { id: r.id }), /aprovação/); await act(porA, 'visit_desk', 'assist', { id: r.id, approve: true, person: 'Recepção Gama', channel: 'telefone', verification: 'Ramal da empresa confirmado' }); assert.equal((await x.sim('empresa confirma por telefone e a portaria registra', act(porA, 'visit_desk', 'enter', { id: r.id }))).state, 'usada');
    const e = await x.sim('recepção da empresa registra quem espera', act(s.gama.rec, 'companies', 'expect', { company_id: s.gama.id, name: 'Perito Convidado', until: em(3) })); assert.equal((await x.qr(e.qr)).state, 'dentro');
  },
  errados: (x) => [['recepção da empresa opera a fila de docas', x.s.gama.rec, 'dock_queue', 'reschedule', { id: x.s.carga }], ['porteiro cria rota de inspeção', x.porA, 'patrol', 'route_save', { name: 'Rota extra' }, /configurações/]],
  alheio: ['lodging', 'rules_save', { allowed: true }, 'lodging_rules'],
  pausa: { modulo: 'dock_queue', area: 'dock_queue', quem: 'porA', tabela: 'e75_dock_links', acao: (x) => ['link', { id: x.s.carga }] },
};
const PERFIS = { vertical, casas, comercial, misto, temporada, industrial };

/* Verificações comuns às 24, sempre com os dados do segmento e do modo ---------------------------------------------- */
/** Implantação: perfil e modo no assistente, sugestão que não liga nada e aceite preso à etapa essencial. */
async function implantacao(x) {
  const { act, view, db, sindA, porA, A, P, M } = x, contrato = () => db.sql('select module_key, enabled from tenant_module_entitlements where tenant_id=$1 order by 1', [A]), antes = await contrato(), perfil = { profile: P.codigo, operation: M.operacao, use_suggestion: true };
  await x.nao('porteiro conduz a implantação', act(porA, 'setup', 'profile', perfil), /configurações/); assert.deepEqual((await x.sim('administração define perfil e modo', act(sindA, 'setup', 'profile', perfil))).granted, []); let v = await view(sindA, 'setup'); assert.deepEqual([v.profile, v.operation], [P.codigo, M.operacao]);
  assert.deepEqual(await contrato(), antes, 'sugestão não contrata'); const areas = await db.sql('select area, module_key from app.ops_areas where module_key = any($1) and not app.module_enabled($2, module_key) order by 1', [v.suggested, A]); assert(areas.length > 0, 'há sugestão ainda não contratada'); for (const a of areas) await assert.rejects(view(sindA, a.area), NAO_CONTRATADO, a.area); x.nega.push(`módulo só sugerido (${areas[0].module_key})`);
  const falta = v.steps.find((s) => s.key === M.essencial); assert(falta, 'etapa própria do modo'); for (const s of v.steps) if (s.key !== M.essencial) await act(sindA, 'setup', 'journey', { step: s.key, result: 'ok' });
  await x.nao(`aceite sem a etapa "${falta.label}"`, act(sindA, 'setup', 'accept', { name: 'Síndica Teste', aware: true }), new RegExp(`Conclua a jornada de teste: ${falta.label}`)); assert.equal((await view(sindA, 'setup')).accepted, null); await act(sindA, 'setup', 'journey', { step: falta.key, result: 'ok' });
  await assert.rejects(act(sindA, 'setup', 'accept', { name: 'Síndica Teste' }), /funções indisponíveis/); assert.equal((await x.sim('aceite depois da jornada completa', act(sindA, 'setup', 'accept', { name: 'Síndica Teste', aware: true }))).state, 'aceito'); v = await view(sindA, 'setup'); assert.equal(v.accepted.current, true); assert.deepEqual(await contrato(), antes, 'aceite também não contrata');
}

/** Chamada direta ao servidor: papel errado, módulo fora do contrato, pausa com a tela aberta, retomada e desligamento. */
async function rotaDireta(x) {
  const { act, view, A, P, M, sindA, porA } = x;
  for (const [t, quem, area, acao, dados, re = NEGADO_PAPEL] of P.errados(x)) await x.nao(t, act(quem, area, acao, dados), re);
  const [area, acao, dados, tabela] = P.alheio; await x.nao(`módulo de outro segmento (${area})`, act(sindA, area, acao, dados), NAO_CONTRATADO); assert.equal(await x.n(tabela), 0, 'nada gravado'); await x.nao(`módulo de outro modo (${M.fora})`, view(porA, M.fora), NAO_CONTRATADO);
  const z = P.pausa, quem = typeof z.quem === 'function' ? z.quem(x) : x[z.quem], nova = () => act(quem, z.area, ...z.acao(x)), n = await x.n(z.tabela); assert(n > 0, 'há histórico para preservar'); await view(quem, z.area);
  await x.pausar(z.modulo, true); await x.nao(`operação nova com ${z.modulo} pausado e a tela aberta`, nova(), NAO_CONTRATADO); await assert.rejects(view(quem, z.area), NAO_CONTRATADO); assert.equal(await x.n(z.tabela), n, 'pausa não apaga nem grava'); await x.pausar(z.modulo, false); await view(quem, z.area);
  await x.setModule(A, z.modulo, false); await x.nao(`operação nova com ${z.modulo} fora do contrato`, nova(), NAO_CONTRATADO); assert.equal(await x.n(z.tabela), n, 'desligar preserva o histórico'); await x.setModule(A, z.modulo, true); await x.sim(`operação volta com ${z.modulo} reativado`, nova()); assert((await x.n(z.tabela)) > n);
}

/** Impressão digital de tudo o que é do condomínio A. */
async function retrato(x) {
  const t = await x.db.sql("select c.relname t from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attname='tenant_id' and not a.attisdropped where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') order by 1"), out = {};
  for (const { t: n } of t) out[n] = (await x.db.sql(`select count(*)::int || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') h from public."${n}" x where tenant_id=$1`, [x.A]))[0].h;
  return out;
}
/** Pessoas de B com os identificadores verdadeiros de A, pelas duas portas: dentro de A e dentro do próprio condomínio. */
async function isolamento(x) {
  const { act, view, db, A, B, sindB, porB, morB, alvos } = x; assert(alvos.length >= 2, 'há registros reais de A'); for (const m of new Set([...COMUNS, ...alvos.map((a) => a.modulo), ...x.P.modulos])) await x.setModule(B, m, true);
  for (const { id } of alvos.map((a) => a.dados)) assert.match(id, /^[0-9a-f-]{36}$/); const antes = await retrato(x), ids = new RegExp(alvos.map((a) => a.dados.id).join('|'));
  for (const { area, acao, dados } of alvos) {
    for (const u of [sindB, porB, morB]) { await assert.rejects(act(u, area, acao, dados), NEGADO_PAPEL, `${area}/${acao} em A`); await assert.rejects(view(u, area), NEGADO_PAPEL, `${area} de A`); }
    await x.nao(`B usa em casa o registro de A (${area})`, act(sindB, area, acao, dados, { T: B }), /não encontrad|não reconhecid/i); assert.doesNotMatch(JSON.stringify(await view(sindB, area, {}, B)), ids, `${area} de B sem registro de A`);
  }
  for (const t of ['visitor_visits', 'visitor_passes', 'packages', 'units']) for (const u of [sindB, porB, morB]) assert.equal((await db.as(u, `select id from public.${t} where tenant_id=$1`, [A]).catch((e) => { assert.match(e.message, /permission denied/); return []; })).length, 0, `${t} lida por B`);
  assert.deepEqual(await retrato(x), antes, 'nenhuma linha de A mudou');
}

const PASSOS = {
  porteiro: (x) => x.P.porteiro(x),
  sindico: async (x) => { await implantacao(x); await x.P.gestao(x); },
  morador: (x) => x.P.morador(x), rota_direta: rotaDireta, isolamento, contingencia: (x) => x.M.contingencia(x),
};
for (const [perfil, P] of Object.entries(PERFIS)) for (const modo of Object.keys(MODOS)) {
  item(['PP-06', ...P.itens], `${perfil}/${modo} · ${P.resumo}`, async (t) => {
    const x = await cenario(perfil, modo), feito = Object.fromEntries(PARTES.map((k) => [k, 'NAO_EXECUTADO'])), falhas = []; await P.preparar(x); await x.M.abrir(x);
    for (const k of PARTES) await t.test(`${perfil}/${modo} · ${k}`, async () => { feito[k] = 'FALHOU'; const n = x.nega.length; try { await PASSOS[k](x); assert(x.nega.length > n, 'toda verificação prova ao menos uma recusa'); feito[k] = 'PASSOU'; } catch (e) { falhas.push(k); throw e; } finally { x.db.setNow(null); } });
    console.log(`CENARIO · ${perfil}/${modo} · ${PARTES.map((k) => `${k}=${feito[k]}`).join(' ')}`); console.log(`DETALHE · ${JSON.stringify({ combinacao: `${perfil}/${modo}`, permitido: x.pode, negado: x.nega, responsavel: x.resp, contingencia: x.cont })}`); assert.deepEqual(falhas, []);
  });
}
