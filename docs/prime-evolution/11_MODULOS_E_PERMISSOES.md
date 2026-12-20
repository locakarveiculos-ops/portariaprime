# 11 · Módulos e permissões

**Regra de verificação** (`app.module_enabled`): condomínio ativo + contratação vigente; sem contratação, vale o `default_on` do catálogo (só Encomendas).

**Quem liga e desliga:** só a plataforma (`platform_module_set`, capacidade `modules_manage`), com motivo e auditoria imutável.

**Módulo desligado:**
- a RPC recusa (`Módulo X não contratado`);
- as políticas RLS escondem os dados;
- o menu some;
- a URL direta mostra o aviso e não carrega dados.

**Dados preservados:** desligar não apaga histórico; a retenção segue a política de cada tabela.

## Catálogo (nomes V3 × chaves)

| Módulo do prompt | Chave | Disponível | Observação |
|---|---|---|---|
| M01 Prime Encomendas | `parcels` | sim (padrão) | intacto |
| M02 Prime Portaria | `concierge` | sim | Central ao vivo, turnos, histórico, gateway |
| M03 Prime Visitantes | `visitors` | sim | convites, entrada/saída, bloqueios |
| M04 Prime Câmeras | `cctv` | não (hardware) | inventário de câmeras sob `concierge`; vídeo depende de homologação |
| M05 Controle de Acesso | `access_control` | não (hardware) | comando só no simulador |
| M06 Interfonia | `intercom` | não (hardware) | não iniciado |
| M07 Garagem | `garage` | **sim (V3)** | veículos e placas; leitura automática de placas exige equipamento |
| M08 Segurança IA | `analytics_ai` | não | não iniciado |
| M09 Portaria Remota | `remote_operations` | não | não iniciado (exige vínculo formal operador × condomínio) |
| M10 Prime Condomínio | — | núcleo atual | moradores, comunicados e relatórios já existentes |
| M11 Automações | — | — | consumidores de eventos (credencial própria) servem de base |
| M12 Gateway | sob `concierge` | sim | agente Go + API de borda |
| Ocorrências | `incident` | sim | |

## Permissões novas (V3)

| Ação | Quem |
|---|---|
| Convite com dias e horário, placa | morador da unidade (se `residents_can_invite`) ou equipe |
| Entrada com placa e canal | equipe (`is_staff`) e condomínio com acesso operacional |
| Saída | equipe, sempre (inclusive com acesso restrito ou módulo desligado) |
| Bloqueios: lista, bloquear, liberar | `approve` |
| Turno: assumir, encerrar | equipe; encerrar o turno de outro, só administração |
| Painel ao vivo, busca única, resumo da unidade | equipe + `concierge` |
| Veículos | morador: só a própria unidade (até 6); administração com `settings`: qualquer unidade |
| Configuração (permanência, retenção) | `settings` |
| Comando físico (simulado) | administração; porteiro só com `porters_can_command` |
| Consumidores de eventos e painel | plataforma (`modules_manage` / `tenants`) |
| Retenção LGPD | só o servidor (`service_role`) |

Isolamento provado em `tests/db/portaria-v3.test.mjs` com três condomínios (A, B e C) com a mesma numeração. O porteiro de B não lê nem altera nada de A ou de C.
