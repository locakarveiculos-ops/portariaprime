# OCR do Village Azaléia — avaliação offline de destino

**Resultado real: não medido.** Não há saída original recuperável para comparar os quatro métodos nas 1.775 fotos. Isso não significa zero erros. O menor número de erros **no teste fictício** foi de D: 0/33, contra 1/33 em A. D preservou 7/11 acertos de A e aumentou as revisões de 20 para 25. Não há evidência para alterar produção.

## 1. Auditoria das fontes reais — 20/12/2026

Repositório de publicação locakarveiculos-ops/portariaprime (remoto locakar; origin é espelho). Vercel confirmou o domínio de produção READY em **c44954ee049c5a42314b8bb1810bd7eac6b4dc69**. Worktree de leitura e testes: feat/ocr-piloto-azaleia. A main local 065c18b continha trabalho paralelo; não foi usada como referência nem modificada. O utilitário não lê fotos, banco remoto, variáveis de deploy ou logs operacionais.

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

45 entradas, 1 edição rejeitada, 2 repetições excluídas pela primeira tentativa original por condomínio e volume, 4 casos de desenvolvimento e 38 finais. A divisão UTC é anterior a 01/02/2026 para desenvolvimento e a partir dessa data para teste, com a repetição do mesmo volume na partição da primeira entrada. Não houve ajuste de limiar por nome. São casos de borda construídos, não uma amostra representativa. As referências são gabaritos de cenário separados da decisão. Cada variante recebe a mesma leitura e a mesma vigência; nenhum dado posterior entra no cálculo.

- **A:** pipeline real local c44954e, leitor fictício que devolve as regiões originais na ordem, com caixas e confiança; SQL real em PGlite isolado. Reproduz o ponto de decisão do híbrido antes de reservar o Gemini: sugestão explícita é sugestão; conflito ou candidata manual sem releitura é revisão; demais casos com imagem pedem segunda leitura. A intenção não garante orçamento ou resposta. Não executa servidor HTTP, fila ou modelo.
- **B:** só nome completo normalizado e único no cadastro ativo. **C:** só par inteiro de endereço, único entre as interpretações válidas. Não usam segunda leitura; o zero é estrutural, não economia.
- **D:** nome completo normalizado, sem iniciais ou aproximação, uma pessoa e um vínculo de unidade; exige par inteiro compatível. Sem remover zeros nem trocar caracteres. Marcadores fixam os papéis; sem marcadores, testa as duas ordens e recusa duas soluções. O par 5/15 de mesmo apartamento exige revisão. Dúvida visual com imagem pode pedir releitura; conflito de cadastro prevalece. Sem sugestão, o destino permanece vazio. Toda sugestão ainda exige confirmação humana.
- Fluxo individual: api/ocr/analyze-label.ts:311; lote: api/_lib/batch-worker.ts:61. A usa api/_lib/ocr/pipeline.ts e match_recipient_hypotheses / batch_match_hypotheses (20261218000100_ocr_modes.sql:308 e :328), que consultam match_recipient (20261203000100_match_recipient_leading_zero.sql:20). batch_match (20261201000100_package_batches.sql:277) é usado no fluxo atual ou após a reserva, não como entrada. src/lib/unit-match.ts:8 é busca de tela, não o motor de decisão.

### Unidade — teste final, apenas fictício

