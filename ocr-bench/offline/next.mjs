// Executar sem env: node ocr-bench/offline/next.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {inputs,truth,registry} from './cases.mjs';
import {extra} from './next-cases.mjs';
import {score,flows} from './score.mjs';
const root=new URL('../../',import.meta.url);
const pins={
  'api/_lib/ocr/pipeline.ts':'cc2e743e761e8cd7','api/_lib/ocr/decide.ts':'de814d7f1073db34',
  'api/_lib/ocr/label-parse.ts':'a26c62174f0b75fe','api/_lib/ocr/unit-hypotheses.ts':'abb1b12ae16577e5',
  'ocr-bench/offline/compare.mjs':'ce6cdd3024160c00','ocr-bench/offline/cases.mjs':'3256bfb8056284a4',
  'api/_lib/ocr/destination-d.ts':'8fd6915719a50e9c','api/_lib/ocr/hybrid-d.ts':'823ce9b5441c5a2d',
  'supabase/migrations/20261220000100_ocr_d.sql':'190c13ec4b618e21',
  'ocr-bench/offline/score.mjs':'de08d8fd572ea567','ocr-bench/offline/next-cases.mjs':'045a6739c6a5becd',
  'supabase/migrations/20261203000100_match_recipient_leading_zero.sql':'cceda14298a881f5',
  'supabase/migrations/20261218000100_ocr_modes.sql':'88e5e2db3b099e1a',
};
for(const [path,pin] of Object.entries(pins))assert.equal(createHash('sha256').update(readFileSync(new URL(path,root),'utf8').replaceAll('\r','')).digest('hex').slice(0,16),pin,path);
// compare.mjs bloqueia HTTP, rede e SDKs antes de carregar qualquer parte do motor.
const {simulate,partition,active,attempts}=await import('./compare.mjs');
const {decideD,readDestination}=await import('../../api/_lib/ocr/destination-d.ts');
const {localWithD}=await import('../../api/_lib/ocr/hybrid-d.ts');
const {createDb}=await import('../../tests/db/harness.mjs');
const all=[...inputs,...extra.map(e=>e.input)];
const {predictions}=await simulate(all);
const split=partition(all), rows=[...split.development,...split.test];
const db=await createDb();
try {
  await db.sql('update plans set published=true');
  const contexts=new Map();
  for(const [i,row] of rows.entries()){
    const members=active(registry,row.tenant,row.at);
    const key=JSON.stringify([row.tenant,members]);
    if(!contexts.has(key)){
      const k=contexts.size, owner=await db.createUser(`d${k}@offline.invalid`);
      const {tenant_id:t}=await db.rpc(owner,'provision_tenant',{p_request_id:crypto.randomUUID(),p_name:`Teste ${k}`,p_slug:`ensaio-d-${k}`,
        p_document:['11444777000161','11222333000181','04252011000110','00000000000191'][k],p_timezone:'America/Sao_Paulo',p_plan_code:'prime',p_cycle:'monthly'});
      const ids=new Map(),reverse=new Map();
      for(const m of members){
        if(!ids.has(m.unit)){
          const [{id}]=await db.sql('insert into units(tenant_id,block,label) values ($1,$2,$3) returning id',[t,m.block,m.apt]);
          ids.set(m.unit,id);reverse.set(id,m.unit);
        }
        const uid=await db.createUser(`d${k}-${m.person}@offline.invalid`,{name:m.name});
        await db.sql("insert into tenant_memberships (tenant_id,user_id,role,status) values ($1,$2,'morador','active')",[t,uid]);
        await db.sql('insert into unit_memberships(tenant_id,unit_id,user_id) values($1,$2,$3)',[t,ids.get(m.unit),uid]);
      }
      contexts.set(key,{t,reverse,owner});
    }
    const {t,reverse,owner}=contexts.get(key);
    // A verificação SQL pura não depende de uma operação gravada. Simular só a função interna no banco efêmero.
    const input=readDestination(row.read);
    const [{e}]=await db.sql('select app.ocr_d_evidence($1,$2,$3::jsonb) e',[t,input.name,JSON.stringify(input.pairs)]);
    const v=decideD(input,e,row.image), unit=reverse.get(v.unit);
    if(row.image){
      const actual=await localWithD({reader:{read:async()=>row.read,crop:globalThis.__offlineProvider},now:()=>0,
        match:(name,hyps)=>db.rpc(owner,'match_recipient_hypotheses',{p_tenant:t,p_name:name,p_hyps:JSON.stringify(hyps)})},
        {mode:'local',deadlineAt:10000,bytes:Buffer.alloc(0),requestId:'offline',mime:'image/jpeg'},
        async reading=>(await db.sql('select app.ocr_d_evidence($1,$2,$3::jsonb) e',[t,reading.name,JSON.stringify(reading.pairs)]))[0].e);
      assert.deepEqual(actual.d,v);assert.equal(actual.result.decision.unitId,v.unit);assert.equal(actual.result.decision.bulkEligible,false);
    }
    const result={action:{suggest:'sugerir',review:'revisar',visual:'visual'}[v.action]};
    if(v.action==='suggest'){
      assert.ok(unit);result.unit=unit;
      if(v.person){const norm=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase();
        const exact=members.filter(m=>m.unit===unit&&norm(m.name)===norm(input.name));assert.equal(exact.length,1); result.person=exact[0].person;}
    }else assert.equal(v.unit,null);
    assert.equal(predictions[i].key,`${row.tenant}:${row.id}`);
    predictions[i].next=result;
  }
  const [effects]=await db.sql('select (select count(*)::int from packages) packages,(select count(*)::int from ocr_external_usage) external_calls,(select count(*)::int from ocr_operations) operations');
  assert.deepEqual(effects,{packages:0,external_calls:0,operations:0});
}finally{await db.raw.close()}
const refs=new Map(truth);
for(const x of extra)if(x.reference)refs.set(`${x.input.tenant}:${x.input.id}`,x.reference);
const out=[];
for(const group of ['anterior','inedita','conjunto']){
  const cases=predictions.filter(p=>p.fold==='test'&&(group==='conjunto'||extra.some(({input})=>p.key===`${input.tenant}:${input.id}`)===(group==='inedita')));
  assert.equal(cases.length,group==='anterior'?38:group==='inedita'?12:50);
  for(const flow of flows){
    const prior=score(cases,refs,registry,'test',flow);
    const after=score(cases.map(p=>({...p,A:p.D,D:p.next})),refs,registry,'test',flow);
    const [a,,,old]=prior.metrics, d=after.metrics[3];
    assert.equal(d.wrong,0);assert.equal(d.personWrong,0);assert.equal(d.correct>=old.correct,true);
    assert.equal(after.changes.acerto_acerto,old.correct);
    if(flow==='total')assert.ok(d.correct>old.correct || d.manual<old.manual);
    for(const [rule,m] of [['A',a],['D',old],['D2',d]])out.push([group,flow,rule,m.n,m.ref,m.wrong,m.correct,m.sug,m.unverified,m.manual,m.visual,m.error5to15,m.error15to5,m.personCorrect,m.personWrong,m.personRef]);
  }
}
assert.deepEqual(attempts,{network:0,provider:0});
const csv=['bateria;fluxo;regra;n;ref;erros;acertos;sugestoes;sem_ref_sugeridas;revisoes;visuais;erro5_15;erro15_5;acertos_pessoa;erros_pessoa;ref_pessoa',...out.map(r=>r.map((x,i)=>r[2]==='A'&&[13,14].includes(i)?'nao_medido':x).join(';'))].join('\n')+'\n';
assert.ok(!/https?:|@|[a-f\d]{8}-[a-f\d]{4}-|sbp_|eyJ/i.test(csv)&&registry.every(m=>!csv.includes(m.name)));
if(process.argv.includes('--write'))writeFileSync(new URL('docs/OCR_D2.csv',root),csv,{flag:'wx'});
if(process.argv.includes('--check'))assert.equal(readFileSync(new URL('docs/OCR_D2.csv',root),'utf8').replaceAll('\r',''),csv);
console.log(csv,attempts);
