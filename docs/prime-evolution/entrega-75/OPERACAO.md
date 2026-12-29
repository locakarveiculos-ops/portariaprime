# Operação

## Ver na demonstração

`node scripts/dev-stable.mjs 3060` e abra `http://127.0.0.1:3060/c/demonstracao/painel?perfil=admin` (também `porteiro`, `morador` e `totem`). Os dados são fictícios e ficam na memória da aba.

## O que funciona sem ligar nada

| Correção | Onde |
|---|---|
| Atraso com a mesma regra | Visão geral, Análise, Relatórios, Encomendas e exportações |
| Simulador do WhatsApp | Só na demonstração |
| Situação do aviso após receber e entregar | Recebimento, lote e retirada |
| Conferência da versão | Configurações, Recursos e acessos. No Super Admin, ficha do condomínio |
| Detalhe dos cartões | Painel do síndico: toque em qualquer cartão, na Central ou no título de um registro |

## Detalhe dos cartões

O pop-up mostra a decisão sugerida, a causa de cada caso, há quanto tempo, onde se concentra, o movimento de 14 dias e os casos. Tocar em uma encomenda abre a história dela. A decisão sugerida segue regra fixa, sem IA: a pessoa decide. Só a administração vê. Abrir não grava nada. Ctrl ou Cmd com clique segue direto para a tela de sempre.

## Liga e desliga por condomínio

As 20 capacidades nascem desligadas. Contrato: Super Admin, ficha do condomínio, com justificativa. Pausa: síndico, em Recursos e acessos. Restrição por funcionário: mesmo lugar, em Pessoas.

| Chave | Melhoria | Precisa também de |
|---|---|---|
| `batch_receipt` | A1 | |
| `pickup_eta` | A2 | |
| `label_check` | A3, em observação | |
| `pre_alert` | A4 | |
| `shift_digest` | A5 | `portaria_plus`, `concierge` |
| `my_day` | A6 | |
| `capacity_forecast` | S1 | |
| `arrival_guide` | S2 | `visitors`, `sites` |
| `meeting_desk` | S3 | `business`, `visitors` |
| `event_planner` | S4 | `booking` |
| `calendar_review` | S5 | `lodging` |
| `dock_queue` | S6 | `booking` |
| `assisted_help` | S7 | `unattended`, `continuity` |
| `task_credential` | S8 | `maintenance`, `visitors` |
| `rule_simulator` | X1 | |
| `rules_assistant` | X2 | `documents` |
| `site_survey` | X3 | |
| `continuity_board` | X4 | `continuity` |
| `consumption_watch` | X5 | `maintenance` |
| `rollout_results` | X6 | |

Pausar **Setores e guaritas** devolve a portaria à regra antiga: qualquer guarita atende qualquer unidade. Pause só sabendo disso.

## Configuração do servidor (nomes, sem valores)

| Nome | Uso | Padrão |
|---|---|---|
| `CALENDAR_SYNC` | Liga a leitura periódica de calendário (S5) | Desligada |
| `app.config`, chave `calendar_sync` | Endereços permitidos da fonte | Vazia |
| `VERCEL_ENV` e revisão do Git | Mostram a versão publicada na conferência | "Desconhecida" fora da Vercel |

As demais variáveis são as que já existiam. Nada novo é obrigatório.

## Rotinas periódicas

`/api/jobs/tick` chama `ops_tick`, que passa a rodar também `tick_help`, `tick_board`, `tick_pickup_eta`, `tick_pre_alert`, `tick_chegadas` e `tick_meters`. Uma falha não interrompe as demais nem os avisos de encomenda. Sem o módulo ligado, não há trabalho.

## Integrações

| Contrato | Situação |
|---|---|
| Calendário (`.ics`) | Arquivo enviado pela pessoa. Fonte sincronizada: contrato pronto e desligado |
| Leituras de consumo | CSV. Telemetria não configurada |
| Leitor de etiqueta | O mesmo de antes. A3 só observa |
| Equipamentos | Agente do condomínio, sem mudança |

## Acompanhar e dono de cada área

| Área | Sinal | Dono proposto |
|---|---|---|
| Encomendas e avisos | Fila, falha final, total do cartão igual ao da lista | Plataforma |
| Plantão e ajuda | Pedido sem aceite, tempo até assumir | Síndico |
| Agenda e docas | Reserva recusada por conflito, espera por doca | Síndico |
| Continuidade | Incidentes sem responsável, sinal vencido | Plataforma |
| Consumo | Chamados abertos por desvio e alarmes falsos | Manutenção |
