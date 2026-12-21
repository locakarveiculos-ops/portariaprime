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
    - `tubarao-backend` fora de `online`, ou container reiniciando, não saudável ou que saiu, **por 3 minutos e com o host sob pressão** (memória disponível < 8 GB, pressão de memória > 1, pressão de CPU `some avg300` > 20 ou carga de 5 min > 3). Reinício que volta saudável, inclusive deploy do Tubarão, vira nova linha de base (v2, 21/12/2026).
  - Com esse arquivo presente, o systemd não sobe o serviço (`ConditionPathExists`). O protetor religa sozinho depois de **10 minutos seguidos sem motivo**, no máximo 3 vezes em 24 h, arquivando a bandeira em `/var/lib/pp-ocr-guard/protection-stop.<data>-auto`. Parada por OOM exige decisão manual.
  - Histórico: até 21/12/2026 houve 6 paradas falsas em 4 dias (5 por p95 do próprio Tubarão com o host ocioso, 1 por reinício do container MDM). Testes do protetor: `bash ocr-service/deploy/test-pp-ocr-guard.sh` (Linux).
  - Testado com métricas simuladas: `pp-ocr-guard.sh --simulate memoria`.
  - **Requisições do Tubarão** (`pp-ocr-tubarao-check.py`, a cada 5 min, só leitura): Cloudflare Analytics da API real `app-api.tubaraoemprestimo.com.br` (a que chega à VM). A janela de 15 min é comparada com a mesma janela de 24 h antes: volume, 5xx, 52x (timeout ou origem) e p95 da origem.
    - Para o OCR com 2 janelas degradadas seguidas, ou seja: 5xx ≥ 3 e mais que o dobro da referência, 52x ≥ 2 acima da referência, ou p95 mais de 20% **e** mais de 50 ms acima.
    - Em alarme apenas de p95 e sem 5xx, o verificador compara os minutos de tráfego com os intervalos de OCR (margem de 10 s) na mesma janela, que termina **5 minutos antes** da consulta. Sem coincidência, registra `degraded_ocr_sem_coincidencia` e não conta essa janela. Se os totais não baterem, houver erro na consulta auxiliar ou atividade não interpretável, mantém a avaliação original. Com OCR ativo, p95 alto **sem erros** só conta se houver contenção de CPU no host (`degraded_sem_contencia` não conta).
    - Com o leitor local fora do ar, a leitura reserva do Gemini segue o fluxo atual (cadastro e trava dos blocos 5/15), sem passar pela regra D.
    - Também para com 3 falhas seguidas de telemetria.
    - Com menos de 20 requisições em alguma das duas janelas, não decide (`insufficient`).
    - Token só de leitura da zona do Tubarão em `/etc/pp-ocr/guard.env` (root, 600); ele nunca vai para a Vercel nem para o processo de OCR.
- **Variante anterior (A):** o `pp-ocr` continua instalado, parado e desativado, para recuperação. Nunca rodar as duas variantes juntas: o instalador recusa se a A estiver ativa.

Verificação, só leitura:

```bash
systemctl is-active pp-ocr-b pp-ocr-guard.timer; systemctl show pp-ocr-b -p NRestarts -p MemoryCurrent -p CPUQuotaPerSecUSec -p MemoryMax
curl -s http://127.0.0.1:8765/readyz          # {"ready": true, "reason": "19 arquivos conferidos (reconhecedor ONNX)"}
sudo tail -n 5 /var/lib/pp-ocr-guard/guard.log
```

## 4. Conexão Vercel → Oracle (provisionada em 18/12/2026)

- **Exigência:** caminho privado autenticado, só com saída da VM. O recomendado é um Cloudflare Tunnel dedicado com Access Service Auth, mais o token próprio do serviço.
- **Bloqueio em 17/12/2026:** não há credencial do Cloudflare do domínio `portariaprime.com.br` entre os acessos.
  - Os túneis `cloudflared` que existem na VM são do Tubarão e **não podem** ser alterados.
  - Sem esse caminho, o OCR fica fora do tráfego real.
- **Provisionado (18/12/2026, valores não secretos):**
  - Zero Trust: time `icy-silence-9c8f`; service token `portariaprime-ocr-vercel` (expira em 17/12/2027); política reutilizável `pp-ocr-service-auth` (Service Auth, só esse token); aplicação Access `Portaria Prime OCR (piloto)` em `ocr.portariaprime.com.br`, com 401 em vez de redirecionamento.
  - Túnel dedicado `portariaprime-ocr` (configuração remota): só `^/v1/(read|crop)$` vai para `http://127.0.0.1:8765`, com Access obrigatório e audiência conferida no conector; o resto responde 404 (`/v1/stats` e `/readyz` não são publicados). DNS `ocr` em CNAME com proxy, criado por último.
  - Na VM: `pp-ocr-tunnel.service` (conector próprio, 20% de CPU, 256 MB) com `/etc/pp-ocr/tunnel.env` (root, 600). Os conectores do Tubarão não foram tocados (mesmos PIDs).
  - Vercel, só produção e como `Sensitive`: `OCR_SERVICE_URL`, `OCR_SERVICE_TOKEN`, `OCR_ACCESS_CLIENT_ID`, `OCR_ACCESS_CLIENT_SECRET`, `OCR_NEW_PATHS`. O Preview não tem nenhuma delas.
  - Rotação: novo service token no Access, trocar as duas variáveis na Vercel e publicar de novo; o token do túnel se troca em `/etc/pp-ocr/tunnel.env` e depois com `systemctl restart pp-ocr-tunnel`.
