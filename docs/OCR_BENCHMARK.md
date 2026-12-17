# OCR local (PaddleOCR) — benchmark real em etiquetas sintéticas

**Data:** 17/12/2026.

**O que é real e o que não é:**
- **Real:** leitura PaddleOCR rodando de fato. São 318 imagens de 82 etiquetas fictícias, geradas por `ocr-bench/gen_labels.py` (semente 20261217), com gabarito.
- **Simulado:** Gemini (só contagem de quando seria chamado) e o cadastro, num banco local PGlite com as regras reais de `match_recipient`.
- **Nenhuma foto real.** Os tempos são do servidor de OCR medido por HTTP na própria máquina. Não incluem upload do celular, rede até a Vercel, rede até o Supabase nem renderização da tela.

## Ambiente

| Item | Valor |
|---|---|
| CPU | Intel Core i5-1135G7 (notebook), 4 núcleos e 8 threads lógicas |
| RAM | 30 GB |
| Sistema | Windows 11, Python 3.12.10, venv isolado |
| Bibliotecas | paddlepaddle 3.3.1, paddleocr 3.8.0, zxing-cpp 3.2.2 |
| Modelos | `PP-OCRv5_mobile_det` + `latin_PP-OCRv5_mobile_rec` (português) + `PP-LCNet_x0_25_textline_ori` |
| Integridade | 18 arquivos conferidos por SHA-256 (`models.lock.json`) |
| Executor | detecção sem oneDNN (falha do PIR no Paddle 3.3.1); orientação e reconhecimento com oneDNN |
| Entrada da detecção | maior lado 960 px |
| Configuração padrão | 2 processadores de tarefas × 4 threads |
| Carga a frio | 5,8 a 10,6 s para carregar modelos; 2,7 a 7,8 s de aquecimento. Fica fora dos tempos de leitura. |
| Tempo das etapas | relógio monotônico (`perf_counter` / `performance.now`) |

> Notebook: há variação térmica e de turbo. Uma rodada repetida (2×4) saiu com 20 s por item e CPU a 24%, por interferência externa. Foi descartada e medida de novo; os dois arquivos estão em `%LOCALAPPDATA%\pp-stack\ocr-bench\results`.

## 1. Leitura individual (sequencial, sem fila, serviço aquecido)

Rodada final, com as correções de layout (`bench-w2t4-v2`), n = 318.

| Conjunto | Média | p50 | p95 | p99 | Máx. |
|---|---|---|---|---|---|
| Todas | 3.271 ms | 3.168 | 4.895 | 5.922 | 7.352 |
| Etiquetas nítidas (82) | 3.302 | 3.189 | 4.518 | 4.942 | 4.942 |
| Tinta falhada (33) | 3.869 | 3.440 | 5.952 | 7.352 | 7.352 |
| Borrão (29) | 3.657 | 3.530 | 5.500 | 5.720 | 5.720 |
| Reflexo (32) | 3.154 | 2.909 | 4.632 | 4.895 | 4.895 |
| Giro 7° (34) | 3.190 | 3.082 | 4.652 | 5.037 | 5.037 |
| Invertida 180° (22) | 2.921 | 2.940 | 3.659 | 3.739 | 3.739 |
| Baixa resolução (29) | 2.212 | 2.041 | 3.657 | 3.959 | 3.959 |
| Foto em bancada (30) | 3.447 | 3.262 | 5.169 | 5.206 | 5.206 |

### Etapas no serviço (média / p95, ms)

| Etapa | Média | p95 |
|---|---|---|
| Decodificação | 12 | 19 |
| Qualidade | 37 | 59 |
| Código de barras (ZXing, imagem original) | 47 | 67 |
| **Detecção** | **1.193** | **1.581** |
| Orientação de linha | 64 | 137 |
| **Reconhecimento** (~15 linhas) | **1.638** | **2.322** |
| Segunda passagem (98 de 318 casos) | 859 | 2.293 |

