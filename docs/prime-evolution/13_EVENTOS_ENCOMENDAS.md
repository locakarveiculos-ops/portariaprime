# 13 · Eventos de Encomendas e Portaria

**Origem:** outbox `public.domain_events`, gravado na MESMA transação das RPCs de Encomendas, por gatilho, sem rede. É independente da fila de avisos (`notification_jobs`), que continua sendo quem envia WhatsApp, e-mail e push.

## Contrato (versionado no nome)

**Formato do nome:** `dominio.acao.vN`. Mudança incompatível = nova versão; a anterior continua até os consumidores migrarem.

**Envelope entregue:**
- `event_id`, `seq`, `tenant_id`, `event_type`, `schema_version`, `aggregate_id`, `correlation_id`, `occurred_at`, `payload`, `attempts`;
- o payload é mínimo: só ids e status, **nunca** nome, telefone, foto ou caminho de arquivo.

| Evento | Quando | Payload |
|---|---|---|
| `parcel.received.v1` | encomenda registrada (ou pré-registro recebido) | parcel_id, unit_id, status, registered_via |
| `parcel.picked_up.v1` | retirada | parcel_id, unit_id, status, pickup_method |
| `parcel.exception.v1` | cancelada/devolvida/extraviada | parcel_id, unit_id, status |
| `visitor.invited.v1` | convite criado | pass_id, unit_id, kind, valid_until |
| `visitor.arrived.v1` / `visitor.authorized.v1` | entrada | visit_id, pass_id, unit_id, method, kind / channel |
| `visitor.departed.v1` (V3) | saída | visit_id, unit_id |
| `access.denied.v1` | entrada negada (bloqueado) | visit_id, unit_id, why |
| `gateway.status_changed.v1`, `access.*.v1` | gateway e comandos | ids e status |

## Entrega

**Garantias:**
- **Idempotência na origem:** `dedupe_key` única por condomínio; a mesma retirada não gera dois eventos.
- **Entrega pelo menos uma vez:** o consumidor precisa ser idempotente pelo `event_id`.

**Consumidor:**
- criado só pela plataforma (`platform_event_consumer_create`), com tipos, condomínio opcional, motivo e backfill de até 168 h;
- o segredo aparece uma vez; o banco guarda o hash.

**API de borda** (headers `X-Consumer-Key` e `X-Consumer-Secret`):
- `POST /api/totem/events-pull` `{ limit }` → `{ events[] }`, com reserva de 2 min;
- `POST /api/totem/events-ack` `{ eventId, ok, error? }` → `done | retry | dead`.

**Tentativas e falhas:**
- espera de 1, 4, 16 e 64 min;
- após 6 tentativas vai para **dead-letter**, inclusive quando a reserva vence sem ack;
- reprocessar só pela plataforma (`event_redeliver`), com auditoria.

**Retenção:**
- evento entregue a todos sai após 90 dias;
- evento com dead-letter fica 180 dias.

**Isolamento:**
- o consumidor de um condomínio só recebe eventos dele (filtro na criação da entrega);
- o consumidor da plataforma (`tenant_id` nulo) recebe todos e deve ser só interno.

**Observabilidade** (`platform_event_overview`): pendentes, reservados, dead, mais antigo e último pull por consumidor; total por tipo.

## Integração com a portaria

- A Central consulta as tabelas diretamente, no mesmo banco, por RPC: não precisa de consumidor.
- Integrações externas (ERP, CRM, central remota) usam consumidores.
- Nenhuma chamada externa acontece dentro das transações de recebimento ou retirada (verificado).

## Testes

- `tests/db/events-gateway-v2.test.mjs`: credencial, backfill, pull e ack, dead-letter por reserva vencida, retenção que preserva dead-letter, reprocessamento só pela plataforma, desligamento, isolamento A/B.
- `tests/db/prime-modular.test.mjs` (P0): idempotência na origem, payload mínimo.