| Fluxo | Regra | Erradas/ref. | Corretas/ref. | Cobertura | Precisão | Revisão | Visual | Sug. sem ref./sug. | Sem ref./total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| individual | A | 0/16 (0,0%) | 4/16 (25,0%) | 5/19 (26,3%) | 4/4 (100,0%) | 10/19 (52,6%) | 4/19 (21,1%) | 1/5 (20,0%) | 3/19 (15,8%) |
| individual | B | 1/16 (6,3%) | 10/16 (62,5%) | 12/19 (63,2%) | 10/11 (90,9%) | 7/19 (36,8%) | 0/19 (0,0%) | 1/12 (8,3%) | 3/19 (15,8%) |
| individual | C | 5/16 (31,3%) | 9/16 (56,3%) | 15/19 (78,9%) | 9/14 (64,3%) | 4/19 (21,1%) | 0/19 (0,0%) | 1/15 (6,7%) | 3/19 (15,8%) |
| individual | D | 0/16 (0,0%) | 2/16 (12,5%) | 3/19 (15,8%) | 2/2 (100,0%) | 14/19 (73,7%) | 2/19 (10,5%) | 1/3 (33,3%) | 3/19 (15,8%) |
| lote | A | 1/17 (5,9%) | 7/17 (41,2%) | 8/19 (42,1%) | 7/8 (87,5%) | 10/19 (52,6%) | 1/19 (5,3%) | 0/8 (0,0%) | 2/19 (10,5%) |
| lote | B | 1/17 (5,9%) | 12/17 (70,6%) | 13/19 (68,4%) | 12/13 (92,3%) | 6/19 (31,6%) | 0/19 (0,0%) | 0/13 (0,0%) | 2/19 (10,5%) |
| lote | C | 2/17 (11,8%) | 13/17 (76,5%) | 15/19 (78,9%) | 13/15 (86,7%) | 4/19 (21,1%) | 0/19 (0,0%) | 0/15 (0,0%) | 2/19 (10,5%) |
| lote | D | 0/17 (0,0%) | 6/17 (35,3%) | 6/19 (31,6%) | 6/6 (100,0%) | 11/19 (57,9%) | 2/19 (10,5%) | 0/6 (0,0%) | 2/19 (10,5%) |
| total | A | 1/33 (3,0%) | 11/33 (33,3%) | 13/38 (34,2%) | 11/12 (91,7%) | 20/38 (52,6%) | 5/38 (13,2%) | 1/13 (7,7%) | 5/38 (13,2%) |
| total | B | 2/33 (6,1%) | 22/33 (66,7%) | 25/38 (65,8%) | 22/24 (91,7%) | 13/38 (34,2%) | 0/38 (0,0%) | 1/25 (4,0%) | 5/38 (13,2%) |
| total | C | 7/33 (21,2%) | 22/33 (66,7%) | 30/38 (78,9%) | 22/29 (75,9%) | 8/38 (21,1%) | 0/38 (0,0%) | 1/30 (3,3%) | 5/38 (13,2%) |
| total | D | 0/33 (0,0%) | 8/33 (24,2%) | 9/38 (23,7%) | 8/8 (100,0%) | 25/38 (65,8%) | 4/38 (10,5%) | 1/9 (11,1%) | 5/38 (13,2%) |

Ref. = destino verificado. Cobertura = sugestões/avaliáveis. Precisão = acertos/sugestões com referência. Revisão e visual usam todos os avaliáveis; sug. sem ref. é a parcela sugerida sem confirmação independente. Não se conta abstenção como acerto. Nenhuma ação executa entrega.

### Blocos e pessoa — teste final, apenas fictício

| Fluxo | Regra | 5 para 15 | 15 para 5 | Precisão da pessoa | Pessoa certa/ref. | Pessoa errada/ref. | Pessoa sem ref./sug. |
| --- | --- | --- | --- | --- | --- | --- | --- |
| individual | A | não medido | 0/3 (0,0%) | não medido | não medido | não medido | não medido |
| individual | B | não medido | 1/3 (33,3%) | 10/10 (100,0%) | 10/12 (83,3%) | 0/12 (0,0%) | 2/12 (16,7%) |
| individual | C | não medido | 2/3 (66,7%) | não medido | não medido | não medido | não medido |
| individual | D | não medido | 0/3 (0,0%) | 2/2 (100,0%) | 2/12 (16,7%) | 0/12 (0,0%) | 1/3 (33,3%) |
| lote | A | 0/2 (0,0%) | 0/1 (0,0%) | não medido | não medido | não medido | não medido |
| lote | B | 0/2 (0,0%) | 0/1 (0,0%) | 12/12 (100,0%) | 12/14 (85,7%) | 0/14 (0,0%) | 1/13 (7,7%) |
| lote | C | 1/2 (50,0%) | 0/1 (0,0%) | não medido | não medido | não medido | não medido |
| lote | D | 0/2 (0,0%) | 0/1 (0,0%) | 6/6 (100,0%) | 6/14 (42,9%) | 0/14 (0,0%) | 0/6 (0,0%) |
| total | A | 0/2 (0,0%) | 0/4 (0,0%) | não medido | não medido | não medido | não medido |
| total | B | 0/2 (0,0%) | 1/4 (25,0%) | 22/22 (100,0%) | 22/26 (84,6%) | 0/26 (0,0%) | 3/25 (12,0%) |
| total | C | 1/2 (50,0%) | 2/4 (50,0%) | não medido | não medido | não medido | não medido |
| total | D | 0/2 (0,0%) | 0/4 (0,0%) | 8/8 (100,0%) | 8/26 (30,8%) | 0/26 (0,0%) | 1/9 (11,1%) |

