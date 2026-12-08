import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDb} from './harness.mjs';

test('fila de encomendas: um e-mail por condomínio, 60 s completos e nenhum reenvio de aceite', async () => {
  const db = await createDb();
  try {
    await db.sql('update plans set published=true');
    const setup = async (slug,doc) => {
      const admin = await db.createUser(`${slug}@exemplo.invalid`);
      const {tenant_id:t} = await db.rpc(admin,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:slug,p_slug:slug,p_document:doc,p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
      const [{id:u}] = await db.as(admin,"insert into units(tenant_id,label) values($1,'101') returning id",[t]);
      await db.sql("insert into resident_contacts(tenant_id,unit_id,name,email,notify_email) values($1,$2,'Teste','teste@example.invalid',true)",[t,u]);
      const receive=()=>db.rpc(admin,'receive_package',{p_tenant:t,p_idempotency_key:crypto.randomUUID(),p_unit:u,p_tracking:null,p_carrier:'Correios',p_courier:'Teste'});
      await receive();await receive();return {t,admin};
    };
    const A=await setup('email-a','11444777000161'), B=await setup('email-b','11222333000181');
    const claim=()=>db.service("select id,tenant_id,attempts from claim_notification_jobs_paced(200) where channel='email' and event='package_received'");
    const begin=async(j)=>(await db.service('select package_email_begin($1,$2) token',[j.id,j.attempts]))[0].token;
    assert.equal((await claim()).length,0,'preserva a hora da liberação');
    db.setNow(new Date(Date.now()+7200000).toISOString());
    const first=await claim();assert.deepEqual(first.map(x=>x.tenant_id).sort(),[A.t,B.t].sort());
    const a=first.find(j=>j.tenant_id===A.t);const token=await begin(a);assert.ok(token);
    assert.equal(await begin(a),null,'um único despacho do mesmo job');
    const b=first.find(j=>j.tenant_id===B.t);assert.ok(await begin(b),'outro condomínio independente');
    await db.service("select package_email_finish($1,$2,'accepted','ref-teste',null,false)",[a.id,token]);
    assert.equal((await claim()).length,0,'demais e-mails aguardam');
    assert.equal((await db.sql('select available_at-clock_timestamp()>interval \'59 seconds\' ok from app.package_email_slots where tenant_id=$1',[A.t]))[0].ok,true);
    await db.sql("update app.package_email_slots set available_at=clock_timestamp() where tenant_id=$1",[A.t]);
    const next=await claim();assert.equal(next.length,1);assert.notEqual(next[0].id,a.id);
    // Mesmo se alguém recolocar o job na fila por engano, a prova do aceite barra o POST.
    await db.sql("update notification_jobs set status='sending', attempts=2, locked_until=now()+interval '2 minutes' where id=$1",[a.id]);
    assert.equal(await begin({...a,attempts:2}),null);
    assert.equal((await db.sql('select status from notification_jobs where id=$1',[a.id]))[0].status,'accepted');
    await assert.rejects(db.as(A.admin,'select package_email_begin($1,1)',[a.id]),/permission denied/);
  } finally {await db.raw.close();}
});
