# 19 · Relatório final de continuidade (V3), 17/12/2026

**Branch:** `feat/prime-evolution-v3`, local, a partir de produção `45c695c`.

**Nada publicado:**
- sem push e sem deploy;
- sem migration remota;
- sem mensagem real;
- sem hardware tocado;
- o banco de produção só foi consultado com SELECT.

**Pausa para o OCR:** a V3 ficou pausada para priorizar o OCR (branch separada `feat/ocr-paddle-hibrido`) e foi retomada do mesmo ponto.

## 1. O que já existia

P0 e P1 **em produção** (e não só locais, como dizia o 08):
- catálogo de módulos;
- visitantes com QR de uso único;
- ocorrências e histórico;
- outbox de eventos (sem consumidor);
- gateway simulado.

## 2. O que foi reaproveitado

- **Visitantes:** tabelas e RPCs de visitantes, perfis, ocorrências, timeline, pontos de acesso, configurações.
- **Infraestrutura:** outbox, gateway e simulador, regras de unidade e morador de Encomendas, padrões de auditoria e módulos.
- **Demonstração** e o harness PGlite.

## 3. O que foi implementado

**Banco:**
- `20261217000100_portaria_v3.sql`:
  - convite recorrente (dias e horário), placa, canal de autorização;
  - veículos (Garagem);
  - turnos com passagem de plantão;
  - painel ao vivo, resumo da unidade, busca única;
  - histórico filtrável com autor;
  - lista de bloqueados;
  - retenção LGPD.
- `20261217000200_events_gateway_v2.sql`:
  - consumidores de eventos com credencial, backfill e painel;
  - gateway Linux;
  - inventário de câmeras;
  - suspensão por módulo.

**API:**
- `api/totem/_events.ts` (pull/ack com credencial);
- `api/_lib/command-sign.ts` (Ed25519);
- `_gateway.ts` assina comandos e entrega a chave pública no pareamento;
- worker com retenção diária.

**Telas:**
- Central ao vivo (`LiveBoard.tsx`): turno, passagem, dentro e esperados, ocorrências, busca `/`, resumo da unidade, estado de conexão;
- Visitantes: placa e canal, convite recorrente, Bloqueios, histórico com CSV;
- configurações de permanência e retenção;
- inventário de câmeras com homologação real;
- "Meus veículos" do morador.

**Agente Go** (`gateway/agent`):
- pareamento;
- heartbeat com variação aleatória e espera exponencial;
- comando assinado e anti-replay persistente;
- fila de resultados offline;
- sonda RTSP e descoberta ONVIF restrita;
- systemd;
- binários Linux amd64 e arm64.

**Demonstração:** todas as RPCs novas.

**Documentação:** 09 a 19.

## 4. O que foi corrigido

Ver a tabela de achados em `09_AUDITORIA_ATUAL.md`:
- negadas visíveis ao morador;
- entrada em condomínio restrito;
- entrada duplicada e concorrência;
- contagem de 24 h;
- saída duplicando auditoria;
- bloqueio sem tela;
- gateway parando com 403;
- comando físico por porteiro;
- módulo desligado sem suspender o gateway;
- eventos sem dead-letter, retenção apagando falhas, consumidor sem credencial.

## 5. O que está só simulado

- Comandos de acesso: só o driver simulador executa.
- Gateway testado contra nuvem falsa e banco local.
- Telas testadas na demonstração.

## 6. O que depende de equipamento real

- Vídeo ao vivo (MediaMTX/WebRTC), NVR/DVR, homologação de câmeras por marca.
- Controladoras, catracas, Linear HCS, leitores RFID/NFC, LPR, facial.
- SIP/interfonia.
- mTLS/broker persistente.
- Atualização assinada do agente.

## 7. Testes executados e resultados (comandos reais)

| Verificação | Resultado |
|---|---|
| typecheck e build | OK |
| `npm run test:db` | 216 passando, 0 falhas (1 ignorado, como na linha de base) |
| `npm run test:api` | 326 passando, 0 falhas (2 ignorados, como na linha de base) |
| `go vet` / `go test` | OK, com interoperabilidade Node → Go |
| E2E `portaria-v3-demo` (3 larguras) | OK |
| E2E `concierge-p1-demo` e `modules-demo` | OK |
| E2E `demo-offline` | 24 de 26: as 2 falhas já existiam antes (prazo de liberação ao morador, `fe0b596`) |
| Prova vermelha da migration V3 | 0 de 7 sem a migration, 7 de 7 com |

## 8. Migrations pendentes (para produção, com autorização)

- `20261217000100_portaria_v3.sql`
- `20261217000200_events_gateway_v2.sql`

## 9. Arquivos alterados (principais)

**Migrations:**
- `supabase/migrations/20261217000100_portaria_v3.sql`
- `supabase/migrations/20261217000200_events_gateway_v2.sql`

**API:**
- `api/totem/_events.ts`, `api/totem/[action].ts`, `api/totem/_gateway.ts`
- `api/_lib/command-sign.ts`
- `api/jobs/tick.ts`

**Telas:**
- `src/pages/tenant/portaria/LiveBoard.tsx`, `src/pages/tenant/portaria/ConciergeParts.tsx`
- `src/pages/tenant/CentralPage.tsx`, `src/pages/tenant/VisitantesPage.tsx`
- `src/pages/resident/ContaPage.tsx`
- `src/demo/rpc-modules.ts`

**Gateway:** `gateway/agent/*`

**Testes:**
- `tests/db/portaria-v3.test.mjs`, `tests/db/events-gateway-v2.test.mjs`
- `tests/e2e/portaria-v3-demo.mjs`
- ajustados: `tests/db/concierge-p1.test.mjs`, `tests/db/prime-modular.test.mjs`

**Outros:** `package.json`, `docs/prime-evolution/09…19`.

## 10. Riscos

- `visitor_entry` e `visitor_pass_create` são recriadas (com parâmetros novos opcionais).
- Restrição comercial passa a bloquear novas entradas de visitante.
- Porteiro perde comando simulado sem autorização do síndico.
- A Central ao vivo usa consulta periódica (15 s), não push.
- Sem revisão de segurança independente das telas novas.

## 11. Instruções de homologação

Ver `17_TESTES_HOMOLOGACAO.md` §Homologação e `14_GATEWAY_LOCAL.md` §Instalação.

## 12. Plano de rollback

Ver `18_DEPLOY_ROLLBACK.md`: desligar módulos, revogar o gateway, desligar o consumidor de eventos ou reverter o commit. Migrations aditivas, sem apagar dados.

## 13. Próximas prioridades

1. Homologação autorizada das 2 migrations e de um condomínio piloto.
2. Tours e ajuda das telas novas.
3. Aviso push de visitante.
4. Corrigir o E2E `demo-offline`.
5. Gateway em campo com o simulador; depois homologação de 1 modelo de câmera em bancada (`tested_lab`).
6. Revisão de segurança independente antes de publicar.
7. Cobrança configurável por módulo: decisão comercial.