Direções por bloco confirmado, inclusive abstenções no denominador. Pessoa é um identificador fictício exato, não similaridade de texto. A e C não retornam uma pessoa individual verificável. Há 26/38 referências de pessoa. Uma pessoa correta não implica destino correto nem o inverso.

### Mudanças de A para D — teste final

| Fluxo | Mantidos/acertos A | Acerto vira erro | Revisão vira erro | Visual vira erro | Erro vira revisão | Revisões a mais | Visuais evitadas | Novas visuais | Saldo/A visual |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| individual | 2/4 (50,0%) | 0/4 (0,0%) | 0/10 (0,0%) | 0/4 (0,0%) | não medido | 4/19 (21,1%) | 2/4 (50,0%) | 0/19 (0,0%) | 2/4 (50,0%) |
| lote | 5/7 (71,4%) | 0/7 (0,0%) | 0/10 (0,0%) | 0/1 (0,0%) | 1/1 (100,0%) | 1/19 (5,3%) | 1/1 (100,0%) | 2/19 (10,5%) | -1/1 (-100,0%) |
| total | 7/11 (63,6%) | 0/11 (0,0%) | 0/20 (0,0%) | 0/5 (0,0%) | 1/1 (100,0%) | 5/38 (13,2%) | 3/5 (60,0%) | 2/38 (5,3%) | 1/5 (20,0%) |

Matriz completa (incluindo células zeradas) no CSV. Dos 11 acertos de A, 7 permaneceram corretos, 3 viraram revisão e 1 viraram pedidos visuais. Uma revisão virou acerto. O erro de A era um nome parcial com endereço coincidente com outro cadastro; D não preencheu o destino. Não apareceu novo erro de D entre os casos pontuáveis. Zero observado não é garantia.

Revisões diretas: 20 para 25, diferença de 5/38 (+13,2 pontos percentuais). Não se mediu o trabalho posterior à reserva nem o tempo do porteiro. Segunda leitura: 5 para 4, 3 evitadas e 2 novas, saldo 1 a menos (1/5 (20,0%)). No lote a demanda aumenta. Não são chamadas feitas ou economia observada. Os resultados reais permanecem não medidos.

## 3. Reprodução e recomendação

Na raiz da worktree da revisão indicada, com Node 26 e dependências já existentes, sem .env:

~~~sh
node --test ocr-bench/offline/compare.test.mjs
node ocr-bench/offline/report.mjs --check
node ocr-bench/offline/report.mjs --write
~~~

O primeiro executa 8 testes. O segundo recalcula os cenários e confere os arquivos; o terceiro regenera apenas os documentos locais. Inventário fixo no gerador, não consultado automaticamente. Para recontar metadados em ambiente autorizado, use separadamente os dois SELECTs em ocr-bench/offline/inventory.sql, vinculando o UUID conferido do piloto. Resultados de inventário podem mudar com retenção e correções. Nenhum caminho do ensaio lê arquivos de imagem. O bloqueio de rede, substituição dos módulos de integração antes do import e asserções registraram 0 tentativas de rede e 0 de provedor durante a simulação. As consultas anteriores de metadados não fazem parte dessa simulação.

Arquivos novos: ocr-bench/offline/{cases.mjs,compare.mjs,compare.test.mjs,score.mjs,inventory.sql,report.mjs} e docs/OCR_COMPARACAO_OFFLINE.{md,csv}. Nenhum arquivo do produto alterado.

**Recomendação: não ativar D.** Para uma comparação futura autorizada, separar um período inédito com chave pseudônima por volume, tentativa e fluxo, saída original anterior à edição e ao Gemini (regiões, confiança, geometria, qualidade e disponibilidade da imagem), cadastro versionado na leitura e gabarito independente por unidade e, se possível, pessoa. Registrar decisões e resultado da reserva separadamente, com acesso mínimo, prazo de retenção e descarte. Comparar em paralelo sem afetar a portaria. Não foi ativada coleta. Nenhuma publicação, alteração de produção ou chamada ao Gemini nesta avaliação.
