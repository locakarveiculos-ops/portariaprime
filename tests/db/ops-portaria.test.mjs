import { world, item, denied, assert, uuid } from './ops-fixture.mjs';

/** Encomenda real pelas RPCs de sempre (guarda, QR, assinatura e foto), com liberação imediata neste cenário. */
export async function parcels(w) {
  const { db, A, sindA, porA } = w;
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  const loc = (await db.sql('select id from concierge_locations where tenant_id=$1', [A]))[0].id;
  const [{ id: shelf }] = await db.as(sindA, "insert into storage_locations (tenant_id, concierge_location_id, code, capacity) values ($1,$2,'A1',50) returning id", [A, loc]);
  const receive = async (unit, by = porA) => (await db.rpc(by, 'receive_and_store', { p_tenant: A, p_idempotency_key: uuid(), p_unit: unit, p_tracking: null, p_carrier: 'Correios', p_recipient: null, p_notes: null, p_storage_location: shelf, p_courier: 'Entregador Teste' })).id;
  const file = async (pkg, kind, ext, by) => { const path = `${A}/packages/${pkg}/${kind}-${uuid()}.${ext}`; await db.sql("insert into storage.objects (bucket_id,name,owner) values ('tenant-private',$1,$2)", [path, by]); return path; };
  const deliver = async (pkg, { by = porA, qr = null, request = uuid(), reason = qr ? null : 'Morador sem celular, documento conferido' } = {}) =>
    db.rpc(by, 'deliver_package', { p_tenant: A, p_package: pkg, p_request: request, p_qr: qr, p_picked_up_by: 'Maria Teste', p_recipient_kind: 'morador', p_signature_path: await file(pkg, 'signature', 'png', by), p_item_photo_path: await file(pkg, 'handover', 'jpg', by), p_manual_reason: reason });
  return { receive, deliver, shelf };
}

item(['PP-08', 'PP-07'], 'três volumes: dois retirados, um devolvido; avisos certos, saldo fecha e contestação vira pendência', async () => {
  const w = await world(); const { db, A, uA, morA, morA2, porA, porA2, view, act } = w; const p = await parcels(w);
  await db.sql("insert into resident_contacts (tenant_id,unit_id,user_id,name,email) values ($1,$2,$3,'Morador A','ma@pm.invalid')", [A, uA, morA]);
  const [a, b, c] = [await p.receive(uA), await p.receive(uA), await p.receive(uA)];
  const qr = (await db.rpc(morA, 'issue_pickup_token', { p_tenant: A, p_package: a })).qr;
  const both = await Promise.allSettled([p.deliver(a, { qr }), p.deliver(a, { by: porA2, qr })]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'totem e telefone ao mesmo tempo: uma retirada · ' + both.map((x) => x.reason?.message ?? JSON.stringify(x.value)).join(' | '));
  // Sem smartphone: conferência assistida registrada e retirada com a mesma prova.
  await denied(act(porA, 'assist', 'check', { unit_id: uA, person: 'Maria Teste', method: 'documento_com_foto', purpose: 'retirada', packages: [b], reason: 'curto' }), /caracteres/);
  await denied(act(porA, 'assist', 'check', { unit_id: w.uA2, person: 'Maria Teste', method: 'documento_com_foto', purpose: 'retirada', packages: [b], reason: 'Morador sem smartphone' }), /outra unidade/);
  await act(porA, 'assist', 'check', { unit_id: uA, person: 'Maria Teste', method: 'documento_com_foto', purpose: 'retirada', packages: [b], reason: 'Morador sem smartphone' });
  assert.equal((await view(porA, 'assist', { unit_id: uA })).unit.waiting.length, 2);
  const rb = await p.deliver(b); assert.match(rb.protocol, /^PP-/);
  await db.rpc(porA, 'resolve_package', { p_tenant: A, p_package: c, p_status: 'DEVOLVIDA', p_reason: 'Recusada pelo morador' });
  assert.deepEqual((await view(porA, 'parcels')).balance, { received: 3, waiting: 0, picked: 2, returned: 1, lost: 0, cancelled: 0 });
  const jobs = await db.sql("select event, count(*)::int n from notification_jobs where tenant_id=$1 and channel='email' and event like 'package%' group by 1 order by 1", [A]);
  assert.deepEqual(jobs, [{ event: 'package_picked_up', n: 2 }, { event: 'package_received', n: 3 }]);
  assert.equal((await w.one('select count(*)::int n from receipts where tenant_id=$1', [A])).n, 2);
  // Contestação: só a própria unidade, uma por vez, com resposta.
  await denied(act(morA2, 'parcels', 'dispute', { package_id: b, reason: 'nao_recebi' }), /não encontrada/);
  const q = await act(morA, 'parcels', 'dispute', { package_id: b, reason: 'nao_recebi' });
  await denied(act(morA, 'parcels', 'dispute', { package_id: b, reason: 'nao_recebi' }), /conflito/);
  assert((await view(porA, 'handover')).items.some((i) => i.kind === 'encomenda' && i.urgent));
  await denied(act(morA, 'parcels', 'answer', { id: q.id, result: 'improcedente', answer: 'Tentativa indevida' }));
  await act(porA, 'parcels', 'answer', { id: q.id, result: 'improcedente', answer: 'Assinatura e foto conferidas' });
  assert.equal((await view(morA, 'parcels')).disputes[0].state, 'improcedente'); assert.equal((await view(morA, 'parcels')).balance, null);
});

