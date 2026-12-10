// Encomenda recusada pelo morador: a equipe troca para a unidade certa (aviso só para a nova unidade, QR antigo
// revogado) ou desfaz a recusa; devolver continua em resolve_package. Morador e outro condomínio não alteram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

async function setup() {
  const db = await createDb();
  await db.sql('update plans set published=true');
  const [sind, por, ana, bia, sindB] = await Promise.all(['s@red.invalid', 'p@red.invalid', 'ana@red.invalid', 'bia@red.invalid', 'b@red.invalid'].map((e) => db.createUser(e)));
  const prov = async (u, slug, doc) => (await db.rpc(u, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: slug, p_slug: slug,
    p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  const A = await prov(sind, 'red-a', '11444777000161');
  const B = await prov(sindB, 'red-b', '11222333000181');
  await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [A]);
  const [{ id: u101 }] = await db.as(sind, "insert into units(tenant_id,label) values($1,'101') returning id", [A]);
  const [{ id: u102 }] = await db.as(sind, "insert into units(tenant_id,label) values($1,'102') returning id", [A]);
  const [{ id: uB }] = await db.as(sindB, "insert into units(tenant_id,label) values($1,'201') returning id", [B]);
  for (const [u, email, role, unit] of [[por, 'p@red.invalid', 'porteiro', null], [ana, 'ana@red.invalid', 'morador', u101], [bia, 'bia@red.invalid', 'morador', u102]]) {
    const inv = await db.rpc(sind, 'create_invitation', { p_tenant: A, p_email: email, p_role: role, p_unit: unit, p_permissions: '{}' });
    await db.rpc(u, 'accept_invitation', { p_token: inv.token });
  }
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email) values($1,$2,$3,'Bia','bia@red.invalid',true)`, [A, u102, bia]);
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email) values($1,$2,$3,'Ana','ana@red.invalid',true)`, [A, u101, ana]);
  const pkg = await db.rpc(por, 'receive_package', { p_tenant: A, p_idempotency_key: 'red-key-0001', p_unit: u101, p_tracking: 'BR1', p_carrier: 'Correios', p_courier: 'Teste' });
  await db.rpc(ana, 'resident_reject_package', { p_tenant: A, p_package: pkg.id, p_reason: 'wrong_unit', p_note: null });
  const redirect = (u, unit, reason = 'Etiqueta era da unidade 102') => db.rpc(u, 'package_redirect_rejected', { p_tenant: A, p_package: pkg.id, p_unit: unit, p_reason: reason });
  return { db, A, B, sind, por, ana, bia, sindB, u101, u102, uB, pkg, redirect };
}

test('porteiro troca para a unidade certa: recusa limpa, aviso só para a unidade nova, histórico e auditoria', async () => {
  const s = await setup();
  try {
    const r = await s.redirect(s.por, s.u102);
    assert.equal(r.redirected, true);
    const [p] = await s.db.sql('select unit_id, rejected_at, rejection_reason, status from packages where id=$1', [s.pkg.id]);
    assert.deepEqual([p.unit_id, p.rejected_at, p.rejection_reason, p.status], [s.u102, null, null, 'RECEBIDA']);
    const jobs = await s.db.sql(`select id, channel, recipient from notification_jobs where tenant_id=$1 and event='package_received' and ref_id=$2`, [s.A, `${s.pkg.id}:u:${s.u102}`]);
    assert.ok(jobs.some((j) => j.channel === 'email' && j.recipient === 'bia@red.invalid'), 'Bia (102) recebe o aviso');
    assert.ok(!jobs.some((j) => j.recipient === 'ana@red.invalid'), 'Ana (101) não recebe');
    for (const j of jobs) assert.equal((await s.db.service('select public.notification_is_authorized($1) ok', [j.id]))[0].ok, true, j.channel);
    // Bia vê a encomenda; Ana não.
    assert.equal((await s.db.as(s.bia, 'select id from packages where id=$1', [s.pkg.id])).length, 1);
    assert.equal((await s.db.as(s.ana, 'select id from packages where id=$1', [s.pkg.id])).length, 0);
    const [ev] = await s.db.sql(`select type from package_events where package_id=$1 order by created_at desc limit 1`, [s.pkg.id]);
    assert.equal(ev.type, 'redirected');
    const [{ n }] = await s.db.sql(`select count(*)::int n from audit_logs where action='package.redirected' and target_id=$1`, [s.pkg.id]);
    assert.equal(n, 1);
  } finally { await s.db.raw.close(); }
});