A conferência no cadastro levou 30 ms de média (p95 57) no PGlite local. Isso **não** representa a rede do Supabase, que deve ser medida em homologação.

**Conclusão de tempo:**
- A meta de p95 ≤ 3 s em foto clara **não foi atingida** nesta CPU: o p95 do servidor foi de 4,5 s nas nítidas.
- Detecção e reconhecimento somam cerca de 2,8 s.
- Caminhos para reduzir, todos a medir:
  - CPU de servidor com mais núcleos físicos;
  - oneDNN na detecção em Linux;
  - lado de detecção 736 px (0,6 s × 0,8 s medidos no ensaio de configuração);
  - reconhecer só as linhas da seção do destinatário.

## 2. Acerto por campo (mesma rodada, n = 318)

| Campo | Acerto | n |
|---|---|---|
| Destinatário (nome) | **98,7%** | 309 com nome no gabarito |
| Texto do complemento (literal) | 83,0% | 318 |
| Rastreio | **100%** | 318 |
| Transportadora | **100%** | 318 |
| Destino correto exibido (sugerido ou candidato) | **91,5%** | 246 com gabarito de destino |
| Decisão igual ao gabarito (sugerir × revisar) | 94,7% | 318 |
| **Destino sugerido incorreto** | **0** | 318 |
| Sugeriu onde o gabarito pede revisão | 0 | 318 |
| Abstenção onde havia destino claro | 17 | 318 |
| Pediria a reserva (Gemini), simulado | 13 (4,1%) | 318 |

- **Casos obrigatórios da seção 05, nítidos:** 22 de 22 decisões corretas e 14 de 14 destinos corretos. Inclui "23 12B" invertido, as duas orientações válidas, "128 × 12B", "12B 32", "2312", "Quadra 3 Lote 15" e "5A / 3".
- **Partição de teste** (etiquetas nunca usadas para ajustar regras): destino 93,4%, sugestão incorreta 0.

### Destino correto exibido por variação

| Variação | Antes das correções | Depois | Sugestões erradas |
|---|---|---|---|
| Nítida | 87,8% | 97,3% | 0 |
| Tinta falhada | 24% | 36% | 0 |
| Borrão | 85,7% | 90,5% | 0 |
| Sombra | 94,7% | 100% | 0 |
| Reflexo | 87,5% | 100% | 0 |
| Giro 7° | 50% | 96,2% | 0 |
| Invertida 180° | **0%** | **100%** | 0 |
| Baixa resolução | 95,2% | 100% | 0 |
| Foto | 95,5% | 100% | 0 |

As correções vieram da primeira rodada:
- geometria normalizada no serviço (inclinação e 180°);
- nome colado ("HelenaTorres");
- marcadores mal lidos ("Apio", "BI");
- complemento fraco classificado como dúvida visual recuperável.

**Tinta falhada continua difícil:** o texto do complemento só sai certo em 15% dos casos. O gerador apaga até 85% dos pixels em faixas. O sistema **se abstém** (revisão) em vez de errar: 0 sugestões erradas.

**Limite desta amostra:**
- são etiquetas sintéticas, de um único gerador e de layout parecido;
- não substituem as 500 etiquetas reais com gabarito pedidas para o piloto;
- uma amostra sem erro não prova risco zero;
- as 318 imagens vêm de 82 etiquetas: variações da mesma etiqueta não são encomendas independentes.

## 3. Lotes: sequencial × paralelo (dados medidos)

"Concorrência" = pedidos simultâneos do cliente. "Processadores" = processos de leitura no serviço.