item('PP-12', 'aprovação no app, alternativa assistida, QR único apresentado em duas guaritas, vencido, bloqueado, saída dupla e restrição comercial', async () => {
  const w = await world(); const { db, A, uA, morA, morA2, porA, porA2, sindA, view, act } = w;
  const req = (extra = {}) => act(porA, 'visit_desk', 'request', { unit_id: uA, visitor_name: 'Carlos Dias', kind: 'visita', ...extra });
  const r = await req(); assert.equal(r.notified, 1);
  assert.doesNotMatch((await w.one("select payload::text||recipient t from notification_jobs where event='ops_notice'")).t, /Carlos/, 'nada pessoal na tela bloqueada');
  await denied(act(porA, 'visit_desk', 'enter', { id: r.id }), /aprovação/); await denied(act(morA2, 'visit_approval', 'approve', { id: r.id }), /não encontrado/);
  await act(morA, 'visit_approval', 'approve', { id: r.id }); await denied(act(morA, 'visit_approval', 'deny', { id: r.id }), /respondido/);
  const e = await Promise.allSettled([act(porA, 'visit_desk', 'enter', { id: r.id }), act(porA2, 'visit_desk', 'enter', { id: r.id })]);
  assert.equal(e.filter((x) => x.status === 'fulfilled').length, 1);
  const visit = e.find((x) => x.status === 'fulfilled').value.visit_id;
  const o1 = await act(porA, 'visit_desk', 'exit', { id: visit }), o2 = await act(porA2, 'visit_desk', 'exit', { id: visit }); assert.equal(o1.replayed, false); assert.equal(o2.replayed, true);
  // Recusa com motivo; morador ausente -> atendimento assistido com conferência; pedido vencido.
  const n = await req({ visitor_name: 'Vendedor Um' }); await act(morA, 'visit_approval', 'deny', { id: n.id, reason: 'Não conheço' }); assert.equal((await view(porA, 'visit_desk')).requests.find((x) => x.id === n.id).deny_reason, 'Não conheço');
  const s = await req({ visitor_name: 'Avó Lina' }); await denied(act(porA, 'visit_desk', 'assist', { id: s.id, approve: true, person: 'Dona Rita', channel: 'interfone' }), /identidade/);
  await act(porA, 'visit_desk', 'assist', { id: s.id, approve: true, person: 'Dona Rita', channel: 'interfone', verification: 'Voz reconhecida e unidade confirmada' }); await act(porA, 'visit_desk', 'enter', { id: s.id });
  const old = await req({ visitor_name: 'Atrasado Silva' }); db.setNow(new Date(Date.now() + 6 * 60e3).toISOString()); await denied(act(morA, 'visit_approval', 'approve', { id: old.id }), /venceu/); await denied(act(porA, 'visit_desk', 'enter', { id: old.id }), /vencido/); db.setNow(null);
  // Convite QR de uso único em duas guaritas.
  const [g1, g2] = [(await act(sindA, 'sites', 'post_save', { name: 'Norte' })).id, (await act(sindA, 'sites', 'post_save', { name: 'Sul' })).id];
  const pass = await db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Joana Convidada' });
  const two = await Promise.allSettled([act(porA, 'visit_desk', 'qr', { qr: pass.qr, post_id: g1 }), act(porA2, 'visit_desk', 'qr', { qr: pass.qr, post_id: g2 })]);
  assert.equal(two.filter((x) => x.status === 'fulfilled').length, 1); assert.equal((await w.one('select count(*)::int n from visitor_visits where pass_id=$1', [pass.id])).n, 1);
  const v = await w.one('select id, post_in from visitor_visits where pass_id=$1', [pass.id]); await act(porA2, 'visit_desk', 'exit', { id: v.id, post_id: v.post_in === g1 ? g2 : g1 });
  const done = await w.one('select post_in, post_out from visitor_visits where id=$1', [v.id]); assert.notEqual(done.post_in, done.post_out, 'saída por outra guarita encerra a mesma visita');
  const exp = await db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Tardio', p_valid_until: new Date(Date.now() + 3600e3).toISOString() });
  db.setNow(new Date(Date.now() + 7200e3).toISOString()); await denied(act(porA, 'visit_desk', 'qr', { qr: exp.qr }), /expirado/); db.setNow(null);
  // Bloqueado: negado, registrado e sem consumir.
  const blk = await db.rpc(morA, 'visitor_pass_create', { p_tenant: A, p_unit: uA, p_name: 'Joana Convidada' }); const prof = await w.one("select id from visitor_profiles where full_name='Joana Convidada'");
  await db.rpc(sindA, 'visitor_profile_block', { p_tenant: A, p_profile: prof.id, p_blocked: true, p_reason: 'Conduta anterior' });
  assert.equal((await act(porA, 'visit_desk', 'qr', { qr: blk.qr })).state, 'negada'); assert.equal((await w.one('select uses from visitor_passes where id=$1', [blk.id])).uses, 0);
  // Assinatura restrita: nada novo entra, a saída continua.
  const inside = await req({ visitor_name: 'Ainda Dentro' }); await act(morA, 'visit_approval', 'approve', { id: inside.id }); const iv = await act(porA, 'visit_desk', 'enter', { id: inside.id });
  await db.sql("update subscriptions set status='suspended' where tenant_id=$1", [A]); await denied(req(), /restrito/); await act(porA, 'visit_desk', 'exit', { id: iv.visit_id });
});

