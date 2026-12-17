# 18 · Deploy e rollback (V3) — NÃO executado; exige autorização expressa

## Ordem

1. **Ensaio em produção** (`begin … rollback`), migration por migration:
   - `20261217000100_portaria_v3.sql`;
   - `20261217000200_events_gateway_v2.sql`;
   - conferir funções novas sem `execute` para `anon`, as políticas de `visitor_visits` e a contagem de linhas das tabelas tocadas (antes e depois iguais).
2. **Aplicar** com registro em `supabase_migrations.schema_migrations`.
3. **Variáveis na Vercel:** `GATEWAY_COMMAND_SIGNING_KEY` (só se for usar o gateway).
4. **Push** na `main` do remote de deploy, acompanhar a Vercel até READY e smoke test:
   - `/c/<slug>/central` = 200;
   - `POST /api/totem/events-pull` sem credencial = 401;
   - `POST /api/totem/gateway-heartbeat` sem segredo = 401.
5. **Piloto:** ligar os módulos num condomínio (plataforma, com motivo).

## Riscos

- **`visitor_entry` e `visitor_pass_create` são recriadas** (DROP + CREATE com parâmetros novos opcionais).
  - Chamadas antigas por nome continuam válidas (parâmetros com padrão).
  - O bot do morador e `visitor_check_in` usam ordem posicional compatível.
- **Restrição comercial:** condomínio com acesso restrito passa a não registrar NOVAS entradas de visitante; a saída continua. Hoje nenhum condomínio usa Visitantes.
- **Gateway Linux:** pode ser criado; comando continua restrito ao simulado.
- **Porteiro e comando físico:** o porteiro perde o comando (simulado) até o síndico ligar `porters_can_command`. Hoje há 0 gateways.

## Rollback

| Nível | Ação | Efeito |
|---|---|---|
| Uso | Desligar os módulos (`platform_module_set`, motivo) | Telas e RPCs bloqueadas; dados preservados |
| Gateway | Revogar no painel; ou retirar `GATEWAY_COMMAND_SIGNING_KEY` | Sem a chave, comandos saem sem assinatura e o agente os recusa (falha fechada) |
| Eventos | `platform_event_consumer_set(key, false, motivo)` | O consumidor para de receber; a fila fica |
| Código | Reverter o commit e publicar | O front antigo ignora as colunas novas |
| Banco | Migrations aditivas: tabelas e funções novas podem ficar; para voltar às funções antigas, reaplicar as definições de `20261118000200` e `20261119000100` | Requer janela e ensaio; não apaga dados |

Nenhum passo de rollback apaga encomendas, moradores, faturas ou aceites.
