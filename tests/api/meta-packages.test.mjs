import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {metaPackageJob} from '../../api/_lib/meta-packages.ts';
import {GET,POST} from '../../api/webhooks/infinitepay.ts';
const id='11111111-2222-4333-8444-555555555555', phone_id='123456789',template_name='chegada_teste';
const route={provider:'meta',phone_id,template_name};
async function withEnv(fn){const saved={...process.env},fetch0=globalThis.fetch;Object.assign(process.env,{META_WHATSAPP_VERIFY_TOKEN:'verify-test',META_WHATSAPP_APP_SECRET:'secret-test',META_WHATSAPP_GRAPH_VERSION:'v23.0',META_WHATSAPP_ACCESS_TOKEN:'token-test',SUPABASE_URL:'https://sb.test',SUPABASE_SERVICE_ROLE_KEY:'test'});try{await fn()}finally{process.env=saved;globalThis.fetch=fetch0}}
test('Meta: template de utilidade, aceitação e timeout sem segundo POST',()=>withEnv(async()=>{
  for(const timeout of [false,true]){const calls=[];let posts=0;const svc={rpc:async(name,args)=>{calls.push(name);return {data:({meta_package_route:route,meta_package_begin:route,package_whatsapp_slot_begin:id,consume_whatsapp:true})[name]}}};
    globalThis.fetch=async(u,init)=>{posts++;assert.equal(u,`https://graph.facebook.com/v23.0/${phone_id}/messages`);const b=JSON.parse(init.body);assert.equal(b.biz_opaque_callback_data,id);assert.deepEqual(b.template,{name:template_name,language:{code:'pt_BR'}});if(timeout)throw new DOMException('incerto','TimeoutError');return Response.json({messages:[{id:'wamid.TESTE'}]})};
    const r=await metaPackageJob(svc,{id,tenant_id:id,event:'package_received',recipient:'+5511999990001'});assert.equal(posts,1);assert.equal(r.status,timeout?'failed':'accepted');assert.equal(calls.includes('meta_package_accept'),!timeout);assert.equal(calls.at(-1),'package_whatsapp_slot_finish');if(timeout)assert.equal(r.permanent,true);
  }
}));
test('Meta: retirada e cadastro saem com o modelo que o banco liberou; sem liberação nada é enviado', () => withEnv(async () => {
  for (const event of ['package_picked_up', 'access_received', 'access_decision']) {
    const r2 = { provider: 'meta', phone_id, template_name: `modelo_${event}` }; let sent = null;
    const svc = { rpc: async (name) => ({ data: ({ meta_package_route: r2, meta_package_begin: r2, package_whatsapp_slot_begin: id, consume_whatsapp: true })[name] }) };
    globalThis.fetch = async (u, init) => { sent = JSON.parse(init.body); return Response.json({ messages: [{ id: 'wamid.OK' }] }); };
    const r = await metaPackageJob(svc, { id, tenant_id: id, event, recipient: '+5511999990001' });
    assert.equal(r.status, 'accepted'); assert.equal(sent.template.name, `modelo_${event}`); assert.equal(sent.to, '5511999990001');
  }
  let posts = 0; globalThis.fetch = async () => { posts++; return Response.json({}); };
  const off = await metaPackageJob({ rpc: async () => ({ data: { provider: 'disabled' } }) }, { id, tenant_id: id, event: 'package_picked_up', recipient: '+5511999990001' });
  assert.equal(off.status, 'disabled'); assert.equal(posts, 0);
  assert.equal(await metaPackageJob({ rpc: async () => ({ data: { provider: 'evolution' } }) }, { id, tenant_id: id, event: 'package_received', recipient: '+5511999990001' }), null);
}));

