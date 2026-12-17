# 17 · Testes e homologação (V3)

## Executados nesta branch (comandos reais)

| Comando | Resultado |
|---|---|
| `tsc --noEmit` (front) e `tsc -p tsconfig.api.json` | OK |
| `vite build` | OK |
| `npm run test:db` | **214 de 214** na Etapa C; **+2** de `events-gateway-v2` depois. O resultado final aparece no relatório 19 |
| `npm run test:api` | **326 de 326** (2 ignorados, como na linha de base) |
| `node --test tests/db/portaria-v3.test.mjs` | 7 de 7 (prova vermelha: 0 de 7 sem a migration) |
| `node --test tests/db/events-gateway-v2.test.mjs` | 2 de 2 |
| `node --test tests/db/prime-modular.test.mjs` | 5 de 5 (expectativas atualizadas para as regras V3: Linux permitido, câmera `candidate`, comando de porteiro com autorização) |
| `node --test tests/db/concierge-p1.test.mjs` | 6 de 6 (cenário corrigido: saída antes de nova entrada da mesma pessoa) |
| `go vet ./...` / `go test ./...` (`gateway/agent`) | OK / OK (incluindo interoperabilidade Node → Go) |
| E2E `portaria-v3-demo` (celular 390 px, tablet 820 px, desktop 1280 px) | OK |
| E2E `concierge-p1-demo`, `modules-demo` | OK |
| E2E `demo-offline` | 24 de 26: **mesmas 2 falhas da linha de base**, anteriores à V3 (ver 09) |

Os E2E rodam em navegador automatizado (Edge/Playwright) na `/demonstracao`, sem rede e com dados fictícios. **Não** foram feitos em aparelho real.

## Cenários essenciais × evidência

| Cenário | Evidência |
|---|---|
| A não acessa dados de B (e C) | `portaria-v3.test.mjs` (busca, veículos, turnos, resumo da unidade), `events-gateway-v2.test.mjs` |
| Módulo desligado não funciona por URL ou API | `portaria-v3` (garage desligado: RPC e busca), `events-gateway-v2` (inventário e heartbeat suspenso), P0/P1 |
| Porteiro não assume permissões de administrador | bloqueios (`approve`), turno de outro, comando físico, veículos |
| QR vencido, revogado ou usado não funciona; fora da janela não funciona | P0/P1 + `portaria-v3` (dias e horário, faixa noturna) |
| Entrada duplicada não gera dois acessos | `portaria-v3` (mesma chave = replay; mesma pessoa dentro = recusa) |
| Saída atualiza o histórico e é idempotente | `portaria-v3` |
| Eventos de encomendas não duplicados; falha permite reprocessar | P0 + `events-gateway-v2` |
| Gateway desconectado ou revogado não gera falso sucesso | Go (fila, revogação), banco (P0: tardio = `unknown`) |
| Dispositivo sem integração não aparece como funcional | `candidate` na tela "Pendente de testes"; comando recusado |
| Portão simulado não gera comando de hardware | driver real responde `failed`; só `simulated` aceita comando |
| Regressão de Encomendas | suíte completa (`test:db`/`test:api`) e E2E de demonstração |
| Migrations em banco isolado | PGlite com todas as migrations reais em cada teste |

## Homologação (só com autorização)

1. Ensaio `begin … rollback` das migrations `20261217000100` e `20261217000200` em produção, com contagens antes e depois.
2. Aplicar, publicar e conferir `/api/totem/events-pull` sem credencial (deve dar 401).
3. Condomínio piloto: ligar `visitors`, `concierge`, `incident` e `garage`.
4. **Porteiro:**
   - assumir turno;
   - entrada com placa;
   - saída;
   - busca `/`;
   - encerrar turno com passagem.
5. **Síndico:**
   - bloquear um cadastro;
   - convite recorrente;
   - retenção.
6. **Morador:**
   - veículo;
   - convite com dias.
7. Outro condomínio: nada mudou.
8. **Gateway:**
   - `GATEWAY_COMMAND_SIGNING_KEY` na Vercel;
   - agente num mini-PC com o driver simulador;
   - comando pelo síndico; confirmar no `journalctl`;
   - revogar e conferir que para (código 3).