| Serviço | Lote | Concorrência | Total | 1º resultado | Vazão/min | Tempo por item, média/p95 (inclui fila) | CPU média | RAM pico |
|---|---|---|---|---|---|---|---|---|
| 2×4 | 10 | 1 | 34,9 s | 4,6 s | 17,2 | 3,5 / 4,5 s | 57% | 0,77 GB |
| 2×4 | 10 | 2 | 32,8 s | 7,2 s | 18,3 | 6,3 / 7,9 s | 60% | 0,85 GB |
| 2×4 | 40 | 1 | 100,6 s | 4,2 s | 23,9 | 2,5 / 3,1 s | 71% | 0,97 GB |
| 2×4 | 40 | 2 | 97,1 s | 5,9 s | 24,7 | 4,8 / 6,0 s | 74% | 0,97 GB |
| 2×4 (1ª rodada) | 40 | 1 | 148,1 s | 4,6 s | 16,2 | 3,7 / 4,9 s | 50% | 1,07 GB |
| 2×4 (1ª rodada) | 40 | 2 | 91,3 s | 6,7 s | 26,3 | 4,5 / 6,6 s | 71% | 1,10 GB |
| 2×4 (1ª rodada) | 40 | 4 | 80,4 s | 4,8 s | 29,8 | 7,7 / 8,8 s | 77% | 1,11 GB |
| 2×4 (1ª rodada) | 100 | 1 | 257,2 s | 2,8 s | 23,3 | 2,6 / 3,9 s | 69% | 1,09 GB |
| 2×4 (1ª rodada) | 100 | 2 | 295,4 s | 6,9 s | 20,3 | 5,9 / 8,0 s | 65% | 1,14 GB |
| 2×4 (1ª rodada) | 100 | 4 | 264,2 s | 5,6 s | 22,7 | 10,4 / 12,9 s | 67% | 1,15 GB |
| 1×8 | 40 | 1 | 128,2 s | 4,2 s | 18,7 | 3,2 / 4,2 s | 58% | 0,84 GB |
| 1×8 | 40 | 2 | 133,6 s | 5,0 s | 18,0 | 6,5 / 8,8 s | 55% | 0,90 GB |
| 4×2 | 40 | 4 | 90,9 s | 8,6 s | 26,4 | 8,7 / 10,3 s | 67% | 1,08 GB |
| **1×1, 1 núcleo fixado** | 10 | 1 | 34,4 s | 3,9 s | 17,4 | 3,4 / 3,9 s | 12% (1 de 8) | 0,69 GB |
| **1×1, 1 núcleo fixado** | 10 | 2 | 35,3 s | 4,8 s | 17,0 | 6,7 / 8,8 s | 12% | 0,79 GB |

**Dois condomínios simultâneos** (40 + 40, concorrência 2 cada, serviço 2×4):
- 240 s no total, A e B terminando juntos;
- 11,7 s por item (p95 14,7 s), quase todo o tempo em fila;
- nenhuma recusa;
- a fila do serviço é compartilhada: um condomínio grande atrasa o outro. Para produção, limitar por condomínio no worker.

**O que os números mostram (nesta máquina):**
- **Mais threads por processo quase não ajudam.** Um núcleo com uma thread leu a 3,4 s por item, como 4 ou 8 threads (os modelos mobile são pequenos e parte do grafo roda sem oneDNN).
- **Paralelismo entre processos ajuda pouco** e varia com o calor do notebook. Num lote de 40, a vazão ficou entre 18 e 30 por minuto:

| Configuração | Concorrência | Vazão/min |
|---|---|---|
| 1×8 | 1 | 18,7 |
| 2×4 | 2 | 24,7 a 26,3 |
| 2×4 | 4 | 29,8 |
| 4×2 | 4 | 26,4 |

  O ganho não é linear: 4 núcleos físicos estão saturados.
- **Concorrência acima do número de processadores só cria fila.** O tempo por item sobe (lote de 100: 2,6 s → 10,4 s) sem ganho de vazão.
- **Lote de 40 = 1,5 a 2,5 min de servidor** depois do envio, nesta CPU. Não inclui upload, intervalo do agendador nem conferência humana.
- O exemplo do prompt, (40 × 2 + 8 × 4) ÷ 2 = 56 s, é otimista para este hardware. Medido: cerca de 3 s por item e paralelismo efetivo de cerca de 1,3×, não 2×.
- **Memória:** cerca de 0,4 GB em repouso com 2 processadores, pico de 1,15 GB sob carga. Planejar cerca de 0,5 GB por processador.

