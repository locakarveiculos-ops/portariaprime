import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDb} from './harness.mjs';

// Avisos de encomenda: 1 por minuto contado do INÍCIO do envio anterior (não 60 s após a resposta),
// nunca menos de 10 s após a resposta; passada leve só dispara com aviso vencido e vaga livre.
test('fila rápida: WhatsApp e e-mail de encomenda a cada 60 s do início do envio', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published=true');
    const admin = await db.createUser('fila@exemplo.invalid');
    const {tenant_id:t} = await db.rpc(admin,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:'fila',p_slug:'fila',p_document:'11444777000161',p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
    const [{id:u}] = await db.as(admin,"insert into units(tenant_id,label) values($1,'101') returning id",[t]);
    await db.sql("insert into resident_contacts(tenant_id,unit_id,name,email,notify_email,phone,notify_whatsapp) values($1,$2,'Teste','teste@example.invalid',true,'5511988887777',true)",[t,u]);
    await db.sql('update tenant_settings set resident_release_minutes=0 where tenant_id=$1', [t]); // Cenário de liberação imediata.
    const receive=()=>db.rpc(admin,'receive_package',{p_tenant:t,p_idempotency_key:crypto.randomUUID(),p_unit:u,p_tracking:null,p_carrier:'Correios',p_courier:'Teste'});
    await receive(); await receive();
    const one = async (sql, p=[]) => (await db.service(sql, p))[0];
    const age = async (sql, p) => Number((await db.sql(sql, p))[0].s);

    // ---------------- WhatsApp
    const inst = 'pp-fila-0001';
    const tok = (await one('select package_whatsapp_slot_begin($1) t',[inst])).t; assert.ok(tok);
    assert.equal((await one('select package_whatsapp_slot_begin($1) t',[inst])).t, null, 'um envio por vez');
    await db.service('select package_whatsapp_slot_finish($1,$2)',[inst,tok]);
    // Resposta rápida: a vaga conta do início (last_at = início), não de 60 s após a resposta.
    assert.ok(await age('select extract(epoch from clock_timestamp()-last_at) s from whatsapp_pacing where instance=$1',[inst]) < 5);
    assert.equal((await one('select package_whatsapp_slot_begin($1) t',[inst])).t, null, 'dentro do minuto espera');
    await db.sql("update whatsapp_pacing set last_at=last_at-interval '60 seconds' where instance=$1",[inst]);
    const tok2 = (await one('select package_whatsapp_slot_begin($1) t',[inst])).t; assert.ok(tok2, '60 s após o início do anterior, libera');
    // Resposta lenta (envio levou 2 min): próximo no mínimo 10 s após a resposta.
    await db.sql("update whatsapp_pacing set slot_started_at=clock_timestamp()-interval '120 seconds' where instance=$1",[inst]);
    await db.service('select package_whatsapp_slot_finish($1,$2)',[inst,tok2]);
    const slow = await age('select extract(epoch from clock_timestamp()-last_at) s from whatsapp_pacing where instance=$1',[inst]);
    assert.ok(slow > 49 && slow < 51, `10 s de folga após resposta lenta (${slow})`);
    // Token alheio nunca encurta a reserva.
    await db.sql("update whatsapp_pacing set last_at=clock_timestamp()-interval '61 seconds' where instance=$1",[inst]);
    const tok3 = (await one('select package_whatsapp_slot_begin($1) t',[inst])).t;
    await db.service('select package_whatsapp_slot_finish($1,$2)',[inst,crypto.randomUUID()]);
    assert.ok(await age('select extract(epoch from last_at-clock_timestamp()) s from whatsapp_pacing where instance=$1',[inst]) > 40, 'reserva de 45 s mantida');

    // Reagendamento sem vaga: volta quando a vaga abre (início do envio em curso + 60 s), sem gastar tentativa.
    const [job] = await db.sql("select id from notification_jobs where tenant_id=$1 and channel='whatsapp' limit 1",[t]); assert.ok(job, 'aviso de WhatsApp criado');
    await db.sql("update notification_jobs set status='sending',attempts=1,locked_until=now()+interval '2 minutes' where id=$1",[job.id]);
    await db.service('select package_whatsapp_requeue($1,$2)',[job.id,inst]);
    const [rq] = await db.sql(`select j.status, j.attempts, extract(epoch from j.next_attempt_at-(p.slot_started_at+interval '60 seconds')) d
      from notification_jobs j, whatsapp_pacing p where j.id=$1 and p.instance=$2`,[job.id,inst]);
    assert.deepEqual([rq.status, rq.attempts, Math.abs(Number(rq.d)) < 1], ['queued', 0, true], String(rq.d));
    await db.service('select package_whatsapp_slot_finish($1,$2)',[inst,tok3]);

    // ---------------- Passada leve: só chama o worker com aviso de encomenda vencido e vaga livre
    const due = async () => (await db.sql('select app.package_queue_due() d'))[0].d;
    await db.sql("update notification_jobs set next_attempt_at=now()+interval '1 hour' where tenant_id=$1 and id<>$2",[t,job.id]);
    assert.equal(await due(), false, 'nada vencido, nada a fazer');
    await db.sql("update notification_jobs set next_attempt_at=now()-interval '1 second' where id=$1",[job.id]);
    assert.equal(await due(), true, 'WhatsApp de encomenda vencido');
    await db.sql("update notification_jobs set status='accepted' where tenant_id=$1 and channel='whatsapp'",[t]);

    // ---------------- E-mail
    db.setNow(new Date(Date.now()+7200000).toISOString());
    const [mail] = await db.service("select id,attempts from claim_notification_jobs_paced(200) where channel='email' and event='package_received'");
    assert.ok(mail);
    const et = (await one('select package_email_begin($1,$2) t',[mail.id,mail.attempts])).t; assert.ok(et);
    // Durante o envio, outro e-mail do condomínio não é motivo para chamar o worker.
    await db.sql("update notification_jobs set next_attempt_at=now() where tenant_id=$1 and channel='email' and status='queued'",[t]);
    assert.equal(await due(), false, 'vaga do condomínio ocupada');
    await db.service("select package_email_finish($1,$2,'accepted','ref',null,false)",[mail.id,et]);
    const left = await age('select extract(epoch from available_at-clock_timestamp()) s from app.package_email_slots where tenant_id=$1',[t]);
    assert.ok(left > 55 && left <= 60, `próximo e-mail 60 s após o início (${left})`);
    await db.sql("update app.package_email_slots set started_at=clock_timestamp()-interval '200 seconds' where tenant_id=$1",[t]);
    await db.sql("update app.package_email_slots set token=$2 where tenant_id=$1",[t,et]);
    await db.sql("insert into app.package_email_dispatch values($1,$2,99) on conflict do nothing",[mail.id,et]);
    await db.service("select package_email_finish($1,$2,'accepted','ref',null,false)",[mail.id,et]);
    const slowMail = await age('select extract(epoch from available_at-clock_timestamp()) s from app.package_email_slots where tenant_id=$1',[t]);
    assert.ok(slowMail > 9 && slowMail <= 10, `envio lento: 10 s após a resposta (${slowMail})`);
    await db.sql("update app.package_email_slots set available_at=clock_timestamp()-interval '1 second' where tenant_id=$1",[t]);
    await db.sql("update notification_jobs set next_attempt_at=now() where tenant_id=$1 and channel='email' and status='queued'",[t]);
    assert.equal(await due(), true, 'vaga livre e e-mail vencido');

    for (const f of ['public.package_whatsapp_requeue(uuid,text)','app.package_queue_due()','app.trigger_queue_tick()']) {
      const [p] = await db.sql("select has_function_privilege('authenticated',$1,'execute') a, has_function_privilege('anon',$1,'execute') n",[f]);
      assert.deepEqual([p.a,p.n],[false,false],f);
    }
    await assert.rejects(db.as(admin,"select package_whatsapp_requeue($1,'x')",[job.id]),/permission denied/);
  } finally {await db.raw.close();}
});
