// Espera do morador ao trocar a encomenda de unidade (redirecionar, destinar) e ordem de chegada na fila de WhatsApp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const MIN = 60_000;
async function setup(options) {
  const db = await createDb(options); await db.sql('update plans set published = true');
  const base = Date.now() + MIN, at = (min) => db.setNow(new Date(base + min * MIN).toISOString()); at(0);
  const admin = await db.createUser('gestao@troca.invalid');
  const { tenant_id: t } = await db.rpc(admin, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'Teste troca', p_slug: 'teste-troca', p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' });
  await db.sql('update tenant_settings set notify_whatsapp=true where tenant_id=$1', [t]);
  const people = [];
  for (const [i, label] of ['101', '102'].entries()) {
    const user = await db.createUser(`morador${i}@troca.invalid`), [{ id: unit }] = await db.as(admin, 'insert into units (tenant_id,label) values ($1,$2) returning id', [t, label]);
    const inv = await db.rpc(admin, 'create_invitation', { p_tenant: t, p_email: `morador${i}@troca.invalid`, p_role: 'morador', p_unit: unit, p_permissions: '{}' });
    await db.rpc(user, 'accept_invitation', { p_token: inv.token }); await db.sql('update resident_contacts set phone=$2, notify_whatsapp=true where user_id=$1', [user, `+551199999000${i}`]); people.push({ user, unit });
  }
  const receive = (unit) => db.rpc(admin, 'receive_package', { p_tenant: t, p_idempotency_key: crypto.randomUUID(), p_unit: unit, p_carrier: 'Correios', p_tracking: null, p_courier: 'Entregador Teste' });
  /** Nada chega ao morador: lista, central, QR e fila dos três canais. */
  const sees = async (who, id) => ({ lista: (await db.rpc(who.user, 'resident_home', { p_tenant: t })).waiting.some((x) => x.id === id), central: (await db.rpc(who.user, 'my_notifications', { p_tenant: t })).items.some((x) => x.package_id === id && x.kind === 'package_received'),
    qr: await db.rpc(who.user, 'issue_pickup_token', { p_tenant: t, p_package: id }).then(() => true, () => false) });
  const jobs = (id, unit) => db.sql("select j.id, j.channel, j.next_attempt_at at from notification_jobs j where j.event='package_received' and j.payload->>'package_id'=$1 and (j.recipient in (select phone from resident_contacts where unit_id=$2) or j.recipient in (select email from resident_contacts where unit_id=$2) or j.recipient in (select user_id::text from resident_contacts where unit_id=$2))", [id, unit]);
  return { db, base, at, admin, t, a: people[0], b: people[1], receive, sees, jobs };
}
const NO = { lista: false, central: false, qr: false }, YES = { lista: true, central: true, qr: true };

for (const how of ['redirecionar', 'destinar']) test(`${how} para outra unidade: 60 minutos contados da troca, nos três canais, no app e no QR`, async () => {
  const s = await setup();
  try {
    const p = await s.receive(s.a.unit); s.at(60); assert.deepEqual(await s.sees(s.a, p.id), YES, 'recebimento: libera em 60 minutos');
    s.at(180); const change = async () => {
      if (how === 'destinar') return s.db.rpc(s.admin, 'package_destinate', { p_tenant: s.t, p_package: p.id, p_unit: s.b.unit, p_recipient: 'Pessoa Teste', p_resident_user: null });
      await s.db.rpc(s.a.user, 'resident_reject_package', { p_tenant: s.t, p_package: p.id, p_reason: 'wrong_unit' }); return s.db.rpc(s.admin, 'package_redirect_rejected', { p_tenant: s.t, p_package: p.id, p_unit: s.b.unit, p_reason: 'Unidade correta conferida' });
    }; await change();
    const jobs = await s.jobs(p.id, s.b.unit); assert.deepEqual(jobs.map((j) => j.channel).sort(), ['email', 'push', 'whatsapp']); for (const j of jobs) assert.equal(+new Date(j.at), s.base + 240 * MIN, j.channel);
    for (const min of [180, 181, 239.99]) { s.at(min); assert.deepEqual(await s.sees(s.b, p.id), NO, `${min} min`); for (const j of jobs) assert.equal((await s.db.service('select public.notification_is_authorized($1) ok', [j.id]))[0].ok, false); }
    const old = await s.sees(s.a, p.id); assert.deepEqual([old.lista, old.qr], [false, false], 'unidade anterior perde lista e QR na hora (o aviso já dado fica no histórico)');
    s.at(240); assert.deepEqual(await s.sees(s.b, p.id), YES); for (const j of jobs) assert.equal((await s.db.service('select public.notification_is_authorized($1) ok', [j.id]))[0].ok, true);
    // Prazo do condomínio vale também na troca; desfazer a recusa na mesma unidade não recomeça a espera.
    await s.db.as(s.admin, 'update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [s.t]);
    await s.db.rpc(s.admin, 'package_destinate', { p_tenant: s.t, p_package: p.id, p_unit: s.a.unit, p_recipient: 'Pessoa Teste', p_resident_user: null }); assert.equal((await s.sees(s.a, p.id)).qr, true, 'prazo zero libera na hora');
    await s.db.as(s.admin, 'update tenant_settings set resident_release_minutes=60 where tenant_id=$1', [s.t]); await s.db.rpc(s.a.user, 'resident_reject_package', { p_tenant: s.t, p_package: p.id, p_reason: 'wrong_unit' }); await s.db.rpc(s.admin, 'package_redirect_rejected', { p_tenant: s.t, p_package: p.id, p_unit: s.a.unit, p_reason: 'Recusa desfeita a pedido' }); assert.equal((await s.sees(s.a, p.id)).qr, true);
  } finally { await s.db.raw.close(); }
});

test('fila de WhatsApp: quem espera vaga sai em ordem de chegada, sem mudar o ritmo', async () => {
  const s = await setup();
  try {
    await s.db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [s.t]); for (let i = 0; i < 12; i++) await s.receive(s.a.unit);
    await s.db.sql("delete from notification_jobs where channel<>'whatsapp' or event<>'package_received'"); await s.db.sql("insert into whatsapp_pacing (instance, last_at) values ('meta-teste', now()) on conflict (instance) do update set last_at=now()");
    await s.db.sql("with o as (select id, row_number() over (order by id) n from notification_jobs) update notification_jobs j set created_at=now()-interval '40 minutes'+o.n*interval '1 minute'*(case when o.n%2=0 then 1 else 2 end), status='sending' from o where o.id=j.id");
    for (const { id } of await s.db.sql('select id from notification_jobs order by random()')) await s.db.service("select public.package_whatsapp_requeue($1, 'meta-teste')", [id]);
    const rows = await s.db.sql('select created_at c, next_attempt_at n from notification_jobs order by next_attempt_at, id'); assert.equal(rows.length, 12); for (let i = 1; i < rows.length; i++) assert.ok(rows[i].c >= rows[i - 1].c, `posição ${i}`);
    const [{ lo, hi }] = await s.db.sql("select extract(epoch from min(next_attempt_at)-now())::float lo, extract(epoch from max(next_attempt_at)-now())::float hi from notification_jobs"); assert.ok(lo > 50 && hi < 61.5, `${lo} ${hi}`);
  } finally { await s.db.raw.close(); }
});

test('ritmo: canal oficial envia 10 por minuto, um por vez; canal não oficial continua em 1', async () => {
  const s = await setup();
  try {
    const begin = (i) => s.db.service('select public.package_whatsapp_slot_begin($1) t', [i]).then((r) => r[0].t), finish = (i, t) => s.db.service('select public.package_whatsapp_slot_finish($1,$2)', [i, t]);
    const burst = async (i, max = 15) => { let n = 0; for (; n < max; n++) { const t = await begin(i); if (!t) break; assert.equal(await begin(i), null, 'um envio por vez'); await finish(i, t); } return n; };
    const back = (i, sec) => s.db.sql("update whatsapp_pacing set last_at=last_at-$2*interval '1 second', slot_started_at=slot_started_at-$2*interval '1 second', window_started_at=window_started_at-$2*interval '1 second' where instance=$1", [i, sec]);
    assert.equal(await burst('meta-1'), 10); assert.equal(await burst('meta-2'), 10, 'cada número tem o próprio limite'); assert.equal(await burst('pp-antigo'), 1);
    await back('meta-1', 50); assert.equal(await burst('meta-1'), 0, 'ainda no mesmo minuto'); await back('meta-1', 11); assert.equal(await burst('meta-1'), 10, 'minuto seguinte'); await back('pp-antigo', 61); assert.equal(await burst('pp-antigo'), 1);
    // Poucos avisos: o seguinte não espera um minuto. Envio que travou segura a vaga e libera sozinho.
    await back('meta-2', 61); const a = await begin('meta-2'); await finish('meta-2', a); const b = await begin('meta-2'); assert.ok(b); await finish('meta-2', crypto.randomUUID()); assert.equal(await begin('meta-2'), null, 'vaga alheia não libera'); await back('meta-2', 106); assert.ok(await begin('meta-2'));
    // Sem vaga: volta para 60 s depois do primeiro envio do minuto.
    await s.db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [s.t]); await s.receive(s.a.unit); const [j] = await s.db.sql("update notification_jobs set status='sending' where channel='whatsapp' and event='package_received' returning id"); await s.db.service("select public.package_whatsapp_requeue($1,'meta-1')", [j.id]);
    const [{ d }] = await s.db.sql("select extract(epoch from j.next_attempt_at-(p.window_started_at+interval '60 seconds'))::float d from notification_jobs j, whatsapp_pacing p where j.id=$1 and p.instance='meta-1'", [j.id]); assert.ok(d >= 0 && d < 0.6, `${d}`);
    for (const f of ["package_whatsapp_slot_begin('meta-1')", "package_whatsapp_slot_finish('meta-1', gen_random_uuid())"]) await assert.rejects(s.db.as(s.admin, `select public.${f}`), /permission denied/);
  } finally { await s.db.raw.close(); }
});