item('PP-13', 'terça vale, quarta não; feriado, exceção, virada da meia-noite, revogação e saída após o fim', async () => {
  const w = await world(); const { db, uA, porA, sindA, morA, view, act } = w; const at = (s) => db.setNow(s);
  const g = await act(morA, 'visit_approval', 'provider_save', { unit_id: uA, name: 'Bruna Diarista', company: 'Limpa Bem', weekdays: [2], time_from: '08:00', time_until: '17:00', valid_from: '2026-12-01', valid_until: '2027-05-31', exceptions: ['2027-01-12'] });
  at('2026-12-29T13:00:00Z'); const v = await act(porA, 'visit_desk', 'provider_enter', { id: g.id }); assert.equal(v.state, 'dentro'); await act(porA, 'visit_desk', 'exit', { id: v.id });
  at('2026-12-30T13:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: g.id }), /Fora do dia/);
  at('2026-12-29T21:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: g.id }), /Fora do dia/);
  await act(sindA, 'visit_desk', 'holiday', { day: '2027-01-05', name: 'Feriado local' }); at('2027-01-05T13:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: g.id }), /Feriado/);
  at('2027-01-12T13:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: g.id }), /excluída/); at('2027-06-01T13:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: g.id }), /vencida/);
  // Vigia noturno: terça 22h às 6h entra 1h da quarta (hora local) e continua visível até sair.
  const n = await act(porA, 'visit_desk', 'provider_save', { unit_id: uA, name: 'Ivo Noturno', weekdays: [2], time_from: '22:00', time_until: '06:00', valid_from: '2026-12-01', valid_until: '2027-03-01' });
  at('2026-12-30T04:00:00Z'); const nv = await act(porA, 'visit_desk', 'provider_enter', { id: n.id }); assert.equal(nv.state, 'dentro');
  await denied(act(porA, 'visit_desk', 'provider_enter', { id: n.id }), /já está/);
  await act(morA, 'visit_approval', 'provider_revoke', { id: n.id }); at('2026-12-31T20:00:00Z');
  const desk = await view(porA, 'visit_desk'); const still = desk.inside.find((x) => x.name === 'Ivo Noturno'); assert(still, 'visível depois da meia-noite e da revogação'); assert.equal(still.overstay, true);
  assert.equal((await act(porA, 'visit_desk', 'exit', { id: nv.id })).state, 'saiu'); at('2027-01-06T04:00:00Z'); await denied(act(porA, 'visit_desk', 'provider_enter', { id: n.id }), /revogada/); at(null);
  assert.equal((await w.one("select count(*)::int n from visitor_profiles where full_name='Bruna Diarista'")).n, 1, 'sem recadastro');
});

item('PP-14', 'troca de turno mantém visita aberta, encomenda contestada e chamado urgente, com responsável, prazo e leitura', async () => {
  const w = await world(); const { db, A, uA, morA, porA, porA2, view, act } = w; const p = await parcels(w);
  await db.rpc(porA, 'concierge_shift_start', { p_tenant: A }); await db.rpc(porA, 'visitor_entry', { p_tenant: A, p_idempotency_key: uuid(), p_unit: uA, p_name: 'Visita Aberta', p_authorized_by: 'Morador' });
  const pkg = await p.receive(uA); await act(morA, 'parcels', 'dispute', { package_id: pkg, reason: 'avariada' }); await act(porA, 'cases', 'open', { title: 'Portão travado', severity: 'alta', category: 'manutencao' });
  await db.rpc(porA, 'concierge_shift_end', { p_tenant: A, p_note: 'Atenção ao portão' }); await db.rpc(porA2, 'concierge_shift_start', { p_tenant: A });
  const h = await view(porA2, 'handover'); assert.deepEqual(new Set(h.items.map((i) => i.kind)), new Set(['visita', 'encomenda', 'ocorrencia'])); assert(h.items.every((i) => i.due_at), 'todas com prazo'); assert.equal(h.last.formal, true); assert.equal(h.last.received_at, null);
  const visit = h.items.find((i) => i.kind === 'visita'); await act(porA2, 'handover', 'assign', { ref: visit.ref, user_id: porA2, due_at: new Date(Date.now() + 3600e3).toISOString() });
  await act(porA2, 'handover', 'ack', { id: h.last.id }); const h2 = await view(porA2, 'handover'); assert.equal(h2.last.received_by, 'pa2'); assert.equal(h2.items.find((i) => i.ref === visit.ref).owner, 'pa2');
  // Assumir sem passagem formal fica visível.
  await db.rpc(porA, 'concierge_shift_start', { p_tenant: A }); assert.equal((await view(porA, 'handover')).last.formal, false);
  const s = await db.rpc(porA, 'concierge_search', { p_tenant: A, p_query: 'A 101' }); assert.equal(s.units.length >= 1, true); await denied(view(morA, 'handover'));
});

item('PP-15', 'urgente sem aceite chega ao substituto; morador vê só a resposta pública; reabertura e transferência mantêm a trilha; anexo inacessível a terceiro', async () => {
  const w = await world(); const { db, A, uA, morA, morA2, porA, porA2, sindA, view, act, tick } = w;
  await act(sindA, 'alerts', 'duty_add', { user_id: porA, position: 1 }); await act(sindA, 'alerts', 'duty_add', { user_id: porA2, position: 2 });
  const path = `${A}/requests/${'a'.repeat(32)}.jpg`; await db.sql("insert into storage.objects (bucket_id,name,owner) values ('ops-files',$1,$2)", [path, morA]);
  const r = await act(morA, 'requests', 'open', { unit_id: uA, title: 'Vazamento na garagem', severity: 'alta', category: 'manutencao', files: [{ path, name: 'foto.jpg' }] });
  let c = (await view(porA, 'cases')).items[0]; assert.equal(c.assignee, 'pa');
  db.setNow(new Date(Date.now() + 11 * 60e3).toISOString()); assert.equal((await tick()).tick_cases, 1); assert.equal((await tick()).tick_cases, 0, 'escala uma vez'); db.setNow(null);
  c = (await view(porA2, 'cases')).items[0]; assert.equal(c.assignee, 'pa2'); assert.equal(c.state, 'escalonada');
  await act(porA2, 'cases', 'accept', { id: r.id }); await denied(act(porA, 'cases', 'accept', { id: r.id }), /assumida/); await act(porA2, 'cases', 'note', { id: r.id, body: 'Suspeita da unidade 102' }); await act(porA2, 'cases', 'reply', { id: r.id, body: 'Equipe a caminho' });
  await act(porA2, 'cases', 'transfer', { id: r.id, user_id: porA, reason: 'Fim do turno' });
  const mine = (await view(morA, 'requests')).items[0]; assert.deepEqual(mine.notes.map((n) => n.body), ['Equipe a caminho']); assert.equal(mine.assignee, null); assert.doesNotMatch(JSON.stringify(mine), /· 102|pa2/);
  assert.equal((await view(morA2, 'requests')).items.length, 0);
  const can = (u) => db.as(u, "select count(*)::int n from storage.objects where bucket_id='ops-files' and name=$1", [path]).then((x) => x[0].n); assert.equal(await can(morA), 1); assert.equal(await can(porA), 1); assert.equal(await can(morA2), 0); assert.equal(await can(w.porB), 0);
  await act(porA, 'cases', 'close', { id: r.id, resolution: 'Registro trocado' }); await act(porA, 'cases', 'reopen', { id: r.id, reason: 'Voltou a vazar' });
  const log = (await view(porA, 'cases')).items[0]; assert.equal(log.reopened, 1); assert(log.notes.filter((n) => n.kind === 'mudanca').length >= 5); await denied(db.sql("update incident_notes set body='x'"), /append-only/);
});

item('PP-10', 'criado, enviado, entregue e falha final separados; provedor volta sem repetir; canal alternativo só se permitido; callback invertido não regride', async () => {
  const w = await world(); const { db, A, uA, morA, porA, sindA, view, act } = w; const p = await parcels(w);
  await db.sql("insert into resident_contacts (tenant_id,unit_id,user_id,name,email,phone) values ($1,$2,$3,'Morador A','ma@pm.invalid','+5511988887777')", [A, uA, morA]);
  await p.receive(uA); const job = (ch) => w.one("select * from notification_jobs where tenant_id=$1 and channel=$2 and event='package_received'", [A, ch]);
  let wa = await job('whatsapp'); if (!wa) { const em = await job('email'); wa = await w.one("insert into notification_jobs (tenant_id,event,channel,recipient,ref_id,payload) values ($1,'package_received','whatsapp','+5511988887777',$2,$3) returning *", [A, em.ref_id, em.payload]); }
  const stage = async (id) => (await w.one('select app.notice_stage(j) s from notification_jobs j where id=$1', [id])).s; assert.equal(await stage(wa.id), 'criado');
  const finish = (st, err = null) => db.service("select public.complete_notification_job($1,$2,null,$3)", [wa.id, st, err]);
  await db.sql("update notification_jobs set status='sending', attempts=1 where id=$1", [wa.id]); await finish('failed', 'provedor fora'); assert.equal(await stage(wa.id), 'tentando_de_novo');
  await db.sql("update notification_jobs set status='sending', attempts=2 where id=$1", [wa.id]); await finish('accepted'); assert.equal(await stage(wa.id), 'enviado', 'aceito pelo provedor não é entrega');
  await db.sql("insert into app.meta_package_dispatch (job_id,tenant_id,phone_id,wamid) values ($1,$2,'1','wamid.TESTE00000001')", [wa.id, A]);
  const cb = (s) => db.service("select public.meta_package_receipt('1','wamid.TESTE00000001',$1,null)", [s]); await cb('read'); await cb('delivered'); await cb('read'); assert.equal(await stage(wa.id), 'lido');
  // Falha final com alternativa: o e-mail já saiu, então nenhum segundo aviso é criado e vira contato humano.
  await p.receive(uA); const w2 = await w.one("select * from notification_jobs where channel='email' order by created_at desc limit 1"); const f = await w.one("insert into notification_jobs (tenant_id,event,channel,recipient,ref_id,payload,status,attempts) values ($1,'package_received','whatsapp','+5511988887777',$2,$3,'failed',5) on conflict (tenant_id,event,ref_id,recipient,channel) do update set status='failed', attempts=5 returning *", [A, w2.ref_id, w2.payload]);
  assert.equal((await act(porA, 'notices', 'fallback', { id: f.id })).state, 'sem_canal'); assert.equal((await w.one("select count(*)::int n from notification_jobs where channel='email' and ref_id=$1", [w2.ref_id])).n, 1);
  await db.sql("delete from notification_jobs where id=$1", [w2.id]); assert.equal((await act(porA, 'notices', 'fallback', { id: f.id })).state, 'redirecionado'); assert.equal((await act(porA, 'notices', 'fallback', { id: f.id })).state, 'sem_canal', 'repetir não duplica');
  await act(sindA, 'notices', 'assign', { id: f.id, user_id: porA }); const v = await view(porA, 'notices'); assert.equal(v.queue.find((x) => x.id === f.id).owner, 'pa'); assert(!JSON.stringify(v).includes('988887777'), 'destinatário mascarado');
  await db.sql("update resident_contacts set notify_email=false"); await db.sql("delete from notification_jobs where channel='email'"); assert.equal((await act(porA, 'notices', 'fallback', { id: f.id })).state, 'sem_canal', 'desistência respeitada'); await denied(view(morA, 'notices'));
});
