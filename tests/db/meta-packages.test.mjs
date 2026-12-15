import {test} from 'node:test';import assert from 'node:assert/strict';import {createDb} from './harness.mjs';
test('Meta: corte de ativação, uma hora, consentimento, reserva única, recibo antecipado e opt-out',async()=>{
 const db=await createDb();try{
 await db.sql('update plans set published=true');const admin=await db.createUser('gestao@meta.invalid'),resident=await db.createUser('teste@meta.invalid');
 const {tenant_id:t}=await db.rpc(admin,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:'Teste Meta',p_slug:'teste-meta',p_document:'11444777000161',p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
 const [{id:u}]=await db.as(admin,"insert into units(tenant_id,label) values($1,'101') returning id",[t]);const inv=await db.rpc(admin,'create_invitation',{p_tenant:t,p_email:'teste@meta.invalid',p_role:'morador',p_unit:u,p_permissions:'{}'});await db.rpc(resident,'accept_invitation',{p_token:inv.token});await db.sql('update tenant_settings set notify_whatsapp=true where tenant_id=$1',[t]);await db.sql("update resident_contacts set phone='+5511999990001',notify_whatsapp=true where user_id=$1",[resident]);
 const p=await db.rpc(admin,'receive_package',{p_tenant:t,p_idempotency_key:crypto.randomUUID(),p_unit:u,p_carrier:'Correios',p_tracking:null,p_courier:'Teste'});
 const [{id:j}]=await db.sql("update notification_jobs set status='sending',locked_until=now()+interval '2 minutes' where ref_id=$1 and channel='whatsapp' returning id",[p.id]);const route=async(fn='meta_package_route')=>(await db.service(`select public.${fn}($1) r`,[j]))[0].r.provider;
 assert.equal(await route(),'evolution');await db.sql("insert into app.meta_package_channels values($1,'123456789','chegada','lembrete',now()+interval '1 hour')",[t]);assert.equal(await route(),'disabled');await db.sql("update app.meta_package_channels set activated_at=now()-interval '1 day' where tenant_id=$1",[t]);
 await db.sql("update packages set resident_release_at=now()-interval '1 second' where id=$1",[p.id]);assert.equal(await route(),'disabled');await db.sql("insert into app.meta_package_consents values($1,'5511999990001',now()-interval '1 day','app:test',null)",[t]);assert.equal(await route(),'disabled');await db.sql("update packages set received_at=now()-interval '61 minutes' where id=$1",[p.id]);assert.equal(await route(),'meta');assert.equal(await route('meta_package_begin'),'meta');assert.equal(await route('meta_package_begin'),'disabled');
 const receipt=(phone,s)=>db.service("select public.meta_package_receipt($1,'wamid.TESTE',$2,$3)",[phone,s,j]);await receipt('999999999','delivered');assert.equal((await db.sql('select receipt from app.meta_package_dispatch where job_id=$1',[j]))[0].receipt,null);await receipt('123456789','delivered');await db.service("select public.meta_package_accept($1,'wamid.TESTE')",[j]);await receipt('123456789','sent');assert.equal((await db.sql('select receipt from app.meta_package_dispatch where job_id=$1',[j]))[0].receipt,'delivered');
 // Motivo da falha: só para o número comercial dono do aviso e só quando a Meta marcou falha.
 const reason=(phone)=>db.service("select public.meta_package_fail_reason($1,'wamid.TESTE',131026,'Message undeliverable')",[phone]);
 await reason('123456789');assert.equal((await db.sql('select error_code from app.meta_package_dispatch where job_id=$1',[j]))[0].error_code,null,'entregue não recebe motivo');
 await db.sql("update app.meta_package_dispatch set receipt='failed' where job_id=$1",[j]);
 await reason('999999999');assert.equal((await db.sql('select error_code from app.meta_package_dispatch where job_id=$1',[j]))[0].error_code,null,'outro número não grava');
 await reason('123456789');assert.deepEqual({...(await db.sql('select error_code,error_title from app.meta_package_dispatch where job_id=$1',[j]))[0]},{error_code:131026,error_title:'Message undeliverable'});
 for(const role of ['anon','authenticated']) assert.equal((await db.sql("select has_function_privilege($1,'public.meta_package_fail_reason(text,text,int,text)','execute') ok",[role]))[0].ok,false);
await db.service("select public.meta_package_opt_out('123456789','5511999990001')");assert.ok((await db.sql('select revoked_at from app.meta_package_consents where tenant_id=$1',[t]))[0].revoked_at);
 for(const role of ['anon','authenticated']) assert.equal((await db.sql("select has_function_privilege($1,'public.meta_package_begin(uuid)','execute') ok",[role]))[0].ok,false);
 }finally{await db.raw.close()}
});

test('Meta: retirada e cadastro, aceite do próprio morador, SAIR normalizado e gestão pela plataforma', async () => {
  const db = await createDb();
  try {
    // Colunas reais do GoTrue usadas por app.bot_password_eligible (o shim de testes só tem o mínimo).
    await db.sql(`alter table auth.users add column if not exists encrypted_password text,
      add column if not exists raw_app_meta_data jsonb default '{}'::jsonb, add column if not exists last_sign_in_at timestamptz`);
    await db.sql('update plans set published=true');
    const owner = await db.createUser('owner@meta.invalid'), admin = await db.createUser('sindico@meta.invalid');
    const resident = await db.createUser('morador@meta.invalid'), applicant = await db.createUser('novo@meta.invalid');
    await db.sql("insert into platform_admins(user_id,role) values($1,'owner')", [owner]);
    const { tenant_id: t } = await db.rpc(admin, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: 'Canal Oficial', p_slug: 'canal-oficial', p_document: '11444777000161', p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' });
    const [{ id: u }] = await db.as(admin, "insert into units(tenant_id,label) values($1,'101') returning id", [t]);
    const inv = await db.rpc(admin, 'create_invitation', { p_tenant: t, p_email: 'morador@meta.invalid', p_role: 'morador', p_unit: u, p_permissions: '{}' });
    await db.rpc(resident, 'accept_invitation', { p_token: inv.token });
    await db.sql('update tenant_settings set notify_whatsapp=true, resident_release_minutes=0 where tenant_id=$1', [t]);
    await db.sql("update resident_contacts set phone='+5511999990001',notify_whatsapp=false where user_id=$1", [resident]);
    const tpl = { package_received: 'chegada', package_reminder: 'lembrete', package_picked_up: 'retirada', access_received: 'recebido', access_approved: 'aprovado', access_rejected: null };
    const set = (who, over = {}) => db.rpc(who, 'platform_meta_channel_set', { p_tenant: t, p_phone_id: '123456789', p_waba_id: '987654321', p_display_phone: '+55 11 3000-0000', p_templates: JSON.stringify(tpl), p_consent_mode: 'explicit', p_reason: 'Teste de ativação', ...over });
    await assert.rejects(set(admin), /restrito/);
    await assert.rejects(set(owner, { p_reason: 'x' }), /justificativa/);
    const first = await set(owner);
    assert.equal(first.active, true);
    assert.equal((await db.sql("select count(*)::int n from audit_logs where tenant_id=$1 and action='platform.meta_channel'", [t]))[0].n, 1);

    const route = async (job) => (await db.service('select public.meta_package_route($1) r', [job]))[0].r;
    const sending = (where, params) => db.sql(`update notification_jobs set status='sending',locked_until=now()+interval '2 minutes' where ${where} returning id`, params);
    const receive = () => db.rpc(admin, 'receive_package', { p_tenant: t, p_idempotency_key: crypto.randomUUID(), p_unit: u, p_carrier: 'Correios', p_tracking: null, p_courier: 'Teste' });

    // Sem aceite: nada sai, mesmo com telefone cadastrado pela administração.
    await db.sql('update resident_contacts set notify_whatsapp=true where user_id=$1', [resident]);
    const p1 = await receive();
    await db.sql("update packages set received_at=now()-interval '61 minutes' where id=$1", [p1.id]);
    const [{ id: j1 }] = await sending("ref_id=$1 and channel='whatsapp' and event='package_received'", [p1.id]);
    assert.equal((await route(j1)).provider, 'disabled');
    assert.equal((await db.sql('select count(*)::int n from app.meta_package_consents where tenant_id=$1', [t]))[0].n, 0);

    // O próprio morador liga o WhatsApp em Minha conta: aceite registrado e aviso liberado com o modelo de chegada.
    await db.as(resident, 'update resident_contacts set notify_whatsapp=false where user_id=$1', [resident]);
    await db.as(resident, 'update resident_contacts set notify_whatsapp=true where user_id=$1', [resident]);
    assert.equal((await route(j1)).provider,'disabled');
    await db.service("select public.meta_notice_opt_in('123456789','5511999990001',now())");
    assert.equal((await route(j1)).provider,'disabled','não reenvia aviso anterior ao aceite');
    assert.equal(await db.rpc(resident,'meta_notice_number',{p_slug:'canal-oficial'}),'551130000000');
    await db.sql("update notification_jobs set created_at=now() where id=$1",[j1]);
    assert.deepEqual(await route(j1), { provider: 'meta', phone_id: '123456789', template_name: 'chegada' });

    // Retirada: só depois de registrada; usa o modelo de retirada.
    const sig = `${t}/packages/${p1.id}/signature-test0001.png`, photo = `${t}/packages/${p1.id}/handover-test0001.jpg`;
    for (const path of [sig, photo]) await db.service("insert into storage.objects(bucket_id,name,owner) values('tenant-private',$1,$2)", [path, admin]);
    await db.rpc(admin, 'deliver_package', { p_tenant: t, p_package: p1.id, p_request: crypto.randomUUID(), p_qr: null, p_picked_up_by: 'Teste', p_recipient_kind: 'morador', p_signature_path: sig, p_item_photo_path: photo, p_manual_reason: 'Documento conferido na portaria' });
    const [{ id: j2 }] = await sending("ref_id=$1 and channel='whatsapp' and event='package_picked_up'", [p1.id]);
    assert.deepEqual(await route(j2), { provider: 'meta', phone_id: '123456789', template_name: 'retirada' });
    assert.equal((await route(j1)).provider, 'disabled', 'chegada de encomenda já retirada não sai');

    // Cadastro: recebido só enquanto pendente; aprovado usa o modelo de aprovação; recusa sem modelo não sai.
    const [{ id: req }] = await db.sql("insert into access_requests(tenant_id,user_id,full_name,phone,unit_text) values($1,$2,'Pessoa Nova','+5511988887777','102') returning id", [t, applicant]);
    const job = async (event, payload) => (await db.sql("insert into notification_jobs(tenant_id,event,channel,recipient,ref_id,payload,status,locked_until) values($1,$2,'whatsapp','+5511988887777',$3,$4,'sending',now()+interval '2 minutes') returning id", [t, event, req, JSON.stringify(payload)]))[0].id;
    await db.service("select public.meta_notice_opt_in('123456789','5511988887777',now())");
    const jr = await job('access_received', {});
    assert.equal((await route(jr)).template_name, 'recebido');
    await db.sql("update access_requests set status='approved',decided_at=now() where id=$1", [req]);
    assert.equal((await route(jr)).provider, 'disabled');
    const jd = await job('access_decision', { approved: true });
    assert.equal((await route(jd)).template_name, 'aprovado');
    // Recusa: o estado do pedido precisa bater com o aviso, e sem modelo aprovado de recusa nada sai.
    await db.sql(`update notification_jobs set payload='{"approved":false}' where id=$1`, [jd]);
    assert.equal((await route(jd)).provider, 'disabled', 'pedido aprovado não recebe aviso de recusa');
    await db.sql("update access_requests set status='rejected' where id=$1", [req]);
    assert.equal((await route(jd)).provider, 'disabled', 'recusa sem modelo aprovado não sai');

    // SAIR com o número sem o nono dígito: revoga o aceite e desliga a preferência do contato.
    await db.service("select public.meta_package_opt_out('123456789','551199990001')");
    assert.equal((await db.sql('select notify_whatsapp from resident_contacts where user_id=$1', [resident]))[0].notify_whatsapp, false);
    assert.equal((await route(j2)).provider, 'disabled');
    await db.service("select public.meta_package_opt_out('999999999','5511988887777')");
    assert.equal((await db.sql("select revoked_at from app.meta_package_consents where phone='5511988887777'"))[0].revoked_at, null, 'número comercial desconhecido não revoga');
    await assert.rejects(set(owner,{p_consent_mode:'todos'}),/Modo de envio inválido/);
    const again = await set(owner);
    assert.equal(again.activated_at,first.activated_at);
    await db.as(resident,'update resident_contacts set notify_whatsapp=true where user_id=$1',[resident]);
    assert.equal((await route(j2)).provider,'disabled','preferência não cancela SAIR');

    // Modo "registered": contato com WhatsApp ligado recebe sem mensagem de autorização; SAIR e preferência continuam valendo.
    assert.equal((await set(owner, { p_consent_mode: 'registered' })).consent_mode, 'registered');
    assert.equal((await db.sql("select public.meta_channel_tenant('123456789') v"))[0].v, t, 'número oficial leva ao condomínio');
    assert.equal((await db.sql("select public.meta_channel_tenant('999999999') v"))[0].v, null);
    await assert.rejects(db.rpc(resident, 'meta_channel_tenant', { p_phone_id: '123456789' }), /permission|permiss/i);
    assert.equal((await route(j2)).provider, 'disabled', 'SAIR vale também no modo registered');
    await db.sql("delete from app.meta_package_consents where tenant_id=$1 and phone='5511999990001'", [t]);
    assert.equal((await db.sql('select count(*)::int n from app.meta_package_consents where tenant_id=$1 and phone=$2', [t, '5511999990001']))[0].n, 0);
    assert.deepEqual(await route(j2), { provider: 'meta', phone_id: '123456789', template_name: 'retirada' });
    // Modelo que deixa de estar aprovado (conferência periódica) desliga só aquele aviso; voltar a aprovar religa.
    const sync = async (over) => (await db.service('select public.meta_channel_sync_templates($1,$2::jsonb) r', [t, JSON.stringify({ ...tpl, ...over })]))[0].r;
    assert.equal(await sync({ package_picked_up: null }), true);
    assert.equal(await sync({ package_picked_up: null }), false, 'sem mudança, sem auditoria');
    assert.equal((await route(j2)).provider, 'disabled');
    // Chegada/lembrete sem modelo aprovado: volta para a Evolution do condomínio (que aplica as próprias regras).
    assert.equal(await sync({ package_received: null, package_picked_up: null }), true);
    assert.equal((await route(j1)).provider, 'evolution');
    assert.equal((await route(j2)).provider, 'disabled', 'retirada sem modelo não cai na Evolution');
    assert.equal(await sync({}), true);
    assert.equal((await db.sql("select count(*)::int n from audit_logs where tenant_id=$1 and action='platform.meta_templates_synced'", [t]))[0].n, 3);
    await assert.rejects(db.rpc(owner, 'meta_channel_sync_templates', { p_tenant: t, p_templates: '{}' }), /permission|permiss/i);
    await assert.rejects(db.service('select public.meta_channel_sync_templates($1,$2::jsonb)', [t, '{"package_received":"Inválido!"}']), /inválido/);
    assert.equal((await db.service('select count(*)::int n from public.meta_channels_for_sync()'))[0].n, 1);
    assert.equal(await db.rpc(resident, 'meta_notice_number', { p_slug: 'canal-oficial' }), null, 'sem link de autorização');
    await db.as(resident, 'update resident_contacts set notify_whatsapp=false where user_id=$1', [resident]);
    assert.equal((await route(j2)).provider, 'disabled', 'WhatsApp desligado pelo morador não recebe');
    await db.as(resident, 'update resident_contacts set notify_whatsapp=true where user_id=$1', [resident]);
    assert.equal((await set(owner)).consent_mode, 'explicit');
    assert.equal((await route(j2)).provider, 'disabled', 'modo explícito volta a exigir aceite');

    // Síndico vê a situação sem telefones; morador e anônimo não; desligar devolve à Evolution.
    const st = await db.rpc(admin, 'meta_channel_status', { p_tenant: t });
    assert.equal(st.active, true);
    assert.deepEqual(st.events, ['package_received', 'package_reminder', 'package_picked_up', 'access_received', 'access_approved']);
    assert.equal(JSON.stringify(st).includes('99999'), false);
    await assert.rejects(db.rpc(resident, 'meta_channel_status', { p_tenant: t }));
    await assert.rejects(db.rpc(admin, 'platform_meta_channel', { p_tenant: t }), /restrito/);
    for (const fn of ['platform_meta_channel_set(uuid,text,text,text,jsonb,text,text)', 'meta_channel_status(uuid)']) assert.equal((await db.sql(`select has_function_privilege('anon','public.${fn}','execute') ok`))[0].ok, false);
    assert.equal((await db.sql("select has_function_privilege('authenticated','public.meta_package_route(uuid)','execute') ok"))[0].ok, false);
    assert.deepEqual(await db.rpc(owner, 'platform_meta_channel_remove', { p_tenant: t, p_reason: 'Fim do teste' }), { active: false });
    assert.equal((await route(j2)).provider, 'evolution');
  } finally { await db.raw.close(); }
});
