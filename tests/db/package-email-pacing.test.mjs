import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDb} from './harness.mjs';

// Regra de 09/12: e-mail de encomenda sai todo de uma vez (sem 1 por minuto); o que continua é a prova de aceite:
// um e-mail já aceito nunca é reenviado e um mesmo job não é despachado duas vezes.
test('fila de encomendas: e-mails saem todos de uma vez, sem reenviar aceite nem despachar duas vezes', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published=true');
    const setup = async (slug,doc) => {
      const admin = await db.createUser(`${slug}@exemplo.invalid`);
      const {tenant_id:t} = await db.rpc(admin,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:slug,p_slug:slug,p_document:doc,p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
      const [{id:u}] = await db.as(admin,"insert into units(tenant_id,label) values($1,'101') returning id",[t]);
      await db.sql("insert into resident_contacts(tenant_id,unit_id,name,email,notify_email) values($1,$2,'Teste','teste@example.invalid',true)",[t,u]);
      const receive=()=>db.rpc(admin,'receive_package',{p_tenant:t,p_idempotency_key:crypto.randomUUID(),p_unit:u,p_tracking:null,p_carrier:'Correios',p_courier:'Teste'});
      await receive();await receive();await receive();return {t,admin};
    };
    const A=await setup('email-a','11444777000161'), B=await setup('email-b','11222333000181');
    const claim=()=>db.service("select id,tenant_id,attempts from claim_notification_jobs_paced(200) where channel='email' and event='package_received'");
    const begin=async(j)=>(await db.service('select package_email_begin($1,$2) token',[j.id,j.attempts]))[0].token;
    assert.equal((await claim()).length,0,'preserva a hora da liberação');
    db.setNow(new Date(Date.now()+7200000).toISOString());
    const all=await claim();
    assert.equal(all.filter(j=>j.tenant_id===A.t).length,3,'todos os e-mails do condomínio de uma vez');
    assert.equal(all.filter(j=>j.tenant_id===B.t).length,3);
    const tokens=[];for(const j of all){const tok=await begin(j);assert.ok(tok,'sem esperar vaga');tokens.push([j,tok]);}
    const [a,token]=tokens[0];
    assert.equal(await begin(a),null,'um único despacho do mesmo job');
    await db.service("select package_email_finish($1,$2,'accepted','ref-teste',null,false)",[a.id,token]);
    // Mesmo se alguém recolocar o job na fila por engano, a prova do aceite barra o POST.
    await db.sql("update notification_jobs set status='sending', attempts=2, locked_until=now()+interval '2 minutes' where id=$1",[a.id]);
    assert.equal(await begin({...a,attempts:2}),null);
    assert.equal((await db.sql('select status from notification_jobs where id=$1',[a.id]))[0].status,'accepted');
    // Despacho sem confirmação em outra tentativa: falha final, nunca outro POST às cegas.
    const [b,tokB]=tokens[1];
    await db.sql("update notification_jobs set attempts=2, locked_until=now()+interval '2 minutes' where id=$1",[b.id]);
    assert.equal(await begin({...b,attempts:2}),null);
    const [fb]=await db.sql('select status,last_error from notification_jobs where id=$1',[b.id]);
    assert.equal(fb.status,'failed');assert.match(fb.last_error,/^ambiguous/);
    assert.ok(tokB);
    await assert.rejects(db.as(A.admin,'select package_email_begin($1,1)',[a.id]),/permission denied/);
  } finally {await db.raw.close();}
});
