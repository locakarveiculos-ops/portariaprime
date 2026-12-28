# Entrega 51 · Relatório

Data: 28/12/2026. Versão local, na branch `feat/prime-51-integrada`. Sem push, deploy, migration remota, mensagem, cobrança ou contato com equipamento.

## 1. Resultado

| Situação local | Itens |
|---|---|
| Implementados e testados | 49 |
| Reaproveitados e testados | 2 (PP-09 leitura de etiquetas, PP-19 vídeo ao vivo) |
| Parciais, bloqueados ou com falha | 0 |

Outra dimensão, que não se soma à anterior: 25 itens têm prova externa pendente (equipamento, provedor, aparelho ou decisão de terceiros). São eles: PP-09, PP-10, PP-11, PP-17, PP-18, PP-19, PP-20, PP-21, PP-22, PP-24, PP-25, PP-26, PP-27, PP-29, PP-39, PP-40, PP-41, PP-43, PP-44, PP-45, PP-46, PP-48, PP-49, PP-50, PP-51. A coluna `pendencia` de `MATRIZ_51.md` diz o que falta em cada um.

"Testado" aqui significa software exercitado nesta máquina com dados fictícios. Equipamento, provedor e central telefônica foram simulados. **Nada está homologado em campo e a versão não está pronta para produção sem as etapas da seção 8.**

## 2. Origem e código testado

| Referência | Valor |
|---|---|
| Base (V5 já integrada, contém a produção `e10d3ec`) | `afb84a3` |
| Implementação testada | commit `e86b27a8742e93d2078518297961dd6419fde06f`, árvore `c28b3e56aae8d2738da966191f2830cacd52652e` |
| Depois dela | só documentos, matriz e evidências em `docs/prime-evolution/entrega-51/` |

Este arquivo não cita o próprio commit. Para conferir que nada mudou depois do código testado:

```bash
git diff --stat e86b27a8742e93d2078518297961dd6419fde06f HEAD -- . ':!docs'      # deve sair vazio
```

**Reconciliação da V5.** A branch parte do commit local em que a V5 (câmeras) já estava unida à V4 e à versão publicada. Não houve novo merge nem reescrita de histórico. O leitor de vídeo, o ticket de 60 segundos, as chaves públicas e as portas 18889 e 18888 foram mantidos. A V5 continua sem publicação.

## 3. O que mudou

134 arquivos em relação à base, em commits por assunto (`git log afb84a3..HEAD`).

| Camada | Novo | Alterado |
|---|---|---|
| Banco | 15 migrations `20261228…`, 137 tabelas próprias, tudo por duas funções (`ops_view`, `ops_do`) | 9 funções existentes, editadas com conferência do texto original (lista em `OPERACAO.md`) |
| API | `_integration.ts`, `ops-purge.ts` | sinal e pareamento do gateway, tickets de vídeo, rotina periódica, modelos de aviso |
| Gateway (Go) | gravação por trecho, movimento, discador, telemetria, assistente local | configuração de vídeo, leitor protegido, troca de credencial |
| Telas | `src/ops` (Áreas da equipe, Serviços do morador, carteira, Super Admin, contingência) | um ponto de entrada em cada tela existente |
| Demonstração | respostas das áreas novas, com amostras geradas pelo banco em memória | nenhuma tela anterior trocada |
| Testes | 15 arquivos de banco, 5 ensaios contra o Supabase local, telas, formulários e carga | ensaios antigos ajustados às regras já publicadas, sem enfraquecer conferências |

**Alterações compartilhadas, que merecem revisão antes de publicar:**

1. `app.module_enabled` passou a considerar pausa do síndico e restrição por pessoa. Sem linhas novas, responde como antes.
2. `visitor_list` e `visitor_entry` recusam destino fora da área do posto quando existem setores. Sem setores, nada muda.
3. `resident_history`, `resident_home` e `resident_package` respeitam o período de cada ocupante. Sem período cadastrado, nada muda.
4. `sw.js` responde a navegação sem rede com a tela de contingência. Com rede, o caminho é o mesmo.
5. `/api/jobs/tick` chama `ops_tick` dentro de proteção: se falhar, encomendas e avisos seguem.
6. `restore-drill.mjs` passou a levar permissões no backup. Antes, uma restauração devolvia funções internas executáveis por qualquer papel.

Não mudaram: preços, faixas, trial, comissões, franquias, contratos, cobrança, recebimento, retirada, correção, espera após troca de unidade, OCR, totem de retirada, Android, página inicial, vídeos e temas.

## 4. Capacidade por perfil

As 24 combinações de perfil e operação passaram: o assistente sugere, o contrato libera, e menu e servidor obedecem ao que foi contratado. Uma jornada completa por perfil:

