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
test('Meta: challenge, HMAC, recibo e SAIR isolados pelo número comercial',()=>withEnv(async()=>{
 const url='https://app.test/api/webhooks/meta-whatsapp';const get=await GET(new Request(url+'?hub.mode=subscribe&hub.challenge=1234&hub.verify_token=verify-test'));assert.equal(await get.text(),'1234');
 const raw=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:phone_id},statuses:[{id:'wamid.TESTE',status:'delivered',biz_opaque_callback_data:id}],messages:[{type:'text',from:'5511999990001',text:{body:'sair'}}]}}]}]});const sig='sha256='+createHmac('sha256','secret-test').update(raw).digest('hex');const calls=[];globalThis.fetch=async(u,i)=>{calls.push([String(u).split('/').at(-1),JSON.parse(i.body)]);return Response.json(null)};
 const post=body=>POST(new Request(url,{method:'POST',body,headers:{'x-hub-signature-256':sig}}));assert.equal((await post(raw+' ')).status,401);assert.equal(calls.length,0);assert.equal((await post(raw)).status,200);assert.deepEqual(calls,[['meta_package_receipt',{p_phone_id:phone_id,p_wamid:'wamid.TESTE',p_status:'delivered',p_job:id}],['meta_package_opt_out',{p_phone_id:phone_id,p_recipient:'5511999990001'}]]);
}));