test('aviso antigo da unidade anterior não é autorizado depois da troca', async () => {
  const s = await setup();
  try {
    await s.redirect(s.por, s.u102);
    const [old] = await s.db.sql(`select id from notification_jobs where tenant_id=$1 and event='package_received' and ref_id=$2 and recipient='ana@red.invalid'`, [s.A, s.pkg.id]);
    assert.ok(old, 'o aviso original da Ana existe');
    assert.equal((await s.db.service('select public.notification_is_authorized($1) ok', [old.id]))[0].ok, false);
    // Chave forjada: a guarda de destinatário descarta o aviso (unidade que não é a atual, ou contato de outra unidade).
    const forge = async (unit, recipient) => (await s.db.sql(`insert into notification_jobs(tenant_id,event,channel,recipient,ref_id,payload)
      values($1,'package_received','email',$2,$3,jsonb_build_object('package_id',$4::text)) returning id`, [s.A, recipient, `${s.pkg.id}:u:${unit}`, s.pkg.id])).length;
    assert.equal(await forge(s.u101, 'ana@red.invalid'), 0, 'unidade antiga na chave');
    assert.equal(await forge(s.u102, 'ana@red.invalid'), 0, 'Ana não é contato da unidade nova');
    assert.equal(await forge(s.u102, 'outro@red.invalid'), 0, 'e-mail que não é contato');
  } finally { await s.db.raw.close(); }
});

test('desfazer a recusa mantém a unidade e não manda aviso novo', async () => {
  const s = await setup();
  try {
    const r = await s.redirect(s.sind, s.u101, 'Morador recusou por engano');
    assert.equal(r.redirected, false);
    const [p] = await s.db.sql('select unit_id, rejected_at from packages where id=$1', [s.pkg.id]);
    assert.deepEqual([p.unit_id, p.rejected_at], [s.u101, null]);
    const [{ n }] = await s.db.sql(`select count(*)::int n from notification_jobs where ref_id like $1`, [`${s.pkg.id}:u:%`]);
    assert.equal(n, 0);
  } finally { await s.db.raw.close(); }
});

test('regras: motivo, só recusadas pendentes, unidade do mesmo condomínio, e quem pode', async () => {
  const s = await setup();
  try {
    await assert.rejects(s.redirect(s.por, s.u102, 'curto'), /motivo/i);
    await assert.rejects(s.redirect(s.por, s.uB), /unidade ativa deste condomínio/);
    await assert.rejects(s.redirect(s.bia, s.u102), /permiss|42501|restrit|não autoriz/i, 'morador não altera');
    await assert.rejects(s.db.rpc(s.sindB, 'package_redirect_rejected', { p_tenant: s.A, p_package: s.pkg.id, p_unit: s.u102, p_reason: 'Outro condomínio tentando' }), /permiss|42501|restrit|não autoriz/i);
    await s.redirect(s.por, s.u102);
    await assert.rejects(s.redirect(s.por, s.u101), /não foi recusada/, 'depois de resolvida, não troca de novo sem nova recusa');
    const [p] = await s.db.sql(`select has_function_privilege('anon','public.package_redirect_rejected(uuid,uuid,uuid,text)','execute') a`);
    assert.equal(p.a, false);
  } finally { await s.db.raw.close(); }
});
