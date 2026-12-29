// Portaria Prime • Somente leitura, sem rede e sem dependências externas.
// Uso com Node 20+   node verificar.mjs [diretório-das-matrizes] [--modelo]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const args=process.argv.slice(2);
const modelo=args.includes('--modelo');
const base=path.resolve(args.find(arg=>arg!=='--modelo') || path.dirname(fileURLToPath(import.meta.url)));
const keys=Array.from({length:51},(_,i)=>'PP-'+String(i+1).padStart(2,'0'));
for(const [c,n] of Object.entries({E:4,A:6,S:8,X:6})){
 for(let i=1;i<=n;i++)keys.push(c+i);
}
const pre=new Set([9,10,11,17,18,19,20,21,22,24,25,26,27,29,39,40,41,43,44,45,46,48,49,50,51].map(k=>'PP-'+String(k).padStart(2,'0')));
const profiles=['vertical','casas','comercial','misto','temporada','industrial'];
const modes=['presencial','hibrida','remota','sem_porteiro_fixo'];
const combinations=profiles.flatMap(p=>modes.map(m=>p+'/'+m));
const matrixCols='id titulo origem implementacao revisao codigo testes comando resultado_local ambiente evidencia campo prova_campo pendencia proximo_teste'.split(' ');
const sceneCols='perfil operacao porteiro sindico morador rota_direta isolamento contingencia revisao evidencia pendencia'.split(' ');
const checks=sceneCols.slice(2,8);
const errors=[],blocks=[],open=[],actual=new Set();
let done=0,checked=0,field=0;
const issue=(id,m)=>errors.push(id+' · '+m);
const impl=['PENDENTE','INTEGRADO','REUTILIZADO','NOVO','PARCIAL','BLOQUEADO'];
const outcomes=['PASSOU','FALHOU','NAO_EXECUTADO','IGNORADO'];
const marks=['PENDENTE','COMPROVADO','NAO_APLICAVEL','A_AVALIAR'];
const vacant=s=>!s||/^(?:[-—?]+|a definir|a medir|todo|tbd|n\/?a|pendente|nenhum|sem evid[eê]ncia|sem prova|não informado)$/i.test(s.trim());
function parseCsv(source){
 let rows=[],row=[],v='',quoted=false,afterQuote=false;
 const text=source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')+'\n';
 for(let i=0;i<text.length;i++){
  let c=text[i];
  if(quoted){
   if(c!=='"')v+=c;
   else if(text[i+1]==='"'){v+='"';i++}
   else{quoted=false;afterQuote=true}
   continue;
  }
  if(afterQuote&&c!==';'&&c!=='\n')throw Error('caractere após aspas na linha de registro '+(rows.length+1));
  if(c==='"'){if(v)throw Error('aspas irregulares no registro '+(rows.length+1));quoted=true}
  else if(c===';'||c==='\n'){
   row.push(v.trim());v='';afterQuote=false;
   if(c==='\n'){if(row.length>1||row[0])rows.push(row);row=[]}
  }else{v+=c}
 }
 if(quoted)throw Error('campo com aspas não fechado');
 return rows
}
function readTable(name,cols){
 let rows=parseCsv(fs.readFileSync(path.join(base,name),'utf8'));
 let hdr=rows.shift()||[];
 if(new Set(hdr).size!==hdr.length||cols.some(col=>!hdr.includes(col)))throw Error('colunas ausentes ou repetidas em '+name);
 return rows.map((r,i)=>{
  if(r.length!==hdr.length)throw Error(name+' linha de registro '+(i+2)+' com número de colunas incorreto');
  return Object.fromEntries(hdr.map((k,j)=>[k,r[j]??'']))
 })
}
function assure(id,r,cols){
 for(let c of cols)if(vacant(r[c]))issue(id,'falta '+c)
}
function checkSha(id,r) {
 if(!/^[a-fA-F0-9]{7,64}$/.test(r.revisao))issue(id,'revisão deve ser o SHA local testado');
 else actual.add(r.revisao.toLowerCase())
}
function evidence(id,rel){
 if(vacant(rel))return;
 const target=path.resolve(base,rel);
 try{
  let f=fs.realpathSync(target);
  let delta=path.relative(fs.realpathSync(base),f);
  if(!delta||delta.split(path.sep)[0]==='..'||path.isAbsolute(delta)||path.isAbsolute(rel))throw Error();
  const stat=fs.statSync(f);
  if(!stat.isFile()||stat.size<1)throw Error();
 }catch{issue(id,'evidencia deve indicar um arquivo local não vazio, relativo à pasta dos relatórios')}
}
function unique(xs,expected,name){
 let found=new Set();
 for(let id of xs){if(found.has(id))issue(name,'repetido '+id);if(!expected.includes(id))issue(name,'ID inesperado '+id);found.add(id)}
 for(let k of expected)if(!found.has(k))issue(name,'falta '+k)
}
try{
 const m=readTable('MATRIZ_75.csv',matrixCols),z=readTable('CENARIOS_24.csv',sceneCols);
 unique(m.map(r=>r.id),keys,'Matriz');
 unique(z.map(r=>r.perfil+'/'+r.operacao),combinations,'Cenários');
 for(const r of m){
  const id=r.id;
  assure(id,r,['titulo','origem']);
  if(!impl.includes(r.implementacao)||!outcomes.includes(r.resultado_local)||!marks.includes(r.campo))issue(id,'estado inválido');
  if(pre.has(id)&&['A_AVALIAR','NAO_APLICAVEL'].includes(r.campo))issue(id,'a dependência externa original precisa ficar registrada');
  if(r.campo==='COMPROVADO'||r.campo==='NAO_APLICAVEL')assure(id,r,['prova_campo']);
  if(r.campo==='PENDENTE'){open.push(id);assure(id,r,['pendencia','proximo_teste'])}
  if(r.campo==='A_AVALIAR'&&!modelo)blocks.push(id+' · falta classificar campo');
  if(r.campo==='COMPROVADO')field++;
  const integrated=['INTEGRADO','REUTILIZADO','NOVO'].includes(r.implementacao);
  if(['PASSOU','FALHOU'].includes(r.resultado_local)){
   assure(id,r,['revisao','codigo','testes','comando','ambiente','evidencia']);checkSha(id,r);evidence(id,r.evidencia)
  }
  if(r.resultado_local==='PASSOU'&&!integrated)issue(id,'implementação incompleta com resultado PASSOU');
  if(r.resultado_local==='PASSOU'&&integrated)done++;
  else if(!modelo){blocks.push(id+' · '+r.implementacao+' / '+r.resultado_local);assure(id,r,['pendencia','proximo_teste'])}
 }
 for(const r of z){
  let id=r.perfil+'/'+r.operacao;
  if(checks.some(k=>!outcomes.includes(r[k])))issue(id,'estado de cenário inválido');
  if(checks.some(k=>['PASSOU','FALHOU'].includes(r[k]))){assure(id,r,['revisao','evidencia']);checkSha(id,r);evidence(id,r.evidencia)}
  if(checks.every(k=>r[k]==='PASSOU'))checked++;
  else if(!modelo){blocks.push(id+' · cobertura pendente');assure(id,r,['pendencia'])}
 }
 if(actual.size>1)issue('Revisão','usar o mesmo SHA de produto para a rodada final');
 console.log('Estrutura documental. Linhas de requisitos '+m.length+'. Combinações '+z.length+'.');
 console.log('Resultados declarados, sujeitos à revisão. Itens com PASSOU '+done+'/75. Combinações completas '+checked+'/24. Campo declarado comprovado '+field+'.');
 console.log('Aguardando prova externa ('+open.length+') '+open.join(', '));
 if(errors.length)console.error('Inconsistências ('+errors.length+')\n'+errors.join('\n'));
 if(blocks.length)console.error('Pendências locais ou de classificação ('+blocks.length+')\n'+blocks.join('\n'));
 if(modelo)console.log('MODO MODELO. Apenas conferência de estrutura.');
 console.log('O verificador não executa testes, não verifica o conteúdo das provas e não autoriza publicação ou homologação.');
 process.exitCode=errors.length?1:blocks.length?2:0;
}catch(e){console.error('Não foi possível conferir as matrizes. '+e.message);process.exitCode=1}
