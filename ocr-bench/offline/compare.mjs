// Executar em processo isolado, sem arquivo de ambiente. Nenhuma imagem ou conexão externa.
import { registerHooks } from 'node:module';
import net from 'node:net';
import { strict as assert } from 'node:assert';
import { inputs, registry, cutoff } from './cases.mjs';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import dgram from 'node:dgram';

export const attempts = { network:0, provider:0 };
const denied = () => { attempts.network++; throw Error('Rede proibida no ensaio'); };
globalThis.fetch = denied;
net.Socket.prototype.connect = denied;
net.connect = net.createConnection = tls.connect = dgram.createSocket = denied;
http.request = http.get = https.request = https.get = denied;
globalThis.WebSocket = denied;
syncBuiltinESMExports();
// Substituição antes dos imports: nem o SDK nem o cliente HTTP do OCR são carregados.
globalThis.__offlineProvider = () => { attempts.provider++; throw Error('Provedor bloqueado'); };
registerHooks({resolve(spec, ctx, next) {
  if (ctx.parentURL?.includes('/api/_lib/ocr/')) {
    if (['./local-client.js','./gemini-economy.js'].includes(spec)) return { shortCircuit:true,
      url:'data:text/javascript,export class LocalOcrError extends Error{};export const economyRead=globalThis.__offlineProvider;' };
    if (!['./unit-hypotheses.js','./label-parse.js','./decide.js','./pipeline.js','./destination-d.js'].includes(spec)) throw Error('Dependência não permitida no OCR');
    return next(spec.replace(/\.js$/,'.ts'),ctx);
  }
  if (/^@google\/genai|^@supabase\//.test(spec)) throw Error('SDK externo não permitido');
  return next(spec,ctx);
}});
const { runLabelPipeline,reviewCandidate } = await import('../../api/_lib/ocr/pipeline.ts');
const { parseLocalRead } = await import('../../api/_lib/ocr/label-parse.ts');
const { unitHypotheses } = await import('../../api/_lib/ocr/unit-hypotheses.ts');
const { createDb } = await import('../../tests/db/harness.mjs');

export function partition(records) {
  const seen=new Set(), out={development:[],test:[],duplicates:0,excluded:0};
  for(const row of [...records].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))){
    if (!['a','b'].includes(row.tenant) || !row.id || !Number.isFinite(Date.parse(row.at)) || !['individual','lote'].includes(row.flow) ||
        row.stage!=='paddle_original' || !Array.isArray(row.read?.regions)) {out.excluded++;continue;}
    const key=`${row.tenant}:${row.id}`;
    if(seen.has(key)){out.duplicates++;continue;}
    seen.add(key);
    out[Date.parse(row.at)<Date.parse(cutoff)?'development':'test'].push(row);
  }
  return out;
}
export const active = (rows,tenant,at) => rows.filter(x=>x.tenant===tenant && (!x.from||x.from<=at)&&(!x.until||at<x.until));
const norm = x => (x||'').normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase().replace(/\s+/g,' ');
const review = why => ({action:'revisar',why});
const suggest = (unit,person) => ({action:'sugerir',unit,person});
const visual = (image,why) => image ? {action:'visual',why} : review(why);
const unique = a => [...new Set(a)];

