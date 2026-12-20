// Gera exclusivamente arquivos agregados a partir de ensaio fictício e inventário histórico congelado.
import { readFileSync,writeFileSync,existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { simulate,attempts } from './compare.mjs';
import { inputs,truth,registry } from './cases.mjs';
import { flows,score,table,fraction } from './score.mjs';
const base=new URL('../../',import.meta.url);
const revision='c44954ee049c5a42314b8bb1810bd7eac6b4dc69';
const hashes={ 'api/_lib/ocr/pipeline.ts':'cc2e743e761e8cd7','api/_lib/ocr/unit-hypotheses.ts':'abb1b12ae16577e5',
  'api/_lib/ocr/label-parse.ts':'a26c62174f0b75fe','api/_lib/ocr/decide.ts':'de814d7f1073db34',
  'api/ocr/analyze-label.ts':'0474d10a18aded5a','api/_lib/batch-worker.ts':'533b16f45fa130fe','src/lib/unit-match.ts':'e60a9575bc7bdc42'};
for(const [file,hash] of Object.entries(hashes))assert.equal(createHash('sha256').update(readFileSync(new URL(file,base),'utf8').replaceAll('\r','')).digest('hex').slice(0,16),hash,'Revisão diferente da referência: '+file);
const {predictions,excluded,duplicates}=await simulate();
const results=['development','test'].flatMap(fold=>flows.map(flow=>score(predictions,truth,registry,fold,flow)));
const summary=results.at(-1),[A,B,C,D]=summary.metrics;
const data=[];
function metric(source,fold,flow,rule,name,n,den=null){data.push([source,fold,flow,rule,name,n??'não medido',den??'',den? (100*n/den).toFixed(3):'não medido']);}
// Corte fixo. Totais verificados por inventory.sql; nenhum dado individual no arquivo.
for(const [flow,files,volumes] of [['sem_lote',1461,1459],['lote',245,245],['lote_nao_movido',69,69],['total',1775,1773]]){
  metric('inventario','historico',flow,'-','objetos',files,1775);metric('inventario','historico',flow,'-','volumes',volumes,1773);
  metric('inventario','historico',flow,'-','entradas_originais',0,volumes);
}
for(const [flow,n,paddle,ok,unknown] of [['individual',163,60,123,1],['lote',4,0,0,0],['total',167,60,123,1]]){
  metric('operacoes','historico',flow,'-','operacoes',n,167);metric('operacoes','historico',flow,'-','paddle_com_diagnostico',paddle,n);
  metric('operacoes','historico',flow,'-','reservas',ok+unknown,n);metric('operacoes','historico',flow,'-','respostas_ok',ok,ok+unknown);
  metric('operacoes','historico',flow,'-','timeout_incerto',unknown,ok+unknown);
  for(const rule of ['A','B','C','D'])for(const name of ['erro_destino','acerto_destino','pessoa_correta','cobertura','precisao','revisao','visual','erro_5_15','erro_15_5'])metric('comparacao_real','historico',flow,rule,name,null,0);
}
for(const [k,n] of Object.entries({individuais_sem_diagnostico:19,individuais_falha_local_com_diag:84,individuais_paddle_com_diag:60}))metric('operacoes','historico','individual','-',k,n,163);
for(const [k,n] of Object.entries({registros:inputs.length,edicoes_excluidas:excluded,repeticoes_excluidas:duplicates,desenvolvimento:predictions.length-A.n,teste_final:A.n}))metric('ficticio','selecao','total','-',k,n,inputs.length);
for(const [k,n] of Object.entries({sugestao:5,revisao_sem_reserva:30,segunda_opcao:25,tres_campos_presentes:32}))metric('observado','historico','individual','-',k,n,60);
for(const [k,n] of Object.entries({falha_local:91,sem_destino:33}))metric('reservas','historico','individual','-',k,n,124);
for(const r of results){
  for(const m of r.metrics){
    const add=(name,n,den)=>metric('ficticio',r.fold,r.flow,m.rule,name,n,den);
    add('avaliaveis',m.n);add('ref_unidade',m.ref,m.n);add('sem_ref_unidade',m.n-m.ref,m.n);add('ref_pessoa',m.personRef,m.n);
    add('cobertura',m.sug,m.n);add('precisao',m.correct,m.correct+m.wrong);add('erro_destino',m.wrong,m.ref);add('acerto_destino',m.correct,m.ref);
    add('sem_sugestao_com_ref',m.ref-m.correct-m.wrong,m.ref);add('sem_confirmacao_sugerida',m.unverified,m.sug);add('revisao',m.manual,m.n);add('visual',m.visual,m.n);
    add('erro_5_15',m.error5to15,m.from5);add('erro_15_5',m.error15to5,m.from15);
    add('pessoas_sugeridas',m.persons,m.n);add('pessoa_correta',m.persons?m.personCorrect:null,m.personRef);add('pessoa_incorreta',m.persons?m.personWrong:null,m.personRef);
    add('precisao_pessoa',m.persons?m.personCorrect:null,m.personCorrect+m.personWrong);add('sem_confirmacao_pessoa',m.persons?m.personUnverified:null,m.persons);
  }
  for(const [k,v] of Object.entries(r.changes))metric('transicao',r.fold,r.flow,'A_D',k,v,r.metrics[0].n);
  const [a,,,d]=r.metrics;
  metric('transicao',r.fold,r.flow,'A_D','visuais_evitadas',r.saved,a.visual);metric('transicao',r.fold,r.flow,'A_D','novas_visuais',r.added,a.n);
  metric('transicao',r.fold,r.flow,'A_D','saldo_visual',r.saved-r.added,a.visual);metric('transicao',r.fold,r.flow,'A_D','delta_revisoes',d.manual-a.manual,a.n);
}
const csv=[['fonte','particao','modalidade','regra','metrica','numerador','denominador','percentual'],...data].map(row=>row.join(';')).join('\n')+'\n';
function mdTable(headers,rows){return [headers,headers.map(()=> '---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')}
const test=results.filter(r=>r.fold==='test');const flat=test.flatMap(r=>r.metrics);
const units=mdTable(['Fluxo','Regra','Erradas/ref.','Corretas/ref.','Cobertura','Precisão','Revisão','Visual','Sug. sem ref./sug.','Sem ref./total'],flat.map(m=>table(m).slice(0,10)));
const persons=mdTable(['Fluxo','Regra','5 para 15','15 para 5','Precisão da pessoa','Pessoa certa/ref.','Pessoa errada/ref.','Pessoa sem ref./sug.'],flat.map(m=>[m.flow,m.rule,...table(m).slice(10)]));
const compare=mdTable(['Fluxo','Mantidos/acertos A','Acerto vira erro','Revisão vira erro','Visual vira erro','Erro vira revisão','Revisões a mais','Visuais evitadas','Novas visuais','Saldo/A visual'],test.map(r=>{
  const [a,,,d]=r.metrics,c=r.changes;
  return [r.flow,fraction(c.acerto_acerto,a.correct),fraction(c.acerto_erro,a.correct),fraction(c.revisar_erro,a.manual),fraction(c.visual_erro,a.visual),fraction(c.erro_revisar,a.wrong),fraction(d.manual-a.manual,a.n),fraction(r.saved,a.visual),fraction(r.added,a.n),fraction(r.saved-r.added,a.visual)];
}));
const report=`# OCR do Village Azaléia — avaliação offline de destino

**Resultado real: não medido.** Não há saída original recuperável para comparar os quatro métodos nas 1.775 fotos. Isso não significa zero erros. O menor número de erros **no teste fictício** foi de D: ${D.wrong}/${D.ref}, contra ${A.wrong}/${A.ref} em A. D preservou ${summary.changes.acerto_acerto}/${A.correct} acertos de A e aumentou as revisões de ${A.manual} para ${D.manual}. Não há evidência para alterar produção.

## 1. Auditoria das fontes reais — 20/12/2026

Repositório de publicação locakarveiculos-ops/portariaprime (remoto locakar; origin é espelho). Vercel confirmou o domínio de produção READY em **${revision}**. Worktree de leitura e testes: feat/ocr-piloto-azaleia. A main local 065c18b continha trabalho paralelo; não foi usada como referência nem modificada. O utilitário não lê fotos, banco remoto, variáveis de deploy ou logs operacionais.

O estudo anterior (.compare-az.mjs e .compare-run.mjs, locais, fora do Git) reprocessou JPEGs pelo Paddle local e conservou as regiões **só em memória**. O comparador antigo, verificado contra 1e45bc0, contou se algum par coincidiu com o cadastro final; a versão nova foi importada da árvore de trabalho daquela sessão, sem hash congelado e sem reaplicar a decisão final de c44954e. Os 806 e 886 pares entre hipóteses em 1.706 fotos não são acertos de sugestão, nem evidência independente. O acervo já orientou ajustes: qualquer análise posterior dele é exploratória.

O script original filtrava o UUID integral do piloto nos dois ramos, o prefixo do caminho, o bucket tenant-private e JPEG, sem intervalo fixo. O UUID foi conferido pelo slug e fuso, com **uma** correspondência. Nenhum ID individual foi exportado. O corte reconstruído é 19/12/2026 23:28, exclusivo (Brasília), antes da primeira foto adicional às 23:34. Datas dos objetos: **04/11/2026 13:03 a 19/12/2026 17:40**. Os totais e os grupos 15 (84) e 5 (144) coincidem com a saída arquivada. Sem manifesto imutável não se comprova identidade foto a foto.

| Metadados do piloto | Fotos distintas por caminho | Volumes distintos |
|---|---:|---:|
| Anexos sem vínculo de lote (não prova uso de OCR individual) | 1.461 | 1.459 |
| Anexos de encomendas de lote | 245 | 245 |
| Itens de lote sem baixa e sem foto movida | 69 | 69 |
| Total | 1.775 | 1.773 |

- Na consulta de 20/12 às 09:51, 1.798 objetos no escopo; 23 posteriores ao corte. Outros condomínios excluídos na origem, zero caminhos fora do piloto entre os incluídos. Não se contaram os acervos alheios.
- Dois anexos adicionais no mesmo volume não são dois volumes nem comprovam tentativas. Agrupar por condomínio e encomenda; sem encomenda, usar item de lote. Há 1.773 hashes cadastrados distintos de volumes, não hashes recalculados de cada foto. Não agrupar por nome, endereço ou rastreio. Restam 1.704 encomendas e 69 itens sem baixa. Os 245 itens movidos já constam nos anexos; não somar duas vezes.
- **Exclusão decisiva: 1.773/1.773 sem entrada Paddle pré-correção reutilizável; elegíveis A/B/C/D = 0.** Destinos independentes e pessoas verificadas vinculáveis a essas entradas: 0. Não usar baixa, unidade final, pessoa que retirou, sugestão nem campos enriquecidos como verdade. Os 69 sem baixa também não têm referência de destino. Não somar essas exclusões sobrepostas.
- Os 314 itens de lote disponíveis têm 314 chaves e hashes, zero tentativas adicionais no contador, 13 sem tentativa, 166 com JSON normalizado, nenhum comprovado como Paddle original. Os 4 itens das operações híbridas de teste não estão mais na tabela. A fila de comparação tinha 3 registros individuais sem resultado. Os benchmarks locais de desempenho são fictícios e não guardam entrada real do piloto.
- Não há uma fotografia histórica íntegra das vigências e dos nomes na data de cada decisão. Não se simulou o passado com o cadastro atual. Nem mesmo uma simulação com cadastro atual tem entrada real válida. Não foi feita nova leitura de imagem.

### Evidência operacional real, não contrafactual

Operações disponíveis entre 17/12 21:18 e 19/12 17:39, até o mesmo corte. **População separada**, versões variadas; não há uma chave de ligação confiável das operações individuais às 1.775 fotos. O aplicativo gera outro identificador ao reler. Um registro por chave não significa uma etiqueta por chave. Não extrapolar para o fluxo legado, CNH ou faturamento.

| Modalidade | Operações distintas | Com diagnóstico | Paddle com diagnóstico | Reservas Gemini | Respostas OK | Resultado incerto |
|---|---:|---:|---:|---:|---:|---:|
| Individual | 163 | 144/163 | 60/163 | 124/163 | 123/124 | 1/124 |
| Lote | 4 | 0/4 | 0/4 | 0/4 | não medido | não medido |
| Total | 167 | 144/167 | 60/167 | 124/167 | 123/124 | 1/124 |

Das 124 reservas em ocr_external_usage, 91 por falha local e 33 por destino insuficiente. 124 chaves distintas, nenhuma duplicada na tabela; tentativas de transporte e repetições físicas da mesma foto: **não medido**. Timeout incerto não prova resposta nem cobrança. As 84 falhas locais com diagnóstico e as 19 individuais sem diagnóstico não podem ser reclassificadas como leituras Paddle. Os 60 diagnósticos com Paddle contêm indicadores de presença, não os valores ou a geometria: 32/60 (53,3%) indicavam nome, bloco e apartamento; 5/60 (8,3%) sugestões, 30/60 (50,0%) revisões sem reserva e 25/60 (41,7%) reservas. Precisão de unidade, identificação pessoal e redução real do Gemini: **não medido** em ambas as modalidades, para todas as variantes.

## 2. Experimento controlado com regiões fictícias

${inputs.length} entradas, ${excluded} edição rejeitada, ${duplicates} repetições excluídas pela primeira tentativa original por condomínio e volume, 4 casos de desenvolvimento e ${A.n} finais. A divisão UTC é anterior a 01/02/2026 para desenvolvimento e a partir dessa data para teste, com a repetição do mesmo volume na partição da primeira entrada. Não houve ajuste de limiar por nome. São casos de borda construídos, não uma amostra representativa. As referências são gabaritos de cenário separados da decisão. Cada variante recebe a mesma leitura e a mesma vigência; nenhum dado posterior entra no cálculo.

- **A:** pipeline real local c44954e, leitor fictício que devolve as regiões originais na ordem, com caixas e confiança; SQL real em PGlite isolado. Reproduz o ponto de decisão do híbrido antes de reservar o Gemini: sugestão explícita é sugestão; conflito ou candidata manual sem releitura é revisão; demais casos com imagem pedem segunda leitura. A intenção não garante orçamento ou resposta. Não executa servidor HTTP, fila ou modelo.
- **B:** só nome completo normalizado e único no cadastro ativo. **C:** só par inteiro de endereço, único entre as interpretações válidas. Não usam segunda leitura; o zero é estrutural, não economia.
- **D:** nome completo normalizado, sem iniciais ou aproximação, uma pessoa e um vínculo de unidade; exige par inteiro compatível. Sem remover zeros nem trocar caracteres. Marcadores fixam os papéis; sem marcadores, testa as duas ordens e recusa duas soluções. O par 5/15 de mesmo apartamento exige revisão. Dúvida visual com imagem pode pedir releitura; conflito de cadastro prevalece. Sem sugestão, o destino permanece vazio. Toda sugestão ainda exige confirmação humana.
- Fluxo individual: api/ocr/analyze-label.ts:311; lote: api/_lib/batch-worker.ts:61. A usa api/_lib/ocr/pipeline.ts e match_recipient_hypotheses / batch_match_hypotheses (20261218000100_ocr_modes.sql:308 e :328), que consultam match_recipient (20261203000100_match_recipient_leading_zero.sql:20). batch_match (20261201000100_package_batches.sql:277) é usado no fluxo atual ou após a reserva, não como entrada. src/lib/unit-match.ts:8 é busca de tela, não o motor de decisão.

### Unidade — teste final, apenas fictício

${units}

Ref. = destino verificado. Cobertura = sugestões/avaliáveis. Precisão = acertos/sugestões com referência. Revisão e visual usam todos os avaliáveis; sug. sem ref. é a parcela sugerida sem confirmação independente. Não se conta abstenção como acerto. Nenhuma ação executa entrega.

### Blocos e pessoa — teste final, apenas fictício

${persons}

Direções por bloco confirmado, inclusive abstenções no denominador. Pessoa é um identificador fictício exato, não similaridade de texto. A e C não retornam uma pessoa individual verificável. Há ${A.personRef}/${A.n} referências de pessoa. Uma pessoa correta não implica destino correto nem o inverso.

### Mudanças de A para D — teste final

${compare}

Matriz completa (incluindo células zeradas) no CSV. Dos ${A.correct} acertos de A, ${summary.changes.acerto_acerto} permaneceram corretos, ${summary.changes.acerto_revisar} viraram revisão e ${summary.changes.acerto_visual} viraram pedidos visuais. Uma revisão virou acerto. O erro de A era um nome parcial com endereço coincidente com outro cadastro; D não preencheu o destino. Não apareceu novo erro de D entre os casos pontuáveis. Zero observado não é garantia.

Revisões diretas: ${A.manual} para ${D.manual}, diferença de ${D.manual-A.manual}/${A.n} (+${((D.manual-A.manual)*100/A.n).toFixed(1).replace('.',',')} pontos percentuais). Não se mediu o trabalho posterior à reserva nem o tempo do porteiro. Segunda leitura: ${A.visual} para ${D.visual}, ${summary.saved} evitadas e ${summary.added} novas, saldo ${summary.saved-summary.added} a menos (${fraction(summary.saved-summary.added,A.visual)}). No lote a demanda aumenta. Não são chamadas feitas ou economia observada. Os resultados reais permanecem não medidos.

## 3. Reprodução e recomendação

Na raiz da worktree da revisão indicada, com Node 26 e dependências já existentes, sem .env:

~~~sh
node --test ocr-bench/offline/compare.test.mjs
node ocr-bench/offline/report.mjs --check
node ocr-bench/offline/report.mjs --write
~~~

O primeiro executa 8 testes. O segundo recalcula os cenários e confere os arquivos; o terceiro regenera apenas os documentos locais. Inventário fixo no gerador, não consultado automaticamente. Para recontar metadados em ambiente autorizado, use separadamente os dois SELECTs em ocr-bench/offline/inventory.sql, vinculando o UUID conferido do piloto. Resultados de inventário podem mudar com retenção e correções. Nenhum caminho do ensaio lê arquivos de imagem. O bloqueio de rede, substituição dos módulos de integração antes do import e asserções registraram ${attempts.network} tentativas de rede e ${attempts.provider} de provedor durante a simulação. As consultas anteriores de metadados não fazem parte dessa simulação.

Arquivos novos: ocr-bench/offline/{cases.mjs,compare.mjs,compare.test.mjs,score.mjs,inventory.sql,report.mjs} e docs/OCR_COMPARACAO_OFFLINE.{md,csv}. Nenhum arquivo do produto alterado.

**Recomendação: não ativar D.** Para uma comparação futura autorizada, separar um período inédito com chave pseudônima por volume, tentativa e fluxo, saída original anterior à edição e ao Gemini (regiões, confiança, geometria, qualidade e disponibilidade da imagem), cadastro versionado na leitura e gabarito independente por unidade e, se possível, pessoa. Registrar decisões e resultado da reserva separadamente, com acesso mínimo, prazo de retenção e descarte. Comparar em paralelo sem afetar a portaria. Não foi ativada coleta. Nenhuma publicação, alteração de produção ou chamada ao Gemini nesta avaliação.
`;
for(const [ext,text] of [['md',report],['csv',csv]]){
  const path=new URL(`docs/OCR_COMPARACAO_OFFLINE.${ext}`,base);
  if(process.argv[2]==='--check')assert.ok(readFileSync(path,'utf8').replaceAll('\r','')===text,`Arquivo ${ext} divergente`);
  else if(process.argv[2]==='--write'){
    if(existsSync(path)&&readFileSync(path,'utf8').replaceAll('\r','')!==text)throw Error('Preserve o relatório anterior antes de regenerar');
    if(!existsSync(path))writeFileSync(path,text,{flag:'wx'});
  }else throw Error('Escolha --check ou --write');
}
console.log('OK:',predictions.length,'volumes fictícios;',A.n,'no teste final;',data.length,'métricas agregadas;',attempts);