## 4. Gemini de reserva (somente simulado)

| Rodada | Casos com dúvida visual que pediriam a reserva | Correções de regras |
|---|---|---|
| Primeira | 9 de 318 | antes |
| Final | 13 de 318 (4,1%) | depois; o complemento fraco passou a contar como recuperável |

- O comportamento foi testado com respostas simuladas e contador de chamadas (`tests/api/ocr-local-rules.test.mjs`, `ocr-modes-endpoint.test.mjs`):

| Situação | Chamadas ao Gemini |
|---|---|
| Foto clara | 0 |
| Dúvida visual | 1, com o recorte |
| Conflito de cadastro | 0 |
| Modo local | 0 |
| Orçamento esgotado | 0 |
| JSON truncado | 1, depois revisão |
| Timeout | 1, marcado como incerto, sem nova tentativa |
| Sem tempo útil | 0 |

- **Nenhuma chamada paga foi feita.** A latência do Gemini e o uso real de tokens estão **não medidos**. Para obter: ensaio autorizado em bancada com a chave de teste; `ocr_external_usage` grava os contadores.

## 5. Custo (projeção, não resultado)

- **Fluxo atual:** 1 leitura Gemini por etiqueta (com a reserva em caso de falha). A tarifa dos modelos padrão do atual (`gemini-4-argon` e `gemini-2.5-flash`) **não aparece** na página pública consultada. O custo real vem do faturamento do console.
- **Híbrido nesta amostra sintética:** 4,1% das leituras pediriam uma consulta econômica (`gemini-3.5-flash-lite`: US$ 0,30 por 1M tokens de entrada e US$ 2,50 por 1M de saída). Por consulta o custo é "não medido", sem `usageMetadata` real.
- **Redução de chamadas externas:** cerca de 96% nesta amostra. É hipótese a validar com etiquetas reais: fotos reais têm mais falhas que o gerador, então espere mais reservas.
- **Custo próprio:**
  - CPU: um servidor de 4 núcleos atende cerca de 18 a 30 etiquetas por minuto nesta medição;
  - RAM: cerca de 0,5 GB por processador;
  - também entram manutenção (atualização de modelos e pesos) e tempo de revisão humana das abstenções (5,3% nesta amostra).
- A comparação implantação própria × opção econômica usa os mesmos casos: comando `ocr-bench/bench.mjs` com `--scenarios single` em modo `local`, e simulação da econômica. **Rodar com dados reais só após autorização.**

## 6. Como reproduzir

```powershell
powershell -ExecutionPolicy Bypass -File ocr-service\start.ps1 -Workers 2 -Threads 4      # aguarde /readyz
ocr-service\.venv\Scripts\python ocr-bench\gen_labels.py --out "$env:LOCALAPPDATA\pp-stack\ocr-bench\synthetic" --seed 20261217 --generic 60
node node_modules\tsx\dist\cli.mjs ocr-bench\bench.mjs --tag meu-teste                     # 1 leitura, 10, 40, 100 e 2 condomínios
bash ocr-bench/run-matrix.sh                                                                 # matriz de configurações (Git Bash)
```

## 7. Não medido (e como medir)

| Item | Como obter |
|---|---|
| Tempo de ponta a ponta no celular (captura → sugestão na tela) | Homologação com aparelhos reais (Android/iPhone), rede da portaria e serviço em servidor. |
| Latência da reserva Gemini e tokens reais | Ensaio autorizado em bancada, com chave de teste. |
| Fotos reais (500, depois 3.000 etiquetas distintas) | Piloto autorizado em modo `shadow` com gabarito humano. |
| Linux/contêiner | Construir o `Dockerfile` e repetir a matriz (oneDNN na detecção pode reduzir cerca de 1 s). |
| Supabase real (rede) na conferência | Homologação. |
