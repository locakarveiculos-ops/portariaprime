# 14 · Gateway local (agente Go)

**Código:** `gateway/agent/` (Go 1.27, só biblioteca padrão). O simulador `gateway/simulator.mjs` continua como ferramenta de desenvolvimento.

**Binários verificados nesta máquina** (estáticos, não versionados no Git):

| Plataforma | Tamanho |
|---|---|
| `linux/amd64` | 7,0 MB |
| `linux/arm64` (mini-PC/Raspberry) | 6,5 MB |

## Arquitetura

```
condomínio (rede local)                         nuvem
┌──────────────────────────┐   HTTPS de SAÍDA   ┌───────────────────────────────┐
│ pp-gateway (systemd)     │ ─────────────────► │ /api/totem/gateway-pair        │
│  · estado 0600 (segredo, │                    │ /api/totem/gateway-heartbeat   │
│    chave pública, seq,   │ ◄── comandos ───── │   (comandos ASSINADOS Ed25519) │
│    nonces)               │   assinados        │ /api/totem/gateway-result      │
│  · fila de resultados    │                    └───────────────────────────────┘
│  · drivers: simulador    │
│  · sonda RTSP / ONVIF    │  câmeras (credenciais só aqui)
└──────────────────────────┘
```

**Princípios:**
- nada é aberto na rede do condomínio;
- a Vercel não mantém conexão persistente: o agente consulta a cada 30 s (com variação aleatória), e o comando vale 30 s.

## Segurança do comando

1. A nuvem assina cada comando com Ed25519 sobre o texto canônico:
   - campos: `pp-cmd-v1`, gateway, comando, dispositivo, ação, seq, nonce e validade;
   - chave em `GATEWAY_COMMAND_SIGNING_KEY` (PKCS#8 DER em base64, só no servidor).
2. O agente fixa a chave pública no pareamento (opcionalmente conferida com `command_public_key` da configuração).
3. **Recusa** (e informa `failed` com o motivo) quando o comando:
   - não tem assinatura;
   - tem assinatura inválida;
   - é de outro gateway;
   - está vencido (tolerância de relógio configurável);
   - repete um nonce;
   - tem sequência antiga.
4. Nonce e sequência são gravados **antes** de executar. Um reinício no meio não reabre o comando.
5. Só o driver **simulador** executa. Qualquer outro responde `failed: driver não homologado para comando`.
6. O banco continua conferindo nonce, seq, validade e replay (P0) e só aceita comando para dispositivo `simulated`.

**Por que assinatura:** um comando inserido direto no banco (sem a chave do servidor) é recusado pelo agente.

**Testes:**
- `TestAcceptsCommandSignedByNodeServer` prova que o agente Go aceita a assinatura do código real do servidor (`api/_lib/command-sign.ts`) e recusa a mesma assinatura com um campo alterado.

## Operação

- **Fila persistente de resultados:**
  - gravada antes do envio, com `fsync` e renomeação atômica;
  - limite de 1.000 itens, 24 h e 20 tentativas;
  - o excedente vai para `dead.jsonl` local.
- **Classificação de erros:**

| Resposta da nuvem | Comportamento do agente |
|---|---|
| 401 | revogado: para com código 3; o systemd não reinicia em loop |
| 4xx / `rejected_*` | recusa daquele item; segue |
| 5xx / rede | transitório: espera exponencial até 5 min |

- **Offline:** nenhuma decisão de acesso é tomada localmente (falha fechada). Resultados ficam na fila. Não há regra local de liberação nesta fase.
- **Logs:** JSON estruturado (`log/slog`), sem segredo, credencial ou texto de câmera.
- **Atualização versionada:** o agente informa `pp-gateway/1.0.0` no pareamento e no User-Agent. Canal de atualização assinado: **pendente** (substituir o binário e reiniciar o serviço).
- **mTLS / broker persistente:** pendente de homologação. Hoje: HTTPS + segredo do gateway (hash no banco) + comando assinado.

## Instalação (homologação autorizada)

```bash
sudo useradd -r -s /usr/sbin/nologin pp-gateway
sudo install -m 0755 pp-gateway-linux-amd64 /usr/local/bin/pp-gateway
sudo install -d -m 0750 -o pp-gateway /etc/pp-gateway && sudo install -m 0640 -o pp-gateway deploy/config.example.json /etc/pp-gateway/config.json
# o síndico cria o gateway (tipo Linux) no painel e passa o código de 10 caracteres (vale 15 min)
sudo -u pp-gateway /usr/local/bin/pp-gateway pair -cloud https://portariaprime.com.br -code ABCDEFGH12 -state /var/lib/pp-gateway
sudo install -m 0644 deploy/pp-gateway.service /etc/systemd/system/ && sudo systemctl enable --now pp-gateway
journalctl -u pp-gateway -f
```

**Requisitos:**
- Linux x86-64 ou ARM64, 256 MB de RAM;
- saída HTTPS liberada;
- relógio com NTP.

**Na nuvem:** `GATEWAY_COMMAND_SIGNING_KEY` configurada. Sem ela, o pareamento falha de propósito, porque comando sem assinatura seria recusado.

## Testes executados

- `go vet ./...`: sem apontamentos.
- `go test ./...`: assinatura (válida, outra chave, outro gateway, adulterada, vencida, replay, sequência antiga, persistência); fila (ordem, transitório, definitivo → dead); RTSP (aberto/fechado); ONVIF (parse e redes autorizadas); inventário sem credenciais; ponta a ponta com nuvem falsa (pareamento duplo recusado, comando assinado executado, sem assinatura recusado, revogação para com código 3); interoperabilidade Node → Go.
- `tests/db/events-gateway-v2.test.mjs`: suspensão com módulo desligado, `rejected_unknown`, câmera como `candidate`.
