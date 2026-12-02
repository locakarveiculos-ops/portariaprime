# Lote em segundo plano + avisos espaçados no WhatsApp — Plano

> Execução inline, tarefa a tarefa, TDD. Produção: nada de WhatsApp é reiniciado; migrations aditivas.

**Objetivo:** o porteiro fotografa as etiquetas, confirma e dispensa o entregador; leitura (OCR) e registro rodam no servidor, fora da tela; depois só os problemas aparecem. Avisos de chegada pelo WhatsApp saem no mínimo 5 min após o registro e no máximo 1 por minuto por número do condomínio.

**Arquitetura:**
- Banco: `package_batches` + `package_batch_items` (fila durável). Fotos sobem para `tenant-private/<tenant>/batches/<lote>/<item>.jpg`.
- Worker `/api/jobs/tick` (pg_cron a cada minuto, já em produção) processa itens do lote como o porteiro (`app.batch_as` fixa `request.jwt.claim.sub`), chamando as MESMAS regras: `consume_ocr`, `match_recipient`, `receive_and_store`, `attach_label_photo`. Endpoint autenticado `POST /api/ocr/analyze-label {kind:'batch-run', batchId}` dispara o processamento logo após o envio (sem esperar o minuto).
- Avisos: `notification_jobs` de `package_received` por WhatsApp nascem com `next_attempt_at = now()+5min`; antes de enviar, `whatsapp_pace_claim(instance)` garante 1 envio de aviso de encomenda por minuto por instância; ocupado = reagenda sem gastar tentativa nem franquia.

## Global Constraints
- Nada de reiniciar/reconfigurar instâncias Evolution/Whaileys.
- Registro automático só com `match.status = 'matched'` (mesma regra de hoje); qualquer dúvida vira pendência com a foto.
- Idempotência por item (`idempotency_key` próprio); retry não duplica encomenda.
- Textos em português do Brasil com acentos.
- Vercel Hobby: sem função nova (reusa `api/ocr/analyze-label.ts` e `api/jobs/tick.ts`).

## Tasks
1. Migration `20261201000100_package_batches.sql` + `tests/db/package-batches.test.mjs`: tabelas, RLS, storage path `batches/`, RPCs `batch_create`, `batch_add_item`, `batch_submit`, `batch_status`, `batch_resolve_item`, `batch_discard_item`, `batch_claim_items` (service), `batch_item_result` (service), `app.batch_as`.
2. Migration `20261201000200_package_whatsapp_pacing.sql` + teste db: atraso de 5 min no enfileiramento de `package_received`/whatsapp; tabela `whatsapp_pacing` + `whatsapp_pace_claim(p_instance)`.
3. `api/_lib/batch-worker.ts` + teste API: processa itens (OCR → match → registro → foto), usado pelo tick e pelo endpoint.
4. `api/jobs/tick.ts`: chama o worker de lote; aplica o gate de ritmo antes de `consume_whatsapp` em eventos de encomenda; teste de não-rajada.
5. `src/pages/tenant/portaria/BatchReceive.tsx`: captura → envio das fotos → relatório por entregador → acompanhamento → pendências (Resolver/Tirar do lote) reaproveitando `FixItem`.
6. Validação (lint, build, testes), ensaio da migration com rollback, aplicação, push, deploy, conferência das instâncias.
