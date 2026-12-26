// Correção de encomendas pelo síndico designado: mandato concedido só pelo responsável da plataforma (com
// autenticação recente) a um administrador ativo; em aberta troca unidade/destinatário/rastreio/transportadora
// revogando QR e links, retirando acesso e avisos da unidade anterior; finalizada só recebe retificação no
// histórico privado. Idempotência, conflito de versão, recusadas e rastreio legado preservados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();
const DENIED = /síndico designado|permission denied|42501/i;
const PLATFORM = /responsável da plataforma/;

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published=true');
  const emails = ['s@cor.invalid', 's2@cor.invalid', 'p@cor.invalid', 'ana@cor.invalid', 'bia@cor.invalid', 'b@cor.invalid', 'owner@cor.invalid', 'sup@cor.invalid'];
  const [sind, sind2, por, ana, bia, sindB, owner, support] = await Promise.all(emails.map((e) => db.createUser(e)));
  const prov = async (u, slug, doc) => (await db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: slug, p_slug: slug,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  const A = await prov(sind, 'cor-a', '11444777000161');
  const B = await prov(sindB, 'cor-b', '11222333000181');
  // Cenário de liberação imediata
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  const unit = async (u, t, label) => (await db.as(u, 'insert into units(tenant_id,label) values($1,$2) returning id', [t, label]))[0].id;
  const u101 = await unit(sind, A, '101'); const u102 = await unit(sind, A, '102'); const u103 = await unit(sind, A, '103');
  const uB = await unit(sindB, B, '201');
  for (const [u, email, role, un] of [[sind2, 's2@cor.invalid', 'admin', null], [por, 'p@cor.invalid', 'porteiro', null],
    [ana, 'ana@cor.invalid', 'morador', u101], [bia, 'bia@cor.invalid', 'morador', u102]]) {
    const inv = await db.rpc(sind, 'create_invitation', { p_tenant: A, p_email: email, p_role: role, p_unit: un, p_permissions: '{}' });
    await db.rpc(u, 'accept_invitation', { p_token: inv.token });
  }
  await db.sql("update profiles set full_name='Sônia Síndica' where id=$1", [sind]);
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email) values($1,$2,$3,'Ana','ana@cor.invalid',true)`, [A, u101, ana]);
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email) values($1,$2,$3,'Bia','bia@cor.invalid',true)`, [A, u102, bia]);
  await db.sql(`insert into platform_admins(user_id, role) values($1,'owner'),($2,'support')`, [owner, support]);

  // Como o PostgREST: claims completos com o horário do login (autenticação recente).
  const fresh = async (uid, fn, args, loginAt = new Date()) => {
    const keys = Object.keys(args);
    await db.raw.exec('begin');
    try {
      await db.raw.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
      await db.raw.query(`select set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ sub: uid, aal: 'aal1', amr: [{ method: 'password', timestamp: Math.floor(loginAt.getTime() / 1000) }] })]);
      await db.raw.exec('set local role authenticated');
      const r = await db.raw.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
      await db.raw.exec('commit');
      return r.rows[0].r;
    } catch (e) { await db.raw.exec('rollback'); throw e; }
  };
  // A data inclusiva do mandato é civil no fuso do condomínio. Perto da meia-noite UTC, ontem em UTC ainda pode ser hoje em São Paulo.
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const days = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 86400000).toISOString().slice(0,10);
  const designate = (user, tenant = A, until = days(30), reason = 'Síndico eleito em assembleia') =>
    fresh(owner, 'platform_package_mandate_set', { p_tenant: tenant, p_user: user, p_until: until, p_reason: reason });
  const revoke = (user, reason = 'Fim do mandato em assembleia') =>
    fresh(owner, 'platform_package_mandate_set', { p_tenant: A, p_user: user, p_until: null, p_reason: reason });
  const receive = (key, un, tracking) => db.rpc(por, 'receive_package', { p_tenant: A, p_idempotency_key: key, p_unit: un,
    p_tracking: tracking, p_carrier: 'Correios', p_courier: 'Teste' });
  const pkg = await receive('cor-key-0001', u101, 'BR-C1');
  const ctx = (u = sind, id = pkg.id, tenant = A) => db.rpc(u, 'package_correction_context', { p_tenant: tenant, p_package: id });
  const correct = (c, over = {}, u = sind, id = pkg.id) => fresh(u, 'package_correct', {
    p_tenant: A, p_package: id, p_version: c.version, p_request: uuid(), p_reason: 'Etiqueta indicava outra unidade',
    p_unit: c.unit_id, p_recipient: c.recipient_name, p_tracking: c.tracking_code, p_carrier: c.carrier, p_notify: false, ...over });
  const authorized = async (id) => (await db.service('select public.notification_is_authorized($1) ok', [id]))[0].ok;
  return { db, A, B, sind, sind2, por, ana, bia, sindB, owner, support, u101, u102, u103, uB, pkg, fresh, days, designate, revoke, receive, ctx, correct, authorized };
}

test('mandato: só o responsável da plataforma, com autenticação recente, para administrador ativo; vigência e revogação', async () => {
  const s = await setup();
  try {
    const args = { p_tenant: s.A, p_user: s.sind2, p_until: s.days(30), p_reason: 'Síndico eleito em assembleia' };
    await assert.rejects(s.fresh(s.support, 'platform_package_mandate_set', args), PLATFORM, 'suporte não designa');
    await assert.rejects(s.fresh(s.sind, 'platform_package_mandate_set', args), PLATFORM, 'administrador do condomínio não se designa');
    await assert.rejects(s.db.rpc(s.owner, 'platform_package_mandate_set', args), /Confirme sua senha/, 'sem autenticação recente');
    await assert.rejects(s.fresh(s.owner, 'platform_package_mandate_set', args, new Date(Date.now() - 10 * 60000)), /Confirme sua senha/);
    await assert.rejects(s.designate(s.por), /administrador ativo/, 'porteiro não recebe mandato');
    await assert.rejects(s.designate(s.sindB), /administrador ativo/, 'administrador de outro condomínio');
    await assert.rejects(s.designate(s.sind2, s.A, s.days(30), 'curto'), /motivo/);
    await assert.rejects(s.designate(s.sind2, s.A, s.days(-1)), /vigência/);
    await assert.rejects(s.designate(s.sind2, s.A, s.days(800)), /vigência/);
    await assert.rejects(s.db.rpc(s.support, 'platform_package_mandates', { p_tenant: s.A }), PLATFORM);

    const empty = await s.db.rpc(s.owner, 'platform_package_mandates', { p_tenant: s.A });
    assert.deepEqual(empty.mandates, [], 'nenhuma designação automática');
    assert.deepEqual(new Set(empty.admins.map((a) => a.user_id)), new Set([s.sind, s.sind2]));
    assert.equal(empty.admins.find((a) => a.user_id === s.sind).name, 'Sônia Síndica');
    await assert.rejects(s.ctx(s.sind), DENIED, 'sem mandato não corrige');

    const after = await s.designate(s.sind2);
    assert.equal(after.mandates.length, 1);
    assert.deepEqual(Object.keys(after.mandates[0]).sort(), ['ends_at', 'name', 'revoked_at', 'starts_at', 'user_id']);
    assert.equal(after.mandates[0].revoked_at, null);
    assert.equal(new Date(after.mandates[0].ends_at).toISOString(), `${s.days(31)}T03:00:00.000Z`, 'data inclusiva no fuso de São Paulo');
    assert.equal((await s.ctx(s.sind2)).finalized, false);
    await assert.rejects(s.ctx(s.sind), DENIED, 'só quem foi designado');

    // Nova designação da mesma pessoa substitui a anterior (registrada como revogada).
    const again = await s.designate(s.sind2, s.A, s.days(60));
    assert.equal(again.mandates.filter((m) => m.revoked_at === null).length, 1);
    const revoked = await s.revoke(s.sind2);
    assert.ok(revoked.mandates.every((m) => m.revoked_at !== null));
    await assert.rejects(s.ctx(s.sind2), DENIED, 'mandato revogado');
    await s.revoke(s.sind2); // segundo clique: sem efeito nem auditoria duplicada
    const [{ n: nRev }] = await s.db.sql(`select count(*)::int n from audit_logs where tenant_id=$1 and action='package_mandate.revoked'`, [s.A]);
    assert.equal(nRev, 1);
    const [{ n: nGrant }] = await s.db.sql(`select count(*)::int n from audit_logs where tenant_id=$1 and action='package_mandate.granted' and actor_id=$2`, [s.A, s.owner]);
    assert.equal(nGrant, 2);

    // Mandato vencido não autoriza.
    await s.designate(s.sind);
    assert.ok(await s.ctx(s.sind));
    await s.db.sql(`update app.package_correction_mandates set starts_at=now()-interval '3 days', ends_at=now()-interval '1 day' where user_id=$1`, [s.sind]);
    await assert.rejects(s.ctx(s.sind), DENIED, 'mandato vencido');
    // Administrador que perde o papel perde a autorização, mesmo com mandato vigente.
    await s.designate(s.sind2);
    await s.db.sql(`update tenant_memberships set role='porteiro' where tenant_id=$1 and user_id=$2`, [s.A, s.sind2]);
    await assert.rejects(s.ctx(s.sind2), DENIED, 'deixou de ser administrador');
  } finally { await s.db.raw.close(); }
});

test('acesso: sem mandato, porteiro, morador, outro condomínio, acesso direto e anônimo', async () => {
  const s = await setup();
  try {
    const c0 = { version: 'x', unit_id: s.u102, recipient_name: null, tracking_code: 'BR-C1', carrier: 'Correios' };
    await assert.rejects(s.correct(c0), DENIED, 'admin sem mandato');
    await s.designate(s.sind);
    await s.designate(s.sindB, s.B);
    const c = await s.ctx();
    for (const u of [s.por, s.ana, s.bia, s.sindB]) {
      await assert.rejects(s.ctx(u), DENIED);
      await assert.rejects(s.correct(c, { p_unit: s.u102 }, u), DENIED);
    }
    // Mandato do condomínio B não alcança encomenda de A, nem apontando o próprio condomínio.
    await assert.rejects(s.ctx(s.sindB, s.pkg.id, s.B), /não encontrada/);
    await assert.rejects(s.fresh(s.sindB, 'package_correct', { p_tenant: s.B, p_package: s.pkg.id, p_version: c.version, p_request: uuid(),
      p_reason: 'Tentativa entre condomínios', p_unit: s.uB, p_recipient: null, p_tracking: null, p_carrier: 'Correios', p_notify: false }), /não encontrada/);
    // Tabelas e funções internas fora do alcance direto.
    await assert.rejects(s.db.as(s.sind, 'select * from app.package_corrections'), /permission denied/);
    await assert.rejects(s.db.as(s.sind, 'select * from app.package_correction_mandates'), /permission denied/);
    await assert.rejects(s.db.as(s.sind, `insert into app.package_correction_mandates(tenant_id,user_id,starts_at,ends_at,grant_reason)
      values($1,$2,now(),now()+interval '1 day','Autodesignação direta')`, [s.A, s.sind2]), /permission denied/);
    await assert.rejects(s.db.as(s.sind, 'select app.package_correction_allowed($1)', [s.A]), /permission denied/);
    for (const f of ['public.package_correct(uuid,uuid,text,uuid,text,uuid,text,text,text,boolean)', 'public.package_correction_context(uuid,uuid)',
      'public.platform_package_mandates(uuid)', 'public.platform_package_mandate_set(uuid,uuid,date,text)']) {
      const [{ a }] = await s.db.sql(`select has_function_privilege('anon',$1,'execute') a`, [f]);
      assert.equal(a, false, f);
    }
    const [p] = await s.db.sql('select unit_id from packages where id=$1', [s.pkg.id]);
    assert.equal(p.unit_id, s.u101, 'nada mudou');
  } finally { await s.db.raw.close(); }
});

test('troca de unidade em aberta: QR e link revogados, acesso e avisos da unidade anterior retirados, aviso novo autorizado', async () => {
  const s = await setup();
  try {
    // Reaplicar a migration não duplica a cópia da guarda do outbox nem altera o comportamento.
    await s.db.applyMigration('20261220000200_package_corrections.sql');
    await s.db.applyMigration('20261220000200_package_corrections.sql');
    const [{ d }] = await s.db.sql(`select pg_get_functiondef('app.notification_allowed_before_corrections(public.notification_jobs)'::regprocedure) d`);
    assert.match(d, /notification_allowed_before_privacy/);
    await s.designate(s.sind);
    const tok = await s.db.rpc(s.ana, 'issue_pickup_token', { p_tenant: s.A, p_package: s.pkg.id });
    const code = 'a'.repeat(40);
    await s.db.sql(`insert into resident_bot_qr_links(code,tenant_id,package_id,token,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')`, [code, s.A, s.pkg.id, tok.token]);
    const [anaJob] = await s.db.sql(`select id, status from notification_jobs where ref_id=$1 and recipient='ana@cor.invalid'`, [s.pkg.id]);
    assert.equal(anaJob.status, 'queued');
    const inbox = async (u) => (await s.db.sql(`select count(*)::int n from notifications where package_id=$1 and user_id=$2`, [s.pkg.id, u]))[0].n;
    assert.equal(await inbox(s.ana), 1);
    const [before] = await s.db.sql('select status, storage_location_id, concierge_location_id, resident_release_at, received_at, notified_at, stored_at from packages where id=$1', [s.pkg.id]);

    const c = await s.ctx();
    assert.equal(c.finalized, false);
    assert.equal(typeof c.version, 'string');
    assert.ok(c.units.some((u) => u.id === s.u102 && u.label === '102'));
    assert.deepEqual(c.history, []);
    const r = await s.correct(c, { p_unit: s.u102, p_recipient: 'Bia Souza', p_notify: true });
    assert.equal(r.kind, 'corrected');
    assert.equal(r.replayed, false);

    const [p] = await s.db.sql('select unit_id, recipient_name, tracking_code, carrier from packages where id=$1', [s.pkg.id]);
    assert.deepEqual(p, { unit_id: s.u102, recipient_name: 'Bia Souza', tracking_code: 'BR-C1', carrier: 'Correios' });
    const [kept] = await s.db.sql('select status, storage_location_id, concierge_location_id, resident_release_at, received_at, notified_at, stored_at from packages where id=$1', [s.pkg.id]);
    const { resident_release_at: restarted, ...rest } = kept, { resident_release_at: first, ...untouched } = before;
    assert.deepEqual(rest, untouched, 'estado, guarda e horários não mudam');
    assert.ok(+restarted > +first, 'a espera do morador recomeça para a unidade nova (20261223000300; aqui o prazo do condomínio é zero)');
    // QR e link anteriores.
    await assert.rejects(s.db.rpc(s.por, 'lookup_pickup_token', { p_tenant: s.A, p_qr: tok.token }), /substituído/);
    const [{ r: link }] = await s.db.sql('select public.resident_bot_qr_open($1) r', [code]);
    assert.equal(link.token, undefined);
    assert.equal(link.unavailable, true);
    // Envio pendente da unidade anterior cancelado; aviso novo só para a unidade nova, autorizado.
    const [anaAfter] = await s.db.sql('select status from notification_jobs where id=$1', [anaJob.id]);
    assert.equal(anaAfter.status, 'disabled');
    assert.equal(await s.authorized(anaJob.id), false);
    const jobs = await s.db.sql(`select id, recipient, channel, ref_id from notification_jobs where ref_id like $1`, [`${s.pkg.id}:c:%`]);
    assert.ok(jobs.some((j) => j.channel === 'email' && j.recipient === 'bia@cor.invalid'));
    assert.ok(!jobs.some((j) => j.recipient === 'ana@cor.invalid' || j.recipient === s.ana));
    for (const j of jobs) assert.equal(await s.authorized(j.id), true, j.channel);
    // Central interna e visibilidade.
    assert.equal(await inbox(s.ana), 0);
    assert.equal(await inbox(s.bia), 1);
    assert.equal((await s.db.as(s.bia, 'select id from packages where id=$1', [s.pkg.id])).length, 1);
    assert.equal((await s.db.as(s.ana, 'select id from packages where id=$1', [s.pkg.id])).length, 0);
    assert.equal((await s.db.as(s.ana, 'select id from package_events where package_id=$1', [s.pkg.id])).length, 0);
    const fresh = await s.db.rpc(s.bia, 'issue_pickup_token', { p_tenant: s.A, p_package: s.pkg.id });
    assert.ok((await s.db.rpc(s.por, 'lookup_pickup_token', { p_tenant: s.A, p_qr: fresh.token })).id, 'QR da unidade nova vale');
    // Evento sem valores; antes/depois só na auditoria e no histórico privado.
    const [ev] = await s.db.sql(`select type, data from package_events where package_id=$1 order by id desc limit 1`, [s.pkg.id]);
    assert.equal(ev.type, 'corrected');
    assert.deepEqual(ev.data.fields, ['unit_id', 'recipient_name']);
    assert.equal(ev.data.before, undefined);
    const [au] = await s.db.sql(`select data from audit_logs where action='package.corrected' and target_id=$1`, [s.pkg.id]);
    assert.ok(au.data.correction_id);
    for(const k of ['reason','before','after']) assert.equal(au.data[k],undefined,'valores e motivo somente na trilha privada');
    assert.equal(au.data.cancelled_jobs >= 1 && au.data.revoked_qr === 1 && au.data.revoked_links === 1 && au.data.removed_inbox === 1, true);
    const h = (await s.ctx()).history;
    assert.equal(h.length, 1);
    assert.deepEqual([h[0].kind, h[0].reason, h[0].before.unit, h[0].after.unit, h[0].after.recipient_name], ['corrected', 'Etiqueta indicava outra unidade', '101', '102', 'Bia Souza']);
  } finally { await s.db.raw.close(); }
});

test('volta à unidade anterior: aviso com chave da nova correção; o da troca anterior deixa de valer', async () => {
  const s = await setup();
  try {
    await s.designate(s.sind);
    const [orig] = await s.db.sql(`select id from notification_jobs where ref_id=$1 and recipient='ana@cor.invalid'`, [s.pkg.id]);
    await s.correct(await s.ctx(), { p_unit: s.u102, p_notify: true });
    const [toBia] = await s.db.sql(`select id, ref_id from notification_jobs where ref_id like $1 and recipient='bia@cor.invalid'`, [`${s.pkg.id}:c:%`]);
    assert.equal(await s.authorized(toBia.id), true);
    await s.correct(await s.ctx(), { p_unit: s.u101, p_notify: true, p_reason: 'Conferido: era mesmo da 101' });
    const [biaAfter] = await s.db.sql('select status from notification_jobs where id=$1', [toBia.id]);
    assert.equal(biaAfter.status, 'disabled');
    assert.equal(await s.authorized(toBia.id), false);
    const anaNew = await s.db.sql(`select id, ref_id from notification_jobs where ref_id like $1 and recipient='ana@cor.invalid'`, [`${s.pkg.id}:c:%`]);
    assert.equal(anaNew.length, 1, 'aviso novo para a volta');
    assert.notEqual(anaNew[0].ref_id, toBia.ref_id);
    assert.equal(await s.authorized(anaNew[0].id), true);
    assert.equal((await s.db.sql('select status from notification_jobs where id=$1', [orig.id]))[0].status, 'disabled', 'o aviso original não é reaberto');
    // Chave forjada com a correção antiga (que levou para a 102) é descartada pela guarda.
    const forged = await s.db.sql(`insert into notification_jobs(tenant_id,event,channel,recipient,ref_id,payload)
      values($1,'package_received','email','ana@cor.invalid',$2,jsonb_build_object('package_id',$3::text)) returning id`, [s.A, toBia.ref_id, s.pkg.id]);
    assert.equal(forged.length, 0);
    assert.equal((await s.db.sql(`select count(*)::int n from notifications where package_id=$1 and user_id=$2`, [s.pkg.id, s.ana]))[0].n, 1);
    assert.equal((await s.db.sql(`select count(*)::int n from notifications where package_id=$1 and user_id=$2`, [s.pkg.id, s.bia]))[0].n, 0);
    // Nem a chamada direta pode ignorar a confirmação do novo aviso.
    const n0 = (await s.db.sql(`select count(*)::int n from notification_jobs where ref_id like $1`, [`${s.pkg.id}:%`]))[0].n;
    await assert.rejects(s.correct(await s.ctx(), { p_unit: s.u102, p_reason: 'Tentativa sem confirmação' }), /Confirme a troca/);
    await s.db.sql("update notification_jobs set status='sending',locked_until=now()+interval '2 minutes' where id=$1",[anaNew[0].id]);
    await assert.rejects(s.correct(await s.ctx(), {p_unit:s.u102,p_notify:true}),/envio em andamento/);
    assert.equal((await s.ctx()).unit_id,s.u101);
    assert.equal((await s.db.sql(`select count(*)::int n from notification_jobs where ref_id like $1`, [`${s.pkg.id}:%`]))[0].n, n0);
  } finally { await s.db.raw.close(); }
});

test('lote já confirmado: corrigir a unidade do volume sem criar outro nem alterar a leitura original', async () => {
  const s=await setup();
  try {
    await s.designate(s.sind);
    const [{id:b}]=await s.db.sql("insert into package_batches(tenant_id,created_by,courier_name,received_by_name,status) values ($1,$2,'Equipe','Portaria','done') returning id",[s.A,s.por]);
    const [{id:i}]=await s.db.sql(`insert into package_batch_items(batch_id,tenant_id,position,photo_path,label_sha256,status,package_id,unit_id,ocr)
      values ($1,$2,1,'simulado',repeat('d',64),'done',$3,$4,'{"unit":"101"}') returning id`,[b,s.A,s.pkg.id,s.u101]);
    await s.correct(await s.ctx(),{p_unit:s.u102,p_notify:true});
    const [out]=await s.db.sql('select unit_id,package_id,status,ocr from package_batch_items where id=$1',[i]);
    assert.deepEqual(out,{unit_id:s.u102,package_id:s.pkg.id,status:'done',ocr:{unit:'101'}});
    assert.equal((await s.db.sql('select count(*)::int n from packages where tenant_id=$1',[s.A]))[0].n,1);
  } finally {await s.db.raw.close()}
});

test('idempotência, dois cliques e alteração concorrente', async () => {
  const s = await setup();
  try {
    await s.designate(s.sind);
    const c = await s.ctx();
    const args = { p_tenant: s.A, p_package: s.pkg.id, p_version: c.version, p_request: uuid(), p_reason: 'Transportadora registrada errada',
      p_unit: c.unit_id, p_recipient: null, p_tracking: c.tracking_code, p_carrier: 'Loggi', p_notify: false };
    await assert.rejects(s.db.rpc(s.sind, 'package_correct', args), /Confirme sua senha/);
    const r1 = await s.fresh(s.sind, 'package_correct', args);
    const r2 = await s.fresh(s.sind, 'package_correct', args);
    assert.equal(r1.replayed, false);
    assert.deepEqual([r2.kind, r2.replayed], ['corrected', true]);
    assert.equal((await s.db.sql(`select count(*)::int n from app.package_corrections where package_id=$1`, [s.pkg.id]))[0].n, 1);
    assert.equal((await s.db.sql(`select count(*)::int n from audit_logs where action='package.corrected' and target_id=$1`, [s.pkg.id]))[0].n, 1);
    await assert.rejects(s.fresh(s.sind, 'package_correct', { ...args, p_carrier: 'Jadlog' }), /já foi usada/);
    await assert.rejects(s.db.rpc(s.sind2, 'package_correct', args), DENIED);
    // Versão antiga (outra correção já aconteceu): conflito, sem sobrescrever.
    await assert.rejects(s.correct(c, { p_carrier: 'Jadlog' }), /mudou/);
    assert.equal((await s.db.sql('select carrier from packages where id=$1', [s.pkg.id]))[0].carrier, 'Loggi');
    // Alteração por outro caminho (rastreio legado) também invalida a versão aberta.
    const c2 = await s.ctx();
    await s.db.rpc(s.sind, 'package_edit_tracking', { p_tenant: s.A, p_package: s.pkg.id, p_expected: 'BR-C1', p_tracking: 'BR-C2' });
    await assert.rejects(s.correct(c2, { p_recipient: 'Ana' }), /mudou/);
    await assert.rejects(s.correct(await s.ctx()), /Nenhuma alteração/);
  } finally { await s.db.raw.close(); }
});

test('retirada simultânea e finalizada: só retificação no histórico, comprovante e baixa intactos', async () => {
  const s = await setup();
  try {
    await s.designate(s.sind);
    const open = await s.ctx();
    const sig = `${s.A}/packages/${s.pkg.id}/signature-abcdef12.png`;
    const photo = `${s.A}/packages/${s.pkg.id}/handover-abcdef12.jpg`;
    for (const path of [sig, photo]) await s.db.service("insert into storage.objects(bucket_id,name,owner) values('tenant-private',$1,$2)", [path, s.por]);
    await s.db.rpc(s.por, 'deliver_package', { p_tenant: s.A, p_package: s.pkg.id, p_request: uuid(), p_qr: null, p_picked_up_by: 'Ana',
      p_recipient_kind: 'morador', p_signature_path: sig, p_item_photo_path: photo, p_manual_reason: 'Morador sem celular para mostrar o QR' });
    await assert.rejects(s.correct(open, { p_unit: s.u102 }), /mudou/, 'versão de antes da retirada');
    const c = await s.ctx();
    assert.equal(c.finalized, true);
    await assert.rejects(s.db.rpc(s.sind,'package_edit_tracking',{p_tenant:s.A,p_package:s.pkg.id,p_expected:c.tracking_code,p_tracking:'FINAL'}), /retificação/);
    const rowBefore = (await s.db.sql('select to_jsonb(p) j from packages p where id=$1', [s.pkg.id]))[0].j;
    const recBefore = await s.db.sql('select id, protocol, snapshot, issued_at from receipts where package_id=$1', [s.pkg.id]);
    const attBefore = await s.db.sql('select id, object_path from package_attachments where package_id=$1 order by id', [s.pkg.id]);
    const jobsBefore = (await s.db.sql(`select count(*)::int n from notification_jobs where payload->>'package_id'=$1`, [s.pkg.id]))[0].n;
    await assert.rejects(s.correct(c, { p_unit: s.u102, p_notify: true }), /aviso só/);
    const r = await s.correct(c, { p_unit: s.u102, p_recipient: 'Bia Souza', p_reason: 'Registro apontava a unidade errada' });
    assert.deepEqual([r.kind, r.replayed], ['rectified', false]);
    assert.deepEqual((await s.db.sql('select to_jsonb(p) j from packages p where id=$1', [s.pkg.id]))[0].j, rowBefore, 'baixa não muda');
    assert.deepEqual(await s.db.sql('select id, protocol, snapshot, issued_at from receipts where package_id=$1', [s.pkg.id]), recBefore);
    assert.deepEqual(await s.db.sql('select id, object_path from package_attachments where package_id=$1 order by id', [s.pkg.id]), attBefore);
    assert.equal((await s.db.sql(`select count(*)::int n from notification_jobs where payload->>'package_id'=$1`, [s.pkg.id]))[0].n, jobsBefore, 'nada reenviado');
    assert.equal((await s.db.as(s.bia, 'select id from packages where id=$1', [s.pkg.id])).length, 0, 'sem reabrir nem mudar visibilidade');
    const [ev] = await s.db.sql(`select type, data from package_events where package_id=$1 order by id desc limit 1`, [s.pkg.id]);
    assert.deepEqual([ev.type, ev.data.before], ['rectified', undefined]);
    const h = (await s.ctx()).history;
    assert.deepEqual([h.length, h[0].kind, h[0].after.unit_id, h[0].before.unit_id], [1, 'rectified', s.u102, s.u101]);
    await assert.rejects(s.db.sql(`update app.package_corrections set reason='Reescrito depois' where package_id=$1`, [s.pkg.id]), /./, 'histórico append-only');
  } finally { await s.db.raw.close(); }
});

test('validações, recusada preservada e fluxos legados sem permissão nova', async () => {
  const s = await setup();
  try {
    await s.designate(s.sind);
    const c = await s.ctx();
    await assert.rejects(s.correct(c, { p_unit: s.u102, p_reason: 'curto' }), /motivo/);
    await assert.rejects(s.correct(c, { p_unit: s.uB }), /unidade ativa/);
    await s.db.sql('update units set active=false where id=$1', [s.u103]);
    await assert.rejects(s.correct(c, { p_unit: s.u103 }), /unidade ativa/);
    await assert.rejects(s.correct(c, { p_unit: null }), /unidade/);
    await assert.rejects(s.correct(c, { p_carrier: 'Loggi', p_notify: true }), /aviso só/);
    await assert.rejects(s.correct(c, { p_recipient: 'x'.repeat(121) }), /destinatário/);
    await assert.rejects(s.correct(c, { p_tracking: 'BR\nC1' }), /rastreio/);
    await assert.rejects(s.correct(c, { p_carrier: ' ' }), /transportadora/);
    await s.receive('cor-key-0002', s.u102, 'BR-DUP');
    await assert.rejects(s.correct(c, { p_tracking: 'br-dup' }), /rastreio/, 'duplicidade de rastreio em aberto');
    assert.equal((await s.db.sql(`select count(*)::int n from app.package_corrections`))[0].n, 0, 'nenhuma tentativa gravou');

    // Recusada: troca de unidade fica no fluxo próprio; outros campos podem ser corrigidos sem desfazer a recusa.
    await s.db.rpc(s.ana, 'resident_reject_package', { p_tenant: s.A, p_package: s.pkg.id, p_reason: 'wrong_unit', p_note: null });
    const rc = await s.ctx();
    assert.equal(rc.rejected, true);
    await assert.rejects(s.correct(rc, { p_unit: s.u102 }), /recusada/);
    await s.correct(rc, { p_recipient: 'Destinatário conferido' });
    assert.notEqual((await s.db.sql('select rejected_at from packages where id=$1', [s.pkg.id]))[0].rejected_at, null);
    const red = await s.db.rpc(s.por, 'package_redirect_rejected', { p_tenant: s.A, p_package: s.pkg.id, p_unit: s.u102, p_reason: 'Etiqueta era da unidade 102' });
    assert.equal(red.redirected, true, 'porteiro segue trocando recusadas');
    // Rastreio legado: administração sem mandato continua editando; porteiro continua sem acesso.
    const t = await s.db.rpc(s.sind2, 'package_edit_tracking', { p_tenant: s.A, p_package: s.pkg.id, p_expected: 'BR-C1', p_tracking: 'BR-C9' });
    assert.equal(t, 'BR-C9');
    await assert.rejects(s.db.rpc(s.por, 'package_edit_tracking', { p_tenant: s.A, p_package: s.pkg.id, p_expected: 'BR-C9', p_tracking: 'BR-C8' }), /administração/);
  } finally { await s.db.raw.close(); }
});