// B e C recebem apenas o sinal correspondente. D não usa os IDs previstos por A.
export function alternatives(read, members, image) {
  const label=parseLocalRead(read);
  const {recipientName:name,complement,local}=label;
  const tokens = norm(name).split(' ').filter(t=>!['DA','DE','DO','DAS','DOS','E'].includes(t));
  const full = tokens.length>=2 && tokens.every(t=>/^\p{L}{2,}(?:[-']\p{L}+)*$/u.test(t));
  const names=full && local.destinationFound && norm(name)!==norm(label.senderName) ? members.filter(x=>norm(x.name)===norm(name)) : [];
  const person=unique(names.map(x=>x.person));
  const B=person.length===1 && unique(names.map(x=>x.unit)).length===1 ? suggest(names[0].unit,person[0]) : review('nome');
  const parsed=unitHypotheses({complement,complementScore:local.complementScore});
  // Nem variantes por caractere nem remoção de zeros. Aceitar os tokens inteiros, nas posições autorizadas.
  const hyps=parsed.hypotheses.filter(h=>!h.lowConfidence&&!h.transforms.includes('zero à esquerda')&&h.block&&h.unit);
  const address=unique(hyps.flatMap(h=>members.filter(m=>norm(m.block)===norm(h.block)&&norm(m.apt)===norm(h.unit)).map(m=>m.unit)));
  const C=address.length===1 ? suggest(address[0]) : review('endereço');
  function combined(){
    if(local.injectedTextIgnored || !local.destinationFound || (name&&norm(name)===norm(label.senderName))) return review('origem');
    if(person.length>1 || unique(names.map(m=>m.unit)).length>1 || address.length>1) return review('ambiguidade');
    if(hyps.length && !address.length) return review('endereço fora do cadastro');
    if(address.length && names.length && names[0].unit!==address[0]) return review('conflito');
    if(name && full && !names.length && local.recipientScore>=0.8 && !local.qualityWarnings.includes('glare')) return review('nome fora do cadastro');
    if(address.length && members.some(m=>m.unit===address[0] && /^1?5[A-Z]?$/.test(norm(m.block)) && members.some(v=>
      norm(v.apt)===norm(m.apt) && norm(v.block)===(norm(m.block).startsWith('1')?norm(m.block).slice(1):'1'+norm(m.block))))) return review('blocos 5/15');
    if(local.complementAltConflict || local.qualityWarnings.some(w=>['blur','glare','dark','low_contrast'].includes(w)) ||
        (local.complementScore??1)<0.8 || (local.recipientScore??1)<0.8) return visual(image,'dúvida visual');
    if(!name||!complement||!hyps.length||!full||local.recoveredComplement) return review('incompleto');
    if(B.action!=='sugerir'||C.action!=='sugerir'||B.unit!==C.unit) return review('cadastro');
    return suggest(C.unit,B.person);
  }
  return {B,C,D:combined()};
}

// PGlite em memória. Um contexto por recorte temporal e condomínio, com os mesmos vínculos das demais regras.
async function snapshot(db, members, index){
  const user=await db.createUser(`operador${index}@offline.invalid`);
  const {tenant_id:t}=await db.rpc(user,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:`Ensaio ${index}`,p_slug:`offline-${index}`,
    p_document:['11444777000161','11222333000181','04252011000110','00000000000191'][index],p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
  const ids=new Map(), reverse=new Map(), persons=new Map();
  for(const m of members){
    if(!ids.has(m.unit)){
      const [{id}]=await db.sql('insert into units(tenant_id,block,label) values ($1,$2,$3) returning id',[t,m.block,m.apt]);
      ids.set(m.unit,id);reverse.set(id,m.unit);
    }
    if(!persons.has(m.person)){
      const id=await db.createUser(`f${index}-${m.person}@offline.invalid`,{name:m.name});
      await db.sql("insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,'morador','active')",[t,id]);
      persons.set(m.person,id);
    }
    await db.sql('insert into unit_memberships(tenant_id,unit_id,user_id) values($1,$2,$3)',[t,ids.get(m.unit),persons.get(m.person)]);
  }
  const [{id:batch}]=await db.sql("insert into package_batches(tenant_id,created_by,courier_name,received_by_name) values ($1,$2,'Fictício','Operador') returning id",[t,user]);
  const [{id:item}]=await db.sql("insert into package_batch_items(batch_id,tenant_id,position,photo_path,label_sha256) values ($1,$2,1,'sem-arquivo',repeat('a',64)) returning id",[batch,t]);
  return {reverse, match:flow=>async(name,hyps)=>flow==='lote' ?
    (await db.service('select public.batch_match_hypotheses($1,$2,$3::jsonb) r',[item,name,JSON.stringify(hyps)]))[0].r :
    db.rpc(user,'match_recipient_hypotheses',{p_tenant:t,p_name:name,p_hyps:JSON.stringify(hyps)})};
}
async function baseline({read,flow,image,retry},ctx){
  // O modo híbrido de produção chama primeiro o pipeline em modo local. O leitor só devolve as regiões fictícias.
  const r=await runLabelPipeline({reader:{read:async()=>read,crop:globalThis.__offlineProvider},match:ctx.match(flow),now:()=>0,
    gemini:null,budget:null},{mode:'local',deadlineAt:flow==='lote'?10000:12000,requestId:'offline',bytes:Buffer.alloc(0),mime:'image/jpeg'});
  assert.equal(r.external.called,false);
  if(r.decision.decision==='suggest'){
    const id=ctx.reverse.get(r.decision.unitId);assert.ok(id);return suggest(id);
  }
  if(r.decision.conflict || (reviewCandidate(r) && !(flow==='individual' && retry))) return review('conferência');
  return visual(image,'reserva do híbrido');
}
export async function simulate(records=inputs){
  const split=partition(records),db=await createDb(),contexts=new Map(),predictions=[];
  try{
    await db.sql('update plans set published=true');
    for(const fold of ['development','test']) for(const row of split[fold]){
      const {id,tenant,at,read,flow,image,retry}=row;
      const members=active(registry,tenant,at), key=JSON.stringify([tenant,members]);
      if(!contexts.has(key))contexts.set(key,await snapshot(db,members,contexts.size));
      const A=await baseline({read,flow,image,retry},contexts.get(key));
      predictions.push({key:`${tenant}:${id}`,flow,fold,A,...alternatives(read,members,image)});
    }
    const [effects]=await db.sql('select (select count(*)::int from packages) packages,(select count(*)::int from ocr_external_usage) external_calls,(select count(*)::int from ocr_operations) operations');
    assert.deepEqual(effects,{packages:0,external_calls:0,operations:0});
    assert.deepEqual(attempts,{network:0,provider:0});
    return {predictions,excluded:split.excluded,duplicates:split.duplicates};
  } finally {await db.raw.close()}
}
