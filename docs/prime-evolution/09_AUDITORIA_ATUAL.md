# 09 · Auditoria atual (V3), 17/12/2026

Branch de trabalho: `feat/prime-evolution-v3`, a partir de produção `45c695c`. Nenhum deploy nem migration remota. O banco de produção só foi consultado com SELECT.

## Estado real (verificado em código, Git e banco)

| Item | Situação |
|---|---|
| P0 (`47fdea7`) e P1 (`4b59562`) | **Em produção**: código ancestral de `45c695c` e as 115 migrations aplicadas (repositório = produção, nenhuma pendente). O relatório 08 dizia "não publicado"; está desatualizado. |
| Uso em produção | 3 condomínios. Só Encomendas ligado. Visitantes, Portaria e Ocorrências disponíveis, mas desligados: 0 visitas, 0 convites, 0 ocorrências, 0 gateways. |
| Eventos (outbox) | 2.750 `domain_events` acumulados e **0 consumidores**: eram escritos e nunca lidos. |
| Turnos | `porter_shifts` controla só o login do porteiro com rosto (1 linha em produção). Não havia passagem de plantão. |

## Achados da auditoria (corrigidos nesta branch)

| Gravidade | Achado | Correção |
|---|---|---|
| Alta | Suspensão comercial não desligava módulos; entradas de visitante seguiam em condomínio restrito | `visitor_entry` exige `can_operate` para nova entrada; a saída continua livre (mesma regra de Encomendas) |
| Alta | Gateway: resultado de comando desconhecido gerava HTTP 403; o simulador tratava 403 como "revogado" e parava para sempre | Status `rejected_unknown` sem exceção, com auditoria; o agente Go distingue 401 (revogado) de 4xx (item) |
| Média | Morador lia por REST as entradas NEGADAS da própria unidade (nome de pessoa bloqueada) | Política sem linhas negadas para o morador |
| Média | Bloqueio de visitante sem tela (a RPC existia, nenhuma tela chamava) | Aba Bloqueios (permissão `approve`) |
| Média | A mesma pessoa podia ter duas entradas abertas; duas requisições simultâneas com a mesma chave davam erro cru | "Já está no condomínio" e repetição idempotente sob concorrência |
| Média | Contagem "dentro" com corte de 24 h; permanência longa sumia | Conta toda visita aberta e sinaliza permanência excedida |
| Média | Porteiro podia pedir comando físico | Exige administração ou `porters_can_command` (padrão: não) |
| Média | Módulo Portaria desligado não suspendia o gateway | Heartbeat suspenso, nenhum comando entregue, pendentes vencem |
| Média | Reserva de evento vencida repetia para sempre; a retenção apagava dead-letters | Dead-letter após 6 tentativas; dead-letter preservado por 180 dias |
| Média | Consumidor de eventos sem credencial (a API confiaria no nome) | Credencial por consumidor (hash); só a plataforma cria |
| Baixa | Saída repetida duplicava auditoria; dados de visitantes sem retenção | Saída idempotente; retenção LGPD configurável (anonimiza) |

## Linha de base de testes (antes de alterar)

| Verificação | Resultado |
|---|---|
| typecheck e build | OK |
| `test:db` | 207 de 208 (1 ignorado) |
| `test:api` | 326 de 328 (2 ignorados) |
| E2E `demo-offline` | **24 de 26**, já falhando antes: "encomenda nova aparece no morador" e "morador recusa encomenda" |

Causa da primeira falha do `demo-offline`:
- desde `fe0b596` (04/12, prazo de liberação ao morador, 60 min na demonstração), a encomenda nova só aparece para o morador depois do prazo;
- o teste ficou desatualizado, e não o produto;
- a segunda falha provavelmente tem a mesma origem (não confirmada).

## Limitações do ambiente

- Sem Docker.
- Go instalado nesta máquina com autorização (1.27.5, hash conferido).
- Sem hardware real (câmeras, controladoras, SIP).
- Sem Auth real local para PWA, totem e Android.