test('Meta: conexão do condomínio — só a plataforma, número conferido na conta, modelos que faltam, ativação só com aprovados', () => withEnv(async () => {
  Object.assign(process.env, { SUPABASE_ANON_KEY: 'anon', APP_URL: 'https://app.test' });
  const T = '11111111-2222-4333-8444-555555555555', WABA = '987654321';
  const run = async ({ caps = ['modules_manage'], approved = [], body = {}, action = 'meta-connect', numbers = [{ id: phone_id, display_phone_number: '+55 11 3000-0000' }] } = {}) => {
    const log = { graph: [], rpc: [] };
    const existing = [{ name: 'portaria_prime_encomenda_recebida', language: 'pt_BR', status: approved.includes('package_received') ? 'APPROVED' : 'PENDING' },
      { name: 'portaria_prime_lembrete_retirada', language: 'pt_BR', status: approved.includes('package_reminder') ? 'APPROVED' : 'PENDING' },
      { name: 'portaria_prime_retirada_confirmada', language: 'pt_BR', status: approved.includes('package_picked_up') ? 'APPROVED' : 'REJECTED' }];
    const { legacyMetaTemplates } = await import('../../api/_lib/meta-channel.ts');
    const defs = Object.values(legacyMetaTemplates('Condomínio *Teste*','cond-teste','https://app.test'));
    for(const t of existing){const d=defs.find(d=>d.name===t.name);t.category='UTILITY';t.components=[{type:'BODY',text:d.body},{type:'FOOTER',text:'Sem atendimento humano. Para cancelar avisos, responda SAIR.'},{type:'BUTTONS',buttons:[{type:'URL',text:d.button[0],url:d.button[1]}]}]}
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url), b = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      if (u.endsWith('/auth/v1/user')) return Response.json({ id: 'admin-1' });
      if (u.includes('/rest/v1/rpc/')) {
        const fn = u.split('/').pop(); log.rpc.push([fn, b]);
        if (fn === 'platform_context') return Response.json({ role: 'owner', capabilities: caps });
        if (fn === 'platform_tenant_detail') return Response.json({ tenant: { id: T, name: 'Condomínio *Teste*', slug: 'cond-teste' } });
        if (fn === 'meta_channel_status') return Response.json({ active: false });
        return Response.json({ active: fn === 'platform_meta_channel_set' });
      }
      if (u.startsWith('https://graph.facebook.com/v23.0/')) {
        assert.equal(init.headers.Authorization, 'Bearer token-test');
        const path = u.slice('https://graph.facebook.com/v23.0/'.length); log.graph.push([init.method || 'GET', path.split('?')[0], b]);
        if (path.startsWith(`${WABA}/phone_numbers`)) return Response.json({ data: numbers });
        if (path.startsWith(`${WABA}/message_templates`) && !b) return Response.json({ data: existing });
        return Response.json({ success: true, id: '1' });
      }
      throw new Error(`Chamada inesperada: ${u}`);
    };
    const { POST: whatsappApi } = await import('../../api/whatsapp/[action].ts');
    const res = await whatsappApi(new Request(`https://app.test/api/whatsapp/${action}`, { method: 'POST', headers: { authorization: 'Bearer jwt', 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: T, wabaId: WABA, phoneNumberId: phone_id, reason: 'Ativação do canal', ...body }) }));
    return { status: res.status, data: await res.json(), ...log };
  };

  // Síndico (sem papel na plataforma) não aciona a Meta nem grava nada.
  const denied = await run({ caps: [] });
  assert.equal(denied.status, 403); assert.equal(denied.graph.length, 0);
  assert.equal(denied.rpc.some(([fn]) => fn.startsWith('platform_meta_channel')), false);
  assert.equal((await run({ body: { reason: 'x' } })).status, 400);
  // Número que não está nesta conta: para antes de criar modelos.
  const wrong = await run({ numbers: [{ id: '555000111' }] });
  assert.equal(wrong.status, 409); assert.equal(wrong.graph.some(([m]) => m === 'POST'), false);

  // Preparar: cria só os três modelos que faltam (texto fixo, com nome do condomínio sem marcação) e aponta os eventos.
  const prep = await run();
  assert.equal(prep.status, 200); assert.equal(prep.data.active, false);
  const created = prep.graph.filter(([m, p]) => m === 'POST' && p === `${WABA}/message_templates`).map(([, , b]) => b);
  // Versão 2 (com topo) criada para os 6 avisos; a versão 1 existente não é recriada.
  assert.deepEqual(created.map((b) => b.name).sort(), ['portaria_prime_cadastro_aprovado_v2', 'portaria_prime_cadastro_nao_aprovado_v2', 'portaria_prime_cadastro_recebido_v2',
    'portaria_prime_encomenda_recebida_v2', 'portaria_prime_lembrete_retirada_v2', 'portaria_prime_retirada_confirmada_v2']);
  for (const b of created) { assert.equal(b.category, 'UTILITY'); assert.equal(b.language, 'pt_BR'); assert.deepEqual(b.components[0], { type: 'HEADER', format: 'TEXT', text: 'Condomínio Teste' });
    assert.equal(/[{}]/.test(b.components[1].text), false); assert.match(b.components[3].buttons[0].url, /^https:\/\/app\.test\/c\/cond-teste/); }
  assert.equal(prep.graph.some(([,p])=>p.endsWith('/subscribed_apps')),false);
  assert.equal(prep.data.templates.package_picked_up.status, 'PENDING');
  assert.equal(JSON.stringify(prep.data).includes('token-test'), false);
  assert.equal(prep.rpc.some(([fn]) => fn === 'platform_meta_channel_set'), false);

  // Ativar com modelos em análise: grava o canal só com os aprovados (lembrete pendente fica desligado).
  const early = await run({ approved: ['package_received'], body: { activate: true } });
  assert.equal(early.status, 200);
  assert.deepEqual(early.rpc.find(([fn]) => fn === 'platform_meta_channel_set')[1].p_templates,
    { package_received: 'portaria_prime_encomenda_recebida', package_reminder: null, package_picked_up: null, access_received: null, access_approved: null, access_rejected: null });
  // Ativar: só os modelos aprovados entram no canal; modo de aceite padrão é o explícito.
  const on = await run({ approved: ['package_received', 'package_reminder'], body: { activate: true } });
  assert.equal(on.status, 200);
  assert.deepEqual(on.graph.find(([,p])=>p.endsWith('/subscribed_apps'))[2],{override_callback_uri:'https://app.test/api/webhooks/meta-whatsapp',verify_token:'verify-test'});
  const saved = on.rpc.find(([fn]) => fn === 'platform_meta_channel_set')[1];
  assert.deepEqual(saved.p_templates, { package_received: 'portaria_prime_encomenda_recebida', package_reminder: 'portaria_prime_lembrete_retirada', package_picked_up: null, access_received: null, access_approved: null, access_rejected: null });
  assert.equal(saved.p_consent_mode, 'registered'); assert.equal(saved.p_phone_id, phone_id); assert.equal(saved.p_waba_id, WABA);
  const strict = await run({ approved: ['package_received', 'package_reminder'], body: { activate: true, consentMode: 'explicit' } });
  assert.equal(strict.rpc.find(([fn]) => fn === 'platform_meta_channel_set')[1].p_consent_mode, 'explicit');

  // Situação para o síndico: uma RPC, nenhuma chamada à Meta. Desligar: só RPC auditada.
  const st = await run({ caps: [], action: 'meta-status' });
  assert.equal(st.status, 200); assert.equal(st.graph.length, 0); assert.deepEqual(st.rpc.map(([fn]) => fn), ['meta_channel_status']);
  const offc = await run({ action: 'meta-disconnect' });
  assert.equal(offc.status, 200); assert.equal(offc.graph.length, 0); assert.equal(offc.rpc.at(-1)[0], 'platform_meta_channel_remove');
}));

