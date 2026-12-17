# OCR local · piloto Residencial Village Azaléia (variante B)

Guia de operação: estado, limites, ativação, verificação e reversão. Não contém segredos nem dados de moradores.

## 1. O que é

- **Leitor oficial:** continua sendo o Gemini, em **todos** os condomínios.
- **Variante B:** PaddleOCR PP-OCRv5 com detecção `PP-OCRv5_mobile_det` e orientação `PP-LCNet_x0_25_textline_ori` no Paddle 3.3.1. O reconhecedor `latin_PP-OCRv5_mobile_rec` roda no **ONNX Runtime 1.22.1**, com pesos ONNX oficiais.
  - SHA-256 do `inference.onnx`: `7888113072263cb4…dd121498` (registrado em `ocr-service/models.lock.json`).
- **Medições:**

| Onde | Amostra | Resultado |
|---|---|---|
| Bancada local | 30 etiquetas fictícias | texto idêntico ao Paddle em 453/453 linhas; decisões iguais item a item |
| Oracle ARM64 (17/12/2026) | as mesmas 30 | motor p95 4,91 s; 0 sugestões erradas; 3 casos de tinta falhada foram para revisão |

  - Nenhuma das duas medições é produção.
  - O tempo no celular **não foi medido**.
- **Piloto:** um único condomínio, definido no servidor pelo id imutável (`app.config.ocr_pilot_tenant`).
  - Cadastro resolvido: *Residencial Village Azaléia*, slug `residencial-village-azaleia`.
  - O nome do pedido era "Condomínio Village Azaleia". A busca normalizada encontrou **um único** cadastro ativo.

## 2. Chaves (todas desligadas por padrão)

| Camada | Onde | Efeito quando desligada |
|---|---|---|
| `OCR_NEW_PATHS=on` | Vercel (servidor, produção) | sem ela, nenhum caminho novo é executado (fluxo atual idêntico) |
| Chave geral `ocr_new_paths` | banco, `platform_ocr_global_set` | `off` força o modo atual para todos e descarta a fila de comparação |
| Lista do piloto | banco, `platform_ocr_pilot_set` | só o id da lista pode sair do modo atual; valor inválido ou condomínio inativo = ninguém |
| Política por condomínio | banco, `platform_ocr_policy_set` | `current` (padrão), `shadow` (amostragem %), `hybrid` (`hybrid_pct` de leituras individuais; lote só com `hybrid_batch`) |

Toda alteração exige permissão de plataforma (`modules_manage`), motivo, histórico imutável e auditoria.

## 3. Serviço na Oracle (não toca o Tubarão)

- **Arquivos versionados:** `ocr-service/deploy/` (`pp-ocr-b.service`, `pp-ocr-guard.sh`, `pp-ocr-guard.service`, `pp-ocr-guard.timer`, `install-b.sh`, `requirements.arm64.lock.txt`).
- **Instalação:** `install-b.sh` confere o SHA-256 do ONNX e da roda do ONNX Runtime, instala em `/opt/portariaprime-ocr/b` (fora do venv compartilhado) e **não liga nada**.
- **Limites efetivos conferidos:**
  - 1 núcleo (`CPUQuota=100%`), 1,5 GB, sem swap, `TasksMax=64`, `Nice=10`, IO ocioso;
  - 1 processo, 1 thread, fila de 2;
  - só `127.0.0.1:8765`, sem rede de saída (`IPAddressDeny=any`), usuário dinâmico;
  - `StartLimitBurst=3` em 10 min.
- **Protetor** (`pp-ocr-guard.timer`, a cada minuto, independente da inferência):
  - Para **somente** o `pp-ocr-b` e grava `/etc/pp-ocr/protection-stop` se ocorrer:
    - memória disponível abaixo de 6 GB;
    - pressão de memória acima de 5;
    - swap em uso;
    - OOM no kernel;
    - carga acima de 2,5 por 3 minutos;
    - estado ou reinícios do `tubarao-backend` mudarem;
    - estado ou reinícios de qualquer container mudarem.
  - Com esse arquivo presente, o serviço **não religa** (`ConditionPathExists`).
  - Testado com métricas simuladas: `pp-ocr-guard.sh --simulate memoria`.
- **Variante anterior (A):** o `pp-ocr` continua instalado, parado e desativado, para recuperação. Nunca rodar as duas variantes juntas: o instalador recusa se a A estiver ativa.

Verificação, só leitura:

```bash
systemctl is-active pp-ocr-b pp-ocr-guard.timer; systemctl show pp-ocr-b -p NRestarts -p MemoryCurrent -p CPUQuotaPerSecUSec -p MemoryMax
curl -s http://127.0.0.1:8765/readyz          # {"ready": true, "reason": "19 arquivos conferidos (reconhecedor ONNX)"}
sudo tail -n 5 /var/lib/pp-ocr-guard/guard.log
```

