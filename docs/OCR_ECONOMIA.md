# OCR de etiquetas: PaddleOCR local, Gemini de reserva e comparação silenciosa

Complementa `OCR.md` (fluxo atual, Gemini) e `OCR_VALIDACAO.md` (campos e conferência). Medições em `OCR_BENCHMARK.md`.
Reversão em `OCR_ROLLBACK.md`.

**Estado desta entrega:**
- Branch local `feat/ocr-paddle-hibrido`. Nada publicado.
- Nenhuma migration remota, nenhuma chamada paga ao Gemini.
- **Todos os condomínios continuam no modo `current`**, o fluxo atual idêntico.

## 1. Modos por condomínio

| Modo | O que lê | Gemini | Efeito na operação |
|---|---|---|---|
| `current` (padrão) | Gemini, como hoje | caminho atual | igual a hoje; zero chamadas ao serviço novo |
| `shadow` | oficial = atual; amostra lida pelo PaddleOCR depois, em fila própria | não chama de novo | nenhum; resultados em área de diagnóstico, só agregados |
| `hybrid` | PaddleOCR primeiro | 1 consulta no máximo por leitura (dúvida visual ou falha local), com orçamento | operador confirma o destino antes do registro, também no lote |
| `local` | só PaddleOCR | zero, inclusive em falha | falha → digitação ou pendência |
| `economy` | só Gemini econômico | 1 consulta | só para bancada |

### Onde o modo é decidido

O servidor decide, em três camadas:
1. A variável `OCR_NEW_PATHS=on` precisa estar ligada no servidor.
2. A política do condomínio (`ocr_policies`) define o modo.
3. A chave geral (`app.config.ocr_new_paths`) prevalece.

Sem a variável, **nenhuma** consulta de política acontece e o código atual roda igual.

Alteração de política:
- só pela plataforma (`platform_ocr_policy_set`, capacidade `modules_manage`);
- exige motivo;
- grava histórico imutável (`ocr_policy_history`) e auditoria.

### Congelamento e segurança

- **Leitura individual:** o modo vale para aquela leitura lógica (`opId`).
- **Lote:** o modo é gravado no item na primeira leitura (`batch_item_mode`) e mantido nas retomadas.
- A chave geral desligada força `current` mesmo em itens já gravados.
- Erro ao ler a política equivale a `current`. Na dúvida, não se concede acesso ao caminho novo.

## 2. Arquitetura implementada

```
PWA (câmera/arquivo/USB, igual)
  → POST /api/ocr/analyze-label  (Vercel)
      current/shadow → fluxo atual (readLabel + match_recipient)  [+ contagem de amostra no shadow]
      hybrid/local/economy → runLabelPipeline (api/_lib/ocr/pipeline.ts)
          1. leitor local  → ocr-service (PaddleOCR CPU, privado, token entre serviços)
          2. label-parse   → destinatário × remetente, complemento, rastreio validado, instrução impressa ignorada
          3. unit-hypotheses → hipóteses limitadas de bloco/unidade (com origem e transformações)
          4. match_recipient_hypotheses (sessão do porteiro, RLS) → cadastro real
          5. decide        → suggest | fallback | review
          6. fallback: no máximo 1 Gemini econômico (recorte, orçamento atômico, prazo restante)
  → resposta compatível com o PWA atual + decision/reviewReasons/hint/candidateUnitId
Lote: api/_lib/batch-worker.ts → mesma função; item claro = "pronto para conferir", nunca batch_receive.
Comparação: api/_lib/ocr/shadow-worker.ts (tick, depois do oficial) → ocr_shadow_jobs (só ids/decisão/tempos).
```

### Arquivos

**Serviço:**
- `ocr-service/server.py`: HTTP stdlib, `/healthz`, `/readyz`, `/v1/read`, `/v1/crop`, `/v1/stats`;
- `ocr-service/models.lock.json`: hash dos pesos;
- `ocr-service/requirements*.txt`;
- `ocr-service/start.sh`, `ocr-service/start.ps1`, `ocr-service/Dockerfile` (não construído);
- `ocr-service/test_server.py`.

**Backend:**
- `api/_lib/ocr/{label-parse,unit-hypotheses,decide,pipeline,local-client,gemini-economy,shadow-worker}.ts`;
- `api/ocr/analyze-label.ts`;
- `api/_lib/batch-worker.ts`;
- `api/jobs/tick.ts`.

**Banco:** `supabase/migrations/20261218000100_ocr_modes.sql` (aditiva; não aplicada em produção).

**Interface:**
- `src/pages/tenant/portaria/ReceiveForm.tsx`: motivos, dica de foto e candidato sem pré-seleção;
- `src/pages/tenant/portaria/BatchReceive.tsx`: "Prontos para conferir" com confirmação coletiva só dos itens claros.

### Por que o pipeline foi montado por etapas

No Paddle 3.3.1 (Windows), o executor PIR com oneDNN falha no detector:

```
ConvertPirAttribute2RuntimeAttribute not support [pir::ArrayAttribute<pir::DoubleAttribute>]
```