test('Meta: challenge, HMAC, recibo e SAIR isolados pelo número comercial',()=>withEnv(async()=>{
 const url='https://app.test/api/webhooks/meta-whatsapp';const get=await GET(new Request(url+'?hub.mode=subscribe&hub.challenge=1234&hub.verify_token=verify-test'));assert.equal(await get.text(),'1234');
 const raw=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:phone_id},statuses:[{id:'wamid.TESTE',status:'delivered',biz_opaque_callback_data:id}],messages:[{type:'text',from:'5511999990001',text:{body:'sair'}}]}}]}]});const sig='sha256='+createHmac('sha256','secret-test').update(raw).digest('hex');const calls=[];globalThis.fetch=async(u,i)=>{calls.push([String(u).split('/').at(-1),JSON.parse(i.body)]);return Response.json(null)};
 const post=body=>POST(new Request(url,{method:'POST',body,headers:{'x-hub-signature-256':sig}}));assert.equal((await post(raw+' ')).status,401);assert.equal(calls.length,0);assert.equal((await post(raw)).status,200);assert.deepEqual(calls,[['meta_package_receipt',{p_phone_id:phone_id,p_wamid:'wamid.TESTE',p_status:'delivered',p_job:id}],['meta_chat_status',{p_phone_id:phone_id,p_wamid:'wamid.TESTE',p_status:'delivered'}],['meta_package_opt_out',{p_phone_id:phone_id,p_recipient:'5511999990001'}]]);
}));

