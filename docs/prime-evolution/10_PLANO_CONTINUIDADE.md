# 10 · Plano de continuidade (V3)

O arquivo `10_P1_PORTARIA_VISITANTES.md` continua valendo como histórico da P1.

| Etapa | Escopo | Situação nesta branch |
|---|---|---|
| A | Auditoria e linha de base | Feita (`09_AUDITORIA_ATUAL.md`) |
| B | Estabilização (segurança, idempotência, regras comerciais) | Feita: migration `20261217000100` e testes |
| C | Portaria + Visitantes (telas) | Feita: Central ao vivo, turnos, bloqueios, convite recorrente, placa/canal, CSV, veículos |
| D | Eventos de Encomendas | Feita: consumidores com credencial, dead-letter, retenção, painel (`20261217000200`) |
| E | Aplicativos | Parcial: morador (veículos, convite recorrente); síndico (configurações, bloqueios). Tours novos: pendentes |
| F | Gateway local | Feita (agente Go): assinatura Ed25519, anti-replay persistente, fila offline, serviço systemd. Comunicação por HTTPS de saída; mTLS e broker persistente ficam para a homologação |
| G | Câmeras | Núcleo: inventário ONVIF/RTSP como "candidata", sonda RTSP, descoberta ONVIF restrita por rede, tela com estado real. Vídeo ao vivo (MediaMTX/WebRTC): **não feito**, depende de homologação |
| H | Controle de acesso e interfonia | Controle de acesso só no simulador, com assinatura. Interfonia (SIP): **não feita**, sem equipamento |
| I | SaaS e observabilidade | Painel de eventos (plataforma). Cobrança configurável por módulo: **não feita** (decisão comercial pendente) |
| J | QA final e documentação | Docs 09 a 19, testes de banco, API e E2E, Go |

## Próximas prioridades recomendadas

1. **Homologação autorizada:**
   - ensaiar `20261217000100` e `20261217000200` em produção (`begin … rollback`) e aplicar;
   - publicar;
   - ligar Visitantes, Portaria e Ocorrências num condomínio piloto.
2. Tours e artigos de ajuda das telas novas (Central ao vivo, turnos, bloqueios, veículos).
3. Corrigir o E2E `demo-offline` (expectativa anterior ao prazo de liberação).
4. Gateway em campo:
   - chave `GATEWAY_COMMAND_SIGNING_KEY` na Vercel;
   - mini-PC Linux com o agente;
   - testar só com o driver simulador.
5. Câmeras: homologar um modelo (Intelbras ou Hikvision) em bancada, com evidência registrada (`tested_lab`).