Sem oneDNN, o reconhecimento leva cerca de 600 ms por linha, ou 10 a 21 s por etiqueta. Por isso cada etapa usa o executor que funciona, com os mesmos modelos oficiais:

| Etapa | Modelo | Executor |
|---|---|---|
| Detecção | `PP-OCRv5_mobile_det` | sem oneDNN |
| Orientação de linha | `PP-LCNet_x0_25_textline_ori` | oneDNN |
| Reconhecimento | `latin_PP-OCRv5_mobile_rec` | oneDNN |

O reconhecimento latino cobre o português, com acentos e "ç". No Linux, reavaliar o oneDNN na detecção (`OCR_DET_MKLDNN=1`) antes de usar.

## 3. Regras de leitura (resumo)

**Primeira passagem:**
- corrige a orientação EXIF;
- mede desfoque, brilho, contraste e reflexo;
- lê os códigos de barras na imagem **original** (ZXing-C++);
- a orientação por linha resolve etiqueta de cabeça para baixo.

**Segunda passagem:**
- só se houver região com confiança abaixo de 0,80 e tempo útil;
- uma única variante (contraste local adaptativo + redução de ruído), só no recorte duvidoso, em memória;
- **nunca substitui** a leitura: vira leitura alternativa. Se divergir, a dúvida é mantida.

O motivo é medido: a variante leu "23 12" (tinta falhada) como "97" com confiança maior.

**Unidade:**
- marcadores ("bloco", "bl", "torre", "quadra", "ap", "apto", "casa", "lote") fixam o papel de cada valor;
- os erros de OCR só nos marcadores são corrigidos ("Bioco" → "BLOCO", "APT0" → "APTO");
- "23 12B" sem marcador vira duas hipóteses de campo inteiro;
- número corrido ("2312") nunca é fatiado;
- B/8, O/0, I/1, S/5 e Z/2 só como hipótese de baixa confiança em token de leitura fraca, uma troca por token;
- essa hipótese nunca é sugerida sozinha: se apontar para unidade existente, vira revisão.

**Decisão** (`api/_lib/ocr/decide.ts`):

| Classe | Situação | Saída |
|---|---|---|
| A | legível, destino único confirmado pelo nome | sugestão |
| B | dúvida visual com pixels, ou falha local | 1 reserva, se permitido |
| C | conflito, duas unidades, homônimo ou sem informação | revisão, sem Gemini |

**Confirmação coletiva** (`bulk`): só item A sem nenhum alerta. Inversão conferida pelo nome, apoio da reserva ou alerta ficam fora.

**Rastreio:**
- Correios S10 com dígito verificador (módulo 11);
- Amazon, Shopee, Loggi e Mercado Livre por formato (heurística, sem dígito verificador);
- NF-e, CEP, pedido e rota nunca contam;
- dois códigos válidos sem legenda impressa → nenhum escolhido, com alerta.

## 4. Gemini de reserva e orçamento

**Adaptador** (`gemini-economy.ts`), exclusivo para etiquetas:
- UMA chamada, `retryOptions.attempts = 1`, `thinkingBudget = 0`, `maxOutputTokens = 400`, `temperature = 0`;
- schema compacto, recorte do destino (`/v1/crop`) e nenhum dado de morador;
- modelo próprio `GEMINI_OCR_ECONOMY_MODEL` (candidato `gemini-3.5-flash-lite`);
- não altera `GEMINI_OCR_MODEL` nem `GEMINI_OCR_FALLBACK_MODEL` (fluxo atual).

**Orçamento** (`ocr_external_reserve`):
- trava por condomínio;
- limites diário e mensal (padrão 0 = desligado);
- uma consulta por leitura lógica;
- disjuntor após N falhas seguidas em 30 min.

**Registro de uso** (`ocr_external_usage`):
- grava modelo pedido e retornado, latência e status;
- guarda só os contadores `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount` e `cachedContentTokenCount`;
- o uso é medido antes de validar o JSON; contador ausente fica nulo (desconhecido).

**Timeout depois do envio:** o status é `timeout_uncertain`, sem nova tentativa. Nunca se afirma que a chamada não foi faturada.

**Franquia:**
- `consume_ocr_op` / `batch_consume_ocr_op` debitam uma vez por leitura lógica;
- fallback, comparação e repetição de transporte não debitam de novo;
- "Ler etiqueta de novo" continua sendo leitura nova (regra contratada atual).

### Tarifas consultadas

Fonte: página pública de preços em 17/12/2026, plano pago padrão.

| Modelo | Entrada (US$ por 1M tokens) | Saída, incluindo raciocínio (US$ por 1M tokens) |
|---|---|---|
| `gemini-3.5-flash-lite` | 0,30 (texto/imagem) | 2,50 |
| `gemini-4-argon` / `gemini-2.5-flash` (padrões do fluxo atual) | não aparecem na página consultada | — |

O custo real do fluxo atual precisa vir do faturamento do console. O custo por consulta de reserva só será conhecido com `usageMetadata` reais, depois de autorização. Projeção e redução de chamadas: ver `OCR_BENCHMARK.md` §Custo. A redução de 80% é hipótese, não resultado.

