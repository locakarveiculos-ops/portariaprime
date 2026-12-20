import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { inputs,registry,truth,cutoff } from './cases.mjs';
import { simulate,attempts,alternatives,active,partition } from './compare.mjs';
import { score, flows, fraction } from './score.mjs';
let run;
const get = id => run.predictions.find(p=>p.key.endsWith(':'+id));
before(async()=>{run=await simulate()});

test('corte temporal e deduplicação por volume: primeira entrada válida, sem usar edições',()=>{
  assert.equal(run.duplicates,2);assert.equal(run.excluded,1);
  assert.equal(get('dev1').fold,'development');assert.equal(get('direct').fold,'test');
  assert.equal(run.predictions.length,new Set(run.predictions.map(p=>p.key)).size);
  assert.ok(get('direct') && get('duplicateVolume'));
  assert.equal(partition([{...inputs[0],tenant:'estranho'}]).excluded,1);
  assert.equal(partition([{...inputs[0],stage:'gemini'}]).excluded,1);
  assert.equal(partition([inputs[0],{...inputs[0],tenant:'b'}]).development.length,2);
});
test('5/15 em ambos os sentidos, tinta falhada e conflito legível nunca preenchem o destino em D',()=>{
  for(const id of ['missingOne','extraOne','both5','both15','wrongPrint','truncated','confusable','zeroConflict','legibleConflict','conflictBlur']){
    const d=get(id).D;assert.equal(d.action,'revisar',id);assert.equal(d.unit,undefined);
  }
  assert.equal(get('missingOne').C.unit,'u5');assert.equal(get('extraOne').C.unit,'u15');
  assert.equal(get('zero').D.unit,'zero');assert.equal(get('confusable').C.unit,'numeric');
});
test('marcadores, inversão única, conflito das duas orientações, dois moradores na unidade',()=>{
  assert.equal(get('direct').D.unit,'alpha');assert.equal(get('reverse').D.unit,'alpha');
  assert.notEqual(get('direct').D.person,get('reverse').D.person);
  assert.equal(get('ambiguous').D.action,'revisar');assert.equal(get('uniqueSwap').D.unit,'other');
  assert.equal(get('uniqueSwap2').D.unit,'b12');
});
test('isolamento entre vínculos e mudança de morador no limite exato',()=>{
  assert.equal(get('otherTenant').D.unit,'b15');assert.equal(get('extraOne').B.unit,'u5');
  assert.equal(get('dev2').D.person,'p10');assert.equal(get('newResident').D.person,'p11');
  assert.deepEqual(active(registry,'a',cutoff).filter(x=>x.unit==='moved').map(x=>x.person),['p11']);
  assert.equal(get('oldResident').D.action,'revisar');
});
test('sem semelhança como prova, sem usar remetente ou referência no lugar do destinatário',()=>{
  for(const id of ['homonyms','partial','sameFlat','sender','senderOnly','missingUnit','noName','noAddress','oldResident','partialName']){
    assert.equal(get(id).D.action,'revisar',id);assert.equal(get(id).D.person,undefined);
  }
  const row=inputs.find(x=>x.id==='direct'),snapshot=structuredClone(row);
  const res=alternatives(row.read,active(registry,row.tenant,row.at),true);
  assert.deepEqual(row,snapshot);assert.equal(res.D.unit,get('direct').D.unit);
  const fakeTruth=new Map();score(run.predictions,fakeTruth,registry,'test','total');assert.equal(get('direct').D.unit,res.D.unit);
});
test('segunda leitura só com imagem e dúvida visual, decisões não autorizam entrega',()=>{
  for(const id of ['glare','ink','blank','smudge'])assert.equal(get(id).D.action,'visual');
  assert.equal(get('noImage').D.action,'revisar');assert.equal(get('unknown').D.action,'revisar');
  for(const row of run.predictions)for(const rule of ['A','B','C','D']){
    assert.ok(['sugerir','revisar','visual'].includes(row[rule].action));
    assert.equal(Boolean(row[rule].unit),row[rule].action==='sugerir');
  }
});
test('denominadores, transições, erros por direção e ausência de confirmação',()=>{
  for(const flow of flows){const {metrics,changes,saved,added}=score(run.predictions,truth,registry,'test',flow);
    for(const m of metrics){assert.equal(m.n,m.sug+m.manual+m.visual);assert.equal(m.sug,m.correct+m.wrong+m.unverified);assert.equal(m.persons,m.personCorrect+m.personWrong+m.personUnverified)}
    assert.equal(Object.values(changes).reduce((x,y)=>x+y,0),metrics[0].n);
    assert.equal(metrics[0].visual-metrics[3].visual,saved-added);
    if(flow==='total'){
      assert.equal(metrics[3].wrong,0);assert.ok(metrics[3].correct>0);assert.ok(metrics[3].unverified>0);
      assert.equal(metrics[2].error5to15,1);assert.equal(metrics[2].error15to5,2);assert.equal(changes.erro_revisar,1);
      assert.equal(changes.acerto_erro+changes.revisar_erro+changes.visual_erro,0);
    }
  }
  assert.equal(fraction(0,0),'não medido');
});
test('nenhuma chamada de rede, provedor, imagem ou SDK',()=>{
  assert.deepEqual(attempts,{network:0,provider:0});
  assert.equal(globalThis.fetch.name,'denied');
});