test('Meta: conferência periódica liga só modelos aprovados com o texto exato e não para nos erros', () => withEnv(async () => {
  Object.assign(process.env, { APP_URL: 'https://app.test' });
  const { syncMetaTemplates, legacyMetaTemplates, metaTemplates } = await import('../../api/_lib/meta-channel.ts');
  const defs = legacyMetaTemplates('Cond A', 'cond-a', 'https://app.test'), v2 = metaTemplates('Cond A', 'cond-a', 'https://app.test');
  const tpl = (d, status, body = d.body) => ({ name: d.name, language: 'pt_BR', category: 'UTILITY', status,
    components: [...(d.header ? [{ type: 'HEADER', format: 'TEXT', text: d.header }] : []), { type: 'BODY', text: body },
    { type: 'FOOTER', text: 'Sem atendimento humano. Para cancelar avisos, responda SAIR.' }, { type: 'BUTTONS', buttons: [{ type: 'URL', text: d.button[0], url: d.button[1] }] }] });
  const saved = [];
  const svc = { rpc: async (fn, args) => {
    if (fn === 'meta_channels_for_sync') return { data: [{ tenant_id: 't1', waba_id: '111111', name: 'Cond A', slug: 'cond-a' }, { tenant_id: 't2', waba_id: '222222', name: 'Cond B', slug: 'cond-b' }] };
    saved.push([fn, args]); return { data: true };
  } };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/222222/')) return Response.json({ error: { code: 190 } }, { status: 401 });
    assert.match(u, /^https:\/\/graph\.facebook\.com\/v23\.0\/111111\/message_templates\?/);
    // v1 de chegada aprovada (v2 pendente) · lembrete com texto divergente · cadastro: v2 aprovada vence a v1.
    return Response.json({ data: [tpl(defs.package_received, 'APPROVED'), tpl(defs.package_reminder, 'APPROVED', 'texto alterado'), tpl(defs.package_picked_up, 'PENDING'),
      tpl(v2.package_received, 'PENDING'), tpl(defs.access_received, 'APPROVED'), tpl(v2.access_received, 'APPROVED')] });
  };
  assert.deepEqual(await syncMetaTemplates(svc), { channels: 2, changed: 1, errors: 1 });
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], ['meta_channel_sync_templates', { p_tenant: 't1', p_templates: { package_received: defs.package_received.name,
    package_reminder: null, package_picked_up: null, access_received: v2.access_received.name, access_approved: null, access_rejected: null } }]);
}));

test('Meta: recibo de falha grava só código e título do motivo (sem a mensagem detalhada)', () => withEnv(async () => {
  const url = 'https://app.test/api/webhooks/meta-whatsapp';
  const raw = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: phone_id },
    statuses: [{ id: 'wamid.FALHA', status: 'failed', biz_opaque_callback_data: id, errors: [{ code: 131026, title: 'Message undeliverable', message: 'detalhe 5511999990001', error_data: { details: 'x' } }] },
      { id: 'wamid.OK', status: 'delivered', errors: [{ code: 1, title: 'ignorar' }] }] } }] }] });
  const sig = 'sha256=' + createHmac('sha256', 'secret-test').update(raw).digest('hex');
  const calls = []; globalThis.fetch = async (u, i) => { calls.push([String(u).split('/').at(-1), JSON.parse(i.body)]); return Response.json(null); };
  assert.equal((await POST(new Request(url, { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig } }))).status, 200);
  const reasons = calls.filter(([fn]) => fn === 'meta_package_fail_reason');
  assert.deepEqual(reasons, [['meta_package_fail_reason', { p_phone_id: phone_id, p_wamid: 'wamid.FALHA', p_code: 131026, p_title: 'Message undeliverable' }]]);
  assert.equal(JSON.stringify(calls).includes('5511999990001'), false);
}));
