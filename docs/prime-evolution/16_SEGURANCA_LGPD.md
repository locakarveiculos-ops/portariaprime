# 16 · Segurança e LGPD (V3)

## Controles no banco (não só na tela)

- **Funções:** toda RPC nova é `security definer` com `search_path = ''` e confere:
  - papel (`is_staff`, `has_perm`, `is_unit_member`, plataforma);
  - módulo (`require_module`);
  - condomínio (`p_tenant` em todo filtro).
- **Tabelas novas** (`vehicles`, `concierge_shifts`): sem acesso direto para `authenticated`; tudo passa por RPC.
- **`visitor_visits`:**
  - o morador lê só colunas permitidas e nunca as entradas negadas;
  - placa, canal e autor só nas RPCs da equipe.
- **Funções de serviço** (retenção, pull/ack de eventos, heartbeat): sem `execute` para `anon` e `authenticated`.
- **Auditoria:** tudo vai para `audit_logs`:
  - entrada, saída, negada, homônimo confirmado;
  - bloqueio e liberação com motivo;
  - turno e passagem;
  - veículo;
  - consumidor de eventos;
  - comandos e recusas.
- **Históricos imutáveis:** `tenant_module_audit` e `domain_events` (UPDATE bloqueado).

## Isolamento

- Três condomínios fictícios com a mesma unidade "A 101": busca, resumo da unidade, veículos, turnos, histórico e inventário não vazam entre A, B e C (`tests/db/portaria-v3.test.mjs`, `events-gateway-v2.test.mjs`).
- Consumidor de eventos com escopo de condomínio recebe só eventos dele.

## Gateway e comandos

- Comando assinado (Ed25519), anti-replay persistente no agente e conferência no banco.
- Só dispositivo simulado aceita comando.
- Porteiro só comanda com autorização do síndico.
- Módulo desligado suspende o gateway.

## LGPD

- **Minimização:**
  - documento do visitante só com os 4 últimos dígitos;
  - sem foto do visitante;
  - payload de evento sem dado pessoal;
  - credenciais de câmera fora da nuvem.
- **Retenção configurável** por condomínio (30 a 1.825 dias): anonimização de visitas, remoção de convites e cadastros antigos; bloqueios preservados com justificativa.
- **Exportação CSV:** só pela equipe, dentro do período (até 93 dias), com proteção contra injeção de fórmula.

## Pendências

- MFA obrigatório para funções administrativas e de comando: hoje vale "senha recente" (`mdm_require_recent_auth`) para criar gateway e pedir comando; exigir AAL2 fica para a homologação.
- Teste de restauração de backup: não executado nesta branch.
- RIPD para reconhecimento facial/LPR antes de qualquer piloto (módulo `analytics_ai` indisponível).
- Revisão de segurança independente das telas novas: recomendada antes da publicação.