## 5. Comparação silenciosa (shadow)

**Leitura individual:**
- não retém a foto;
- a amostra é **contabilizada como indisponível** (`ocr_shadow_jobs.status = unavailable`), sem segunda foto nem Promise abandonada.

**Lote:**
- o item já tem foto no storage;
- depois do resultado oficial, entra na fila `ocr_shadow_jobs` (amostragem determinística pelo id, capacidade por pendentes e por hora; fila cheia = `dropped`);
- o consumidor roda no tick **depois** do lote oficial, com 8 s;
- se o oficial estiver sob carga, a comparação é a primeira a ser pulada.

**Credenciais:**
- o consumidor só chama `ocr_shadow_claim`, `ocr_shadow_match` (somente leitura, como o porteiro do lote) e `ocr_shadow_complete`;
- qualquer outra RPC é negada no código;
- no banco, o papel `ocr_eval` não tem acesso às RPCs operacionais (provado em teste);
- para produção, o consumidor deve usar um JWT com `role=ocr_eval` (exige `grant ocr_eval to authenticator` e uma política de leitura do storage) em vez da chave de serviço. Isso não está implantado.

**Gabarito:**
- vale só o destino registrado por humano (pendência resolvida ou confirmada);
- registro automático do fluxo atual = "sem verificação";
- abstenção nunca conta como acerto;
- `platform_ocr_shadow_stats` mostra só agregados.

## 6. Privacidade

- O serviço local não grava nada em disco.
- Os logs têm só tempos, contagens e hash curto do id: nunca texto lido, nome, endereço, rastreio ou imagem.
- O serviço não recebe chaves do Supabase, de moradores ou do Gemini.
- O Gemini recebe só o recorte do destino. Nunca recebe lista de moradores, CNH ou outros pacotes. Conflito de cadastro nunca vai para o Gemini.
- Os jobs de comparação expiram em 30 dias (`ocr_housekeeping`), com só ids e números. Leituras lógicas são apagadas depois de 90 dias.
- As imagens de ensaio são 100% fictícias, geradas localmente, fora do Git (`%LOCALAPPDATA%\pp-stack\ocr-bench`).
- Nenhum dado real foi usado.

## 7. Conexão em produção (documentado, não implantado)

Uma função da Vercel não alcança `localhost` do condomínio nem um processo efêmero. Opções:

1. **Serviço compartilhado persistente**: VM ou contêiner dedicado, nunca na VM `tubarao-v2`, que tem outro sistema em produção.
   - HTTPS com certificado.
   - `OCR_SERVICE_URL` + `OCR_SERVICE_TOKEN` (segredo na Vercel), com rede privada ou lista de IPs de saída da Vercel.
   - Dimensionar pelos picos de lote, não pela média (ver benchmark).
2. **Gateway do condomínio com saída segura** (túnel de saída autenticado). Só faz sentido se o processamento local for exigido. Nunca acoplar ao controle de acesso físico.

## 8. Como rodar localmente (PowerShell)

```powershell
# 1. Ambiente isolado (uma vez)
cd ocr-service; py -3.12 -m venv .venv; .\.venv\Scripts\python -m pip install -r requirements.txt
$env:PADDLE_PDX_CACHE_HOME="$env:LOCALAPPDATA\pp-stack\paddlex"; .\.venv\Scripts\python server.py --write-lock   # baixa os pesos oficiais e grava o hash
# 2. Serviço (aguarde /readyz = ready:true)
powershell -ExecutionPolicy Bypass -File ocr-service\start.ps1 -Workers 2 -Threads 4
# 3. Etiquetas sintéticas e benchmark (outra janela)
npm run ocr:labels
node node_modules\tsx\dist\cli.mjs ocr-bench\bench.mjs --data .ocr-bench\synthetic --tag local
# Testes
npm run ocr:test-service
node node_modules\tsx\dist\cli.mjs --test tests\api\ocr-local-rules.test.mjs tests\api\ocr-batch-forty.test.mjs tests\api\ocr-modes-endpoint.test.mjs
node --test tests\db\ocr-modes.test.mjs
```

**Linux ou contêiner:** Python 3.12, `libgl1`, `libglib2.0-0`, `libgomp1` e 1 GB de RAM por processador de tarefas (medido: ver benchmark). Ver o `Dockerfile`.

## 9. Piloto autorizado (DESATIVADO; executar só com aprovação explícita)

1. Aplicar a migration em produção, com ensaio `begin … rollback` antes.
2. Subir o serviço persistente.
3. Configurar `OCR_SERVICE_URL`, `OCR_SERVICE_TOKEN` e `OCR_NEW_PATHS=on` na Vercel.
4. Um condomínio em `shadow` com `shadow_sample_pct` baixo. Medir 500 etiquetas distintas com gabarito humano.
5. Avaliar pelos critérios de interrupção (`OCR_ROLLBACK.md`). Só então considerar `hybrid` num condomínio, com limites de Gemini baixos.
6. Substituir o caminho principal só depois de pelo menos 3.000 leituras distintas.

Nenhum limiar ou tamanho de amostra ativa nada automaticamente.