- **Já pronto no código:**
  - `local-client.ts` envia `CF-Access-Client-Id` e `CF-Access-Client-Secret` (variáveis `OCR_ACCESS_CLIENT_ID` e `OCR_ACCESS_CLIENT_SECRET`) **só** ao host HTTPS exato de `OCR_SERVICE_URL`, recusa redirecionamento e mantém o token interno, o prazo e a validação da resposta.
  - Sonda interna: `POST /api/jobs/tick?sonda=ocr` com o segredo do cron. Usa uma etiqueta fictícia (`api/_lib/ocr/probe-label.ts`) e devolve versão, tempos e acertos. Não toca banco, franquia, Gemini, avisos nem a fila.
  - Unidade do conector dedicado: `ocr-service/deploy/pp-ocr-tunnel.service`.
- **Provisionamento na Cloudflare.** Pode ser feito pelo proprietário no painel, ou por API com um token temporário de permissões mínimas:
  - Account › Cloudflare Tunnel › Edit;
  - Account › Access: Apps and Policies › Edit;
  - Account › Access: Service Tokens › Edit;
  - Account › Access: Organizations › Read;
  - Zone › DNS › Edit somente em `portariaprime.com.br`;
  - **sem filtro de IP que exclua a máquina que vai executar**, com validade curta.
- **Ordem do provisionamento:**
  1. Zero Trust › Access › Service Auth › criar o token de serviço `portariaprime-ocr-vercel`. Guardar Client ID e Secret, mostrados uma única vez.
  2. Access › Applications › Self-hosted `ocr.portariaprime.com.br`:
     - uma única política, **Service Auth**, incluindo só o token `portariaprime-ocr-vercel`;
     - sem Allow público e sem Bypass;
     - anotar a audiência (AUD).
  3. Networks › Tunnels › criar o túnel `portariaprime-ocr` (cloudflared), com hostname público `ocr.portariaprime.com.br`:
     - serviço `http://127.0.0.1:8765`;
     - Origin › Access › "Protect with Access" com a AUD do passo 2;
     - nenhuma outra rota.
  4. Na VM:
     - `/etc/pp-ocr/tunnel.env` (root, `600`) com `TUNNEL_TOKEN=` do túnel;
     - instalar `pp-ocr-tunnel.service`;
     - `sudo systemctl enable --now pp-ocr-tunnel`.
     - Não tocar `cloudflared.service` nem `cloudflared-legacy.service`, que são do Tubarão.
  5. Na Vercel, **só em produção**, como `Sensitive`:
     - `OCR_SERVICE_URL=https://ocr.portariaprime.com.br`;
     - `OCR_SERVICE_TOKEN` (o mesmo de `/etc/pp-ocr/token.env`);
     - `OCR_ACCESS_CLIENT_ID` e `OCR_ACCESS_CLIENT_SECRET`;
     - Preview fica sem nenhuma delas;
     - `OCR_NEW_PATHS=on` só na ativação, seguida de novo deploy.
  6. Testar:
     - requisição sem credenciais de serviço = bloqueio do Access (403 ou tela de login, **antes** do OCR);
     - credencial de serviço válida sem `Authorization` = 401 do próprio serviço;
     - sonda = `ok: true`, `rec_engine: onnxruntime`, acertos `true`.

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
- **Segunda opção (individual e lote):** quando o leitor local não dá sugestão segura e não há conflito de cadastro, responde o **fluxo atual do Gemini** (mesmo prompt, esquema e normalização), com 1 modelo e 1 chamada por leitura, dentro do limite diário e mensal, sem novo débito de franquia. Conflito (duas orientações, nome de outra unidade) vai direto para a portaria.
- **Lote híbrido (`hybrid_batch = true`):** nada é registrado sem o operador. Casou no cadastro = "Pronto para conferir"; com alerta da leitura, a conferência é individual. O lote manda **uma foto por vez** ao leitor local (~4,5 s cada), deixando a fila do serviço para a leitura individual; o disparo após o envio segue até ~170 s, e o restante fica para o agendador.

### Conferência de blocos 5 e 15

Nos modos novos, quando o mesmo apartamento existe em ambos os blocos com o mesmo sufixo, compare o primeiro dígito com a etiqueta e escolha a unidade. Vale também para a reserva do híbrido. A tela não seleciona o bloco, e a pendência não entra na confirmação coletiva. O nome pode indicar um candidato para conferência, não comprova entrega. Não transforme automaticamente 5 em 15 nem o contrário. Reprocessar etiquetas é uma avaliação, não treina os pesos do modelo nem altera encomendas já recebidas.

## 8. Riscos residuais conhecidos

- O consumidor da comparação roda na Vercel com credencial de serviço. O acesso fica restrito no código a 3 RPCs (`SHADOW_RPCS`, com teste). O papel `ocr_eval`, que nega no banco, existe e é testado, mas ainda não é usado pelo processo de produção.
- A leitura individual não retém a foto. No modo silencioso, a amostra individual é contada como "sem foto" e só os itens de lote são comparados.
