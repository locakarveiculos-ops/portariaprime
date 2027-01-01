# Confiabilidade: oito correções e doze melhorias

Base: `77be530`. Nenhum módulo, contrato, preço, limite ou permissão muda ao publicar. Os painéis novos ficam no Super Admin, em **Saúde do sistema** e em **Condomínios › Ver detalhes › Módulos contratados**. Lista com arquivos e provas: `itens.json`. Resultado por versão: `node scripts/conferir.mjs relatorio`.

## O que muda para quem usa

| Quem | O que vê |
|---|---|
| Porteiro | **Lotes para continuar** na portaria: o lote aberto volta com as mesmas fotos. Sair, recarregar ou trocar de versão não conclui nem perde. Descartar é uma decisão à parte |
| Porteiro | Sem conexão, a tela mantém o último estado com a hora e volta sozinha em até dez segundos depois que o serviço volta |
| Todos | A atualização do aplicativo guarda o que dá para guardar, espera foto a caminho e outra aba ocupada, e pergunta antes de descartar o que foi digitado |
| Super Admin | Módulos em lote com simulação, continuação, repetição só do que falhou, histórico e reversão. Saúde, avisos, leitura e arquivos |

## Regras que passaram a valer no servidor

- Módulo que depende de outro não liga sem a base, nem por chamada direta. A base não desliga enquanto houver dependente ligado. O que já estava ligado antes continua como estava.
- Validade e limites só mudam quando informados. Retirar exige pedido explícito (`p_clear`). Com `p_expected_version`, mudança mais nova de outra pessoa não é sobrescrita.
- Consulta inconclusiva não envia nem desliga o aviso: ele volta para a fila.
- A intenção de envio é gravada antes de chamar o provedor. Se a resposta se perder, o aviso fica em **confirmação pendente** e não é repetido sozinho. Quem administra confere no provedor e registra o que encontrou; registrar não envia nada.
- A foto do lote tem um destino fixo por item e um dono por vez: uma cópia e um vínculo, mesmo com dois processadores. Conteúdo diferente no destino para e vai para revisão.

## Banco

Quatro arquivos, aditivos, nesta ordem e antes do aplicativo: `20270101000100`, `000200`, `000300` e `000400`. Sem preenchimento retroativo. `tests/db/confiabilidade-atualizacao.test.mjs` prova que nenhuma linha existente muda, que nada é removido e que as chamadas da versão anterior valem.

Único índice em tabela existente: `notification_jobs_created_idx`, criado com `lock_timeout` de 5 segundos. Se a tabela estiver ocupada, o arquivo inteiro volta e pode ser repetido.

Três funções ganharam parâmetro opcional no fim: `platform_module_set`, `complete_notification_job` e `batch_item_result`.

## Guarda dos dados novos

| Registro | Prazo | Conteúdo |
|---|---|---|
| Rascunho do lote | Enquanto o lote existir | Contagens e correção que a própria pessoa digitou |
| Chamadas de leitura | 180 dias | Leitor, resultado, tempo e consumo. Sem foto, texto, nome ou rastreio |
| Execuções por hora | 30 dias | Contagem, erro e tempo |
| Intenções de envio encerradas | 90 dias | Identificador e situação |
| Análises de arquivos | 24 últimas | Totais e impressão do caminho, sem o caminho |

A análise de arquivos só lê. Não existe exclusão nesta entrega.

## Reversão

Voltar o aplicativo para a versão anterior. O banco ampliado atende as duas. Não restaurar cópia sobre dados novos, não apagar tabela, não reenviar aviso e não desligar módulo de cliente para compensar.

Com a versão anterior sobre o banco novo: o lote aberto volta a não aparecer na tela (as fotos ficam guardadas), a operação de módulos pela metade fica parada até a versão nova voltar, e o servidor continua recusando dependente sem base.

Pare e volte se houver aviso repetido, encomenda ou foto duplicada, dado de outro condomínio visível, fila sem andar por 15 minutos ou erro 5xx acima do normal por 10 minutos.

## Conferir uma versão

```
node scripts/conferir.mjs tipos
node scripts/conferir.mjs compilar
PAR=2 node scripts/conferir.mjs db
PAR=2 node scripts/conferir.mjs api
node scripts/conferir.mjs tela
OLD_DIST=<build publicado> node scripts/conferir.mjs pwa
node scripts/conferir.mjs relatorio
```

A bancada com Supabase local segue `docs/STACK_LOCAL.md`, com banco recém-criado, os dois ajustes de planos de `docs/prime-evolution/entrega-51/OPERACAO.md` e, para o ensaio de gravação, `PRIME_MEDIA_ORIGIN=https://midia.local.invalid` com uma chave RSA descartável em `PRIME_MEDIA_PRIVATE_KEY`; a carga, o cabeçalho de `tests/lab/carga.mjs`. O que não rodou aparece como não executado, nunca como aprovado. A automação do GitHub (`.github/workflows/ci.yml`) roda o que não depende dessas duas bancadas, sem segredo e sem falar com produção.

## Limites conhecidos

- Aceito pelo provedor não prova entrega no aparelho.
- O valor da leitura externa depende de preço cadastrado com fonte. O leitor próprio não tem custo por leitura medido.
- Saúde de WhatsApp, e-mail e notificação vem do resultado dos próprios envios; sem envio em 24 horas aparece como sem dados.
- Nenhum equipamento de campo foi testado nesta entrega.