## 4. Conexão Vercel → Oracle (PENDENTE)

- **Exigência:** caminho privado autenticado, só com saída da VM. O recomendado é um Cloudflare Tunnel dedicado com Access Service Auth, mais o token próprio do serviço.
- **Bloqueio em 17/12/2026:** não há credencial do Cloudflare do domínio `portariaprime.com.br` entre os acessos.
  - Os túneis `cloudflared` que existem na VM são do Tubarão e **não podem** ser alterados.
  - Sem esse caminho, o OCR fica fora do tráfego real.
- **Para retomar:**
  1. Criar um token Cloudflare restrito à zona `portariaprime.com.br`, com Tunnel e Access.
  2. Criar um túnel novo, `pp-ocr`, com conector próprio na VM e serviço `cloudflared` separado do Tubarão.
  3. Criar uma aplicação Access (Service Auth) e um subdomínio exclusivo.
  4. `local-client.ts` precisa enviar também `CF-Access-Client-Id` e `CF-Access-Client-Secret`. É uma pequena mudança, ainda não feita.
  5. Na Vercel, **só em produção** e como `Sensitive`: `OCR_SERVICE_URL`, `OCR_SERVICE_TOKEN`, credenciais Access e `OCR_NEW_PATHS=on`.
  6. Testar:
     - requisição sem credenciais = 403 do Access;
     - credenciais certas e token errado = 401 do serviço;
     - leitura sintética = 200 com `rec_engine: onnxruntime`.

## 5. Ativação da comparação silenciosa (só com a seção 4 concluída)

1. Linha de base do Tubarão.
   - Hoje não há métricas de requisição com horário: o log do PM2 não tem horário e o nginx não registra acessos.
   - Sem linha de base confiável, **não ativar**.
2. Na Oracle:
   - `sudo rm -f /var/lib/pp-ocr-guard/base_*`;
   - `sudo systemctl enable --now pp-ocr-guard.timer pp-ocr-b`;
   - conferir o `readyz`.
3. Painel **Configurações › OCR local (piloto)**: "Ligar comparação silenciosa", com 10%, motivo e confirmação.
4. Conferir:
   - `select public.platform_ocr_policies()`: piloto com `effective_mode = shadow` e `non_current_outside_pilot = 0`;
   - demais condomínios no modo atual.

## 6. Reversão (testada em banco isolado)

| Situação | Ação |
|---|---|
| Um condomínio | Painel › **Voltar ao Gemini** (`platform_ocr_revert`): modo atual na hora, amostragem 0, fila pendente descartada |
| Todos | Painel › **Desligar chave geral** (`platform_ocr_global_set(false, motivo)`) |
| Sem painel (SQL do owner) | `update app.config set value = 'off' where key = 'ocr_new_paths';` e `update public.ocr_shadow_jobs set status = 'dropped', drop_reason = 'global_off' where status in ('queued','running');` |
| Oracle | `sudo systemctl disable --now pp-ocr-b pp-ocr-guard.timer`. Para remover a B: `sudo rm -rf /opt/portariaprime-ocr/b /etc/systemd/system/pp-ocr-b.service /etc/systemd/system/pp-ocr-guard.* && sudo systemctl daemon-reload` |
| Site | restaurar a implantação anterior compatível na Vercel. O banco **não** é revertido: a migration é aditiva |

## 7. Critérios para o híbrido assistido (não liberado)

- **Primeira revisão:** 500 etiquetas distintas e conferidas.
- **Para o leitor local virar principal:**
  - pelo menos 3.000 casos reais distintos com gabarito humano, incluindo os difíceis;
  - nenhuma sugestão errada sem correção e revalidação;
  - cobertura e taxa de revisão comparadas ao Gemini, sem inflar por abstenção;
  - Tubarão estável;
  - p95 ≤ 3 s em aparelho real para fotos claras;
  - reserva do Gemini exercitada;
  - zero duplicidade;
  - economia líquida demonstrada.
- **Primeira liberação:** `hybrid_pct` pequeno (por exemplo 5%), só leituras individuais (`hybrid_batch = false`), com decisão explícita. Lote é uma ativação separada.
- **Orçamento do híbrido:** o leitor local recebe só o prazo restante, menos a reserva do Gemini (no mínimo 2,5 s, ou `OCR_GEMINI_P95_MS` se maior) e as margens. Sem tempo útil, vai direto à reserva única, com o **mesmo modelo já aprovado** (`GEMINI_OCR_MODEL`).

## 8. Riscos residuais conhecidos

- O consumidor da comparação roda na Vercel com credencial de serviço. O acesso fica restrito no código a 3 RPCs (`SHADOW_RPCS`, com teste). O papel `ocr_eval`, que nega no banco, existe e é testado, mas ainda não é usado pelo processo de produção.
- A leitura individual não retém a foto. No modo silencioso, a amostra individual é contada como "sem foto" e só os itens de lote são comparados.