| Perfil | Jornada provada no Supabase local |
|---|---|
| Residencial vertical | Visita aprovada pelo morador, ocorrência com responsável, troca de plantão, reserva disputada |
| Casas e loteamentos | Duas guaritas, saída pela segunda, obra restrita à própria quadra |
| Comercial | Recepção vê só a própria empresa, crachá vence e é devolvido |
| Uso misto | Visita à loja não dá acesso à torre, vaga e mudança sem conflito |
| Temporada | Estadia muda de data, convite antigo cai, visitante chega a uma pessoa |
| Industrial e logístico | Doca sem sobreposição, ronda e uma ordem de serviço só |

| Operação | O que muda |
|---|---|
| Presencial | Posto, plantão, balcão e contingência na guarita |
| Híbrida | Fila presencial e remota com transferência só com aceite |
| Remota | Prioridade, presença do operador e supervisor quando ninguém atende |
| Sem porteiro fixo | Sequência de contato até uma pessoa, telefone visível e nenhuma liberação por falha |

## 5. Segurança conferida

- Tabelas novas sem acesso direto. Toda leitura passa por contrato, configuração, papel e aptidão.
- Duas revisões do código, feitas por agentes separados, encontraram acessos indevidos e lacunas. Os de segurança foram corrigidos com teste; o que ficou como limite está em `OPERACAO.md`, seção 8 (`tests/db/ops-limites.test.mjs`). Exemplos: autor do relato protegido fora da auditoria, delegação que valia mais que o direito de quem delegou, credencial que sobrevivia ao fim do vínculo.
- A regressão final achou dois defeitos desta entrega que os testes de unidade não pegavam, corrigidos com teste: o leitor de vídeo não abria quando um canal tinha fluxo de detalhe, e o totem fazia uma requisição a mais mesmo com o atendimento desligado.
- Comando físico nunca entra em fila sem internet, nunca é repetido na reconexão e nunca vem de falta de pagamento.
- Encerrar vínculo, encerrar empresa e publicar demonstrativo pedem senha recente.
- Decisão a revisar: ligar ou pausar módulo por pessoa **não** pede senha extra. É reversível e fica na auditoria.

## 6. Medidas

| Medida | Resultado | Condição |
|---|---|---|
| Abertura de 4, 9 e 16 canais | 2,7 a 3,3 s, 3,3 a 3,4 s e 3,7 s | Vídeo sintético, Windows nativo, 3, 2 e 3 repetições |
| Vídeo contínuo | 8,6 min, 13 renovações por canal, um canal perdido sem derrubar os outros | Linux emulado |
| Painel ao vivo, p95 antes e depois | 94,6 e 93 ms | 12 pessoas, 4 portarias, 300 amostras |
| Busca, p95 antes e depois | 73,1 e 74,8 ms | 12 pessoas, 4 portarias, 300 amostras |
| Visitas, p95 antes e depois | 150,7 e 181,1 ms | 12 pessoas, 4 portarias, 300 amostras |
| Áreas novas, p95 | 48,1 a 103,6 ms | mesma carga |
| Recuperação | RTO 78 s, RPO 57 s | 28.697 linhas, 65 arquivos |
| Etiquetas difíceis | 36 certas, 24 para conferência, 0 erradas | 60 etiquetas sintéticas |

Tempo de abertura não é atraso em relação à cena. O atraso real só pode ser medido com câmera e relógio.

## 7. Comparação com a base

| Suíte | Base (`afb84a3`) | Esta entrega |
|---|---|---|
| Banco | 263 aprovados, 0 falhas, 1 ignorado | 323 aprovados, 0 falhas, 1 ignorado |
| API | 407 aprovados, 0 falhas, 2 ignorados | 427 aprovados, 0 falhas, 2 ignorados |
| Operações | 21 telas | 21 telas |
| Go no Linux | 12 testes | 23 testes |
| Demonstração (`demo-offline`) | 24 de 26 | 26/26 ok |
| Ensaios de tela que falhavam | 9 | 2 |

## 8. O que falta para usar de verdade

1. Conferir o histórico de migrations do ambiente hospedado e ensaiar as 15 novas numa cópia dele.
2. Definir as chaves do servidor listadas em `OPERACAO.md`, seção 9.
3. Escolher um condomínio piloto e um DVR com marca, modelo e firmware conhecidos. Roteiro de 24 a 72 horas em `OPERACAO.md`, seção 6.
4. Testar toque de interfone em Android e iPhone reais, com tela bloqueada e em rede móvel.
5. Obter validação jurídica das regras de assembleia, retenção e biometria.
6. Repetir a restauração com uma cópia do projeto hospedado e ligar o backup agendado.

**Fora desta entrega, para decidir:** na versão publicada, "Testar o assistente na demonstração" (página inicial) e "Testar IA no WhatsApp" (barra da demonstração) levam a uma tela que diz "Este módulo não existe". Nada foi alterado: a escolha é devolver a tela ou retirar os dois atalhos.

## 9. Voltar atrás

Pausar o recurso ou desligar o módulo basta para sumir com menu e chamadas; o histórico fica. As migrations só acrescentam, então a versão anterior do aplicativo funciona com o banco novo (ensaiado em `ops-upgrade.test.mjs`). Nesta máquina, a pasta `portariaprime-51` pode ser ignorada: nada foi unido à `main`.
