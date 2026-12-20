// A referência é aplicada apenas após todas as decisões. Nunca usar nomes ou códigos de pessoas na saída.
export const variants=['A','B','C','D'];
export const flows=['individual','lote','total'];
const status=(answer,ref)=>answer.action!=='sugerir'?answer.action:!ref?.unit?'sem_ref':answer.unit===ref.unit?'acerto':'erro';
const transitionKeys=['acerto','erro','revisar','visual','sem_ref'];
export function score(predictions,truth,registry,fold,flow){
  const rows=predictions.filter(x=>x.fold===fold&&(flow==='total'||flow===x.flow));
  const metrics=variants.map(rule=>{
    const m={fold,flow,rule,n:rows.length,ref:0,sug:0,correct:0,wrong:0,unverified:0,manual:0,visual:0,
      personRef:0,persons:0,personCorrect:0,personWrong:0,personUnverified:0,from5:0,from15:0,error5to15:0,error15to5:0};
    for(const x of rows){
      const y=x[rule], ref=truth.get(x.key);
      const block=unit=>registry.find(v=>v.tenant===x.key.split(':')[0]&&v.unit===unit)?.block;
      const family=unit=>/^0*15[A-Z]?$/i.test(block(unit))?15:/^0*5[A-Z]?$/i.test(block(unit))?5:0;
      if(ref?.unit){m.ref++; if(family(ref.unit)===5)m.from5++;if(family(ref.unit)===15)m.from15++;}
      if(ref?.person)m.personRef++;
      if(y.action==='revisar')m.manual++;
      else if(y.action==='visual')m.visual++;
      else if(y.action==='sugerir'){
        m.sug++;
        if(!ref?.unit)m.unverified++;
        else if(y.unit===ref.unit)m.correct++;
        else { m.wrong++;
          if(family(ref.unit)===5 && family(y.unit)===15)m.error5to15++;
          if(family(ref.unit)===15 && family(y.unit)===5)m.error15to5++;
        }
        if(y.person){m.persons++;if(!ref?.person)m.personUnverified++;else if(y.person===ref.person)m.personCorrect++;else m.personWrong++;}
      } else throw Error('Decisão inválida');
    }
    return m;
  });
  const changes=Object.fromEntries(transitionKeys.flatMap(a=>transitionKeys.map(d=>[`${a}_${d}`,0])));
  let saved=0,added=0;
  for(const x of rows){const ref=truth.get(x.key);changes[`${status(x.A,ref)}_${status(x.D,ref)}`]++;
    if(x.A.action==='visual'&&x.D.action!=='visual')saved++;
    if(x.A.action!=='visual'&&x.D.action==='visual')added++;
  }
  return {fold,flow,metrics,changes,saved,added};
}
export function fraction(a,b){return b?`${a}/${b} (${(100*a/b).toFixed(1).replace('.',',')}%)`:'não medido'}
export function table(m){return [m.flow,m.rule,fraction(m.wrong,m.ref),fraction(m.correct,m.ref),fraction(m.sug,m.n),fraction(m.correct,m.correct+m.wrong),fraction(m.manual,m.n),fraction(m.visual,m.n),fraction(m.unverified,m.sug),fraction(m.n-m.ref,m.n),fraction(m.error5to15,m.from5),fraction(m.error15to5,m.from15),fraction(m.personCorrect,m.personCorrect+m.personWrong),m.persons?fraction(m.personCorrect,m.personRef):'não medido',m.persons?fraction(m.personWrong,m.personRef):'não medido',fraction(m.personUnverified,m.persons)];}
