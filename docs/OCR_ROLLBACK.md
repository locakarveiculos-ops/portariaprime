# OCR · chaves, ativação gradual e reversão

## Chaves (da mais forte para a mais fina)

| Chave | Onde | Efeito | Reversão |
|---|---|---|---|
| `OCR_NEW_PATHS` (≠ `on`) | Vercel (servidor) | Desliga **todos** os caminhos novos. O código atual roda idêntico, sem nenhuma consulta de política. | Remover a variável e publicar de novo. Vale a partir do próximo deploy. |
| `app.config.ocr_new_paths = 'off'` | banco: `platform_ocr_global_set(false, motivo)` | Força `current` em todos os condomínios na hora. Prevalece sobre o modo gravado em itens do lote e zera a amostragem. | `platform_ocr_global_set(true, motivo)` |
| `ocr_policies.mode` | banco: `platform_ocr_policy_set(tenant, {"mode":"current"}, motivo)` | Volta um condomínio ao fluxo atual. | Mesma RPC. |
| `shadow_sample_pct = 0` | política | Desliga a comparação **na origem**: nada entra na fila. | Mesma RPC. |
| `gemini_daily_limit` / `gemini_monthly_limit = 0` | política | Nenhuma consulta de reserva. O híbrido vira "local + revisão". | Mesma RPC. |

Todas as RPCs exigem a plataforma (`modules_manage`), motivo de pelo menos 5 caracteres, histórico imutável e auditoria.

## Ordem de desligamento sob pressão

1. Comparação: `shadow_sample_pct = 0`. O worker também a pula sozinho quando o lote oficial usou o tempo.
2. Reserva: limites de Gemini em 0.
3. Condomínio a condomínio: `mode = current`.
4. Geral: `platform_ocr_global_set(false)`.
5. Código: `OCR_NEW_PATHS` fora.

Em modo explicitamente sem nuvem (`local`), uma falha do leitor **não** ativa o Gemini. O resultado é revisão ou digitação.

## Itens em voo

**O que acontece com cada coisa ao desligar:**
- **Item de lote já gravado como `hybrid`:**
  - com a chave geral desligada, `batch_item_mode` devolve `current` e o próximo processamento segue o fluxo atual;
  - itens já classificados (`ready_to_confirm` / `needs_review`) permanecem pendências, com foto e sugestão;
  - o operador resolve pelo caminho transacional de sempre (`batch_resolve_item` / `batch_confirm_items`).
- **Duplicidade:** `batch_register_checked` (trava por unidade) e idempotência por item impedem registro em dobro.
- **Franquia:** `ocr_operations` guarda o débito por leitura lógica. Repetir um item não debita de novo.
- **Reserva paga:** `ocr_external_usage` guarda uma linha por leitura. `already_used` impede uma segunda chamada. `timeout_uncertain` não é repetido.

**Cancelar experimentos:**
- `update ocr_shadow_jobs set status='failed', drop_reason='cancelled' where status in ('queued','running')`, como plataforma, com auditoria manual;
- ou simplesmente desligar a amostragem, porque a fila expira em 2 dias.

## Critérios de interrupção (bloqueiam expansão)

Interromper se ocorrer qualquer um:
- novo destino incorreto em caso antes correto;
- registro indevido;
- vazamento;
- duplicidade;
- custo extra não previsto;
- degradação operacional acima do limite definido na homologação.

## Ensaio de retorno (evidência local)

Executado em banco local isolado, `tests/db/ocr-modes.test.mjs`:

| Teste | O que prova |
|---|---|
| "padrão = atual; … chave geral prevalece" | `hybrid` → chave geral `off` → `ocr_policy_for` devolve `current` → chave `on` → `hybrid` de novo. |
| "lote: modo congelado por item (chave geral prevalece)" | Item gravado `hybrid`: a mudança de política não o altera; a chave geral `off` devolve `current`. |
| "padrão = atual …" (histórico) | A tentativa de alterar o histórico de política falha (imutável). |

Em `tests/api/ocr-modes-endpoint.test.mjs`, sem `OCR_NEW_PATHS`, a chamada percorre só o caminho atual: `consume_ocr`, Gemini e `match_recipient`. Ficam de fora a política, o serviço local e qualquer RPC nova.

## Reverter a migration (só se necessário, com aprovação)

A migration é aditiva: tabelas e funções novas, e uma coluna anulável em `package_batch_items`. Desligar pelas chaves basta. Se for preciso removê-la:

1. Garanta que nenhum item tem `reason in ('ready_to_confirm','needs_review')` em aberto, ou resolva-os antes.
2. Remova as funções novas e as tabelas `ocr_*`.
3. Remova `package_batch_items.ocr_mode`.

Isso não toca dados de encomendas.
