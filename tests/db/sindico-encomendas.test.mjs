// Síndico nas encomendas da portaria: corrige transportadora sem mandato nem senha, avisa as paradas há mais de 72 h por
// WhatsApp, e-mail, push e app (um por dia), e reabre exceção registrada por engano. Porteiro, morador e outro condomínio não.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const uuid = () => crypto.randomUUID();
async function setup() {
  const db = await createDb(); await db.sql('update plans set published=true');
  const [sind, por, ana, bia, sindB] = await Promise.all(['s', 'p', 'ana', 'bia', 'b'].map((k) => db.createUser(`${k}@enc.invalid`)));
  const prov = async (u, slug, doc) => (await db.rpc(u, 'provision_tenant', { p_request_id: uuid(), p_name: slug, p_slug: slug, p_document: doc, p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' })).tenant_id;
  const A = await prov(sind, 'enc-a', '11444777000161'), B = await prov(sindB, 'enc-b', '11222333000181');
  await db.sql('update tenant_settings set resident_release_minutes=0, reminder_enabled=true, reminder_start_hour=0, reminder_end_hour=24, reminder_after_hours=1, reminder_interval_hours=12, reminder_max=2 where tenant_id=$1', [A]);
  const unit = async (label) => (await db.as(sind, 'insert into units(tenant_id,label) values($1,$2) returning id', [A, label]))[0].id;
  const u101 = await unit('101'), u102 = await unit('102');
  for (const [u, email, role, un] of [[por, 'p@enc.invalid', 'porteiro', null], [ana, 'ana@enc.invalid', 'morador', u101]]) {
    const inv = await db.rpc(sind, 'create_invitation', { p_tenant: A, p_email: email, p_role: role, p_unit: un, p_permissions: '{}' }); await db.rpc(u, 'accept_invitation', { p_token: inv.token });
  }
  await db.sql(`insert into resident_contacts(tenant_id,unit_id,user_id,name,email,notify_email,phone,notify_whatsapp) values($1,$2,$3,'Ana','ana@enc.invalid',true,'+5511988887777',true)`, [A, u101, ana]);
  const receive = (k, un = u101) => db.rpc(por, 'receive_package', { p_tenant: A, p_idempotency_key: `enc-key-${k}`, p_unit: un, p_tracking: `BR-${k}`, p_carrier: 'Correios', p_courier: 'Teste' });
  const age = (id, hours) => db.sql(`update packages set received_at = now() - make_interval(hours => $2) where id=$1`, [id, hours]);
  const send = (id, u = sind, t = A) => db.rpc(u, 'package_notice_send', { p_tenant: t, p_package: id });
  const jobs = (id) => db.sql(`select id, channel, recipient, ref_id, status from notification_jobs where event='package_reminder' and payload->>'package_id'=$1 order by channel`, [id]);
  return { db, A, B, sind, por, ana, bia, sindB, u101, u102, receive, age, send, jobs };
}

test('transportadora errada: síndico corrige sem mandato e sem senha; app do morador e avisos seguem a correta; troca de unidade pede senha', async () => {
  const s = await setup();
  try {
    const p = await s.receive('0001'), ctx = await s.db.rpc(s.sind, 'package_correction_context', { p_tenant: s.A, p_package: p.id });
    const args = { p_tenant: s.A, p_package: p.id, p_version: ctx.version, p_request: uuid(), p_reason: 'Transportadora registrada errada pela portaria.', p_unit: ctx.unit_id, p_recipient: ctx.recipient_name, p_tracking: ctx.tracking_code, p_carrier: 'Mercado Livre', p_notify: false };
    for (const u of [s.por, s.ana, s.sindB]) await assert.rejects(s.db.rpc(u, 'package_correct', args), /administração do condomínio/);
    await assert.rejects(s.db.rpc(s.sind, 'package_correct', { ...args, p_unit: s.u102, p_notify: true }), /Confirme sua senha/);
    assert.equal((await s.db.rpc(s.sind, 'package_correct', args)).kind, 'corrected');
    assert.equal((await s.db.sql('select carrier from packages where id=$1', [p.id]))[0].carrier, 'Mercado Livre');
    const [n] = await s.db.sql(`select body from notifications where package_id=$1 and user_id=$2`, [p.id, s.ana]); assert.match(n.body, /\(Mercado Livre\)/);
    await s.db.applyMigration('20261229000100_sindico_encomendas.sql'); // idempotente
    const again = await s.db.rpc(s.sind, 'package_correction_context', { p_tenant: s.A, p_package: p.id }); assert.equal(again.history.length, 1);
  } finally { await s.db.raw.close(); }
});

test('aviso das 72 horas: WhatsApp, e-mail, push e app; um por dia; não duplica com o automático; recusada, retirada e nova não saem', async () => {
  const s = await setup();
  try {
    const p = await s.receive('0002');
    await assert.rejects(s.send(p.id), /72 horas/); await s.age(p.id, 73);
    for (const u of [s.por, s.ana, s.sindB]) await assert.rejects(s.send(p.id, u), /administração do condomínio/);
    await assert.rejects(s.send(p.id, s.sindB, s.B), /não encontrada/);
    const wa = (await s.db.sql('select app.has_feature($1, $2) ok', [s.A, 'whatsapp']))[0].ok, before = (await s.db.sql(`select count(*)::int n from notifications where user_id=$1 and kind='package_reminder'`, [s.ana]))[0].n;
    const r = await s.send(p.id); assert.deepEqual([r.whatsapp, r.email, r.push, r.app], [wa ? 1 : 0, 1, 1, 1]);
    const list = await s.jobs(p.id); assert.equal(list.length, wa ? 3 : 2); assert.ok(list.every((j) => j.ref_id === `${p.id}:50` && j.status === 'queued'));
    for (const j of list) assert.equal((await s.db.service('select public.notification_is_authorized($1) ok', [j.id]))[0].ok, true, j.channel);
    assert.equal((await s.db.sql(`select count(*)::int n from notifications where user_id=$1 and kind='package_reminder'`, [s.ana]))[0].n, before + 1);
    await assert.rejects(s.send(p.id), /já foi avisada em/); assert.equal((await s.jobs(p.id)).length, list.length, 'clique repetido não duplica');
    // O automático espera o intervalo a partir do aviso manual e mantém o próprio limite.
    await s.db.service('select public.enqueue_package_reminders(200) r'); assert.equal((await s.jobs(p.id)).length, list.length);
    const [st] = await s.db.rpc(s.sind, 'package_notice_state', { p_tenant: s.A }); assert.equal(st.id, p.id); assert.ok(st.last_at && st.next_at); assert.equal(st.can_send, false);
    await assert.rejects(s.db.rpc(s.por, 'package_notice_state', { p_tenant: s.A }), /permiss/i);
    await s.db.sql(`update assistant_resends set last_at = now() - interval '25 hours'`); await s.db.sql(`update package_reminders set last_at = now() - interval '25 hours'`); assert.equal((await s.send(p.id)).email, 1); assert.ok((await s.jobs(p.id)).some((j) => j.ref_id === `${p.id}:51`));
    assert.equal((await s.db.sql(`select count(*)::int n from audit_logs where action='package.notice_sent' and target_id=$1 and actor_id=$2`, [p.id, s.sind]))[0].n, 2);
    // Saiu da portaria: o que ainda não foi enviado para.
    await s.db.rpc(s.por, 'resolve_package', { p_tenant: s.A, p_package: p.id, p_status: 'DEVOLVIDA', p_reason: 'Devolvida ao entregador' });
    assert.ok((await s.jobs(p.id)).every((j) => j.status === 'disabled')); await assert.rejects(s.send(p.id), /não aguarda/);
    const q = await s.receive('0003'); await s.age(q.id, 80); await s.db.rpc(s.ana, 'resident_reject_package', { p_tenant: s.A, p_package: q.id, p_reason: 'cancelled', p_note: null }); await assert.rejects(s.send(q.id), /recusou/);
    const vazia = await s.receive('0004', s.u102); await s.age(vazia.id, 80); await assert.rejects(s.send(vazia.id), /Nenhum morador/);
    assert.equal((await s.db.sql('select count(*)::int n from assistant_resends where package_id=$1', [vazia.id]))[0].n, 0, 'recusa não consome o aviso do dia');
  } finally { await s.db.raw.close(); }
});

test('reabrir exceção registrada por engano: volta ao local com vaga, morador vê de novo; retirada, porteiro e rastreio repetido são recusados', async () => {
  const s = await setup();
  try {
    const p = await s.receive('0005'), open = (id, u = s.sind, reason = 'Portaria marcou a encomenda errada') => s.db.rpc(u, 'package_reopen', { p_tenant: s.A, p_package: id, p_reason: reason });
    await assert.rejects(open(p.id), /já está em aberto/); await s.db.rpc(s.sind, 'resolve_package', { p_tenant: s.A, p_package: p.id, p_status: 'CANCELADA', p_reason: 'Registro indevido na portaria' });
    for (const u of [s.por, s.ana, s.sindB]) await assert.rejects(open(p.id, u), /administração do condomínio/); await assert.rejects(open(p.id, s.sind, 'curto'), /motivo/);
    const jobs0 = (await s.db.sql(`select count(*)::int n from notification_jobs`))[0].n; await open(p.id);
    const [row] = await s.db.sql('select status, resolution_reason, resolved_at from packages where id=$1', [p.id]); assert.ok(['RECEBIDA', 'ARMAZENADA'].includes(row.status)); assert.equal(row.resolution_reason, null); assert.equal(row.resolved_at, null);
    assert.equal((await s.db.sql(`select count(*)::int n from notification_jobs`))[0].n, jobs0, 'reabrir não avisa ninguém'); assert.ok((await s.db.rpc(s.ana, 'issue_pickup_token', { p_tenant: s.A, p_package: p.id })).token);
    await s.db.rpc(s.sind, 'resolve_package', { p_tenant: s.A, p_package: p.id, p_status: 'EXTRAVIADA', p_reason: 'Não localizada na portaria' });
    await s.db.rpc(s.por, 'receive_package', { p_tenant: s.A, p_idempotency_key: 'enc-key-dup1', p_unit: s.u101, p_tracking: 'BR-0005', p_carrier: 'Correios', p_courier: 'Teste' }); await assert.rejects(open(p.id), /já usa esse rastreio/);
    const d = await s.receive('0006'); await s.db.sql(`update packages set status='RETIRADA', picked_up_at=now(), picked_up_by_name='Ana', pickup_method='qr' where id=$1`, [d.id]); await assert.rejects(open(d.id), /comprovante/);
    for (const f of ['package_notice_send(uuid,uuid)', 'package_notice_state(uuid)', 'package_reopen(uuid,uuid,text)']) assert.equal((await s.db.sql(`select has_function_privilege('anon','public.${f}','execute') a`))[0].a, false, f);
  } finally { await s.db.raw.close(); }
});
