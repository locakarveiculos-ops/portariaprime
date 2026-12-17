# 15 · Compatibilidade de dispositivos

**Não há suporte universal.** O estado de cada dispositivo é explícito e vem do banco (`gateway_devices.homologation_status`):

| Estado no banco | Na tela | Significado |
|---|---|---|
| `simulated` | Simulado | só o simulador; o único que aceita comando |
| `candidate` | Pendente de testes | encontrado ou configurado; sem homologação |
| `tested_lab` | Compatível (bancada) | testado em bancada, com evidência |
| `tested_field` | Homologado | testado em campo; **exige modelo e firmware registrados** (restrição no banco) |
| `partial` | Compatível parcialmente | parte das capacidades validadas |
| `unsupported` | Incompatível | testado e recusado |

## O que existe hoje (V3)

| Tecnologia | Implementado | Situação |
|---|---|---|
| RTSP | sonda OPTIONS sem credencial (online/offline) | testado com servidor falso; **não testado em câmera real** |
| ONVIF | WS-Discovery (Probe) restrito a redes autorizadas + leitura de XAddrs e escopos | parse testado com resposta de exemplo; **não testado em rede real** |
| Inventário | câmera/NVR reportados pelo agente entram como `candidate`; capacidades limitadas a `stream`, `snapshot`, `ptz_status`, `events`; sensor físico ignorado | testado no banco |
| Vídeo ao vivo (MediaMTX/WebRTC), mosaico, NVR/DVR | — | **não feito**: depende de homologação e de serviço de mídia fora da Vercel |
| Intelbras, Hikvision, Dahua, Axis, Uniview | — | `pending_hardware`; SDK/API oficial a avaliar na homologação |
| Linear HCS, controladoras, catracas, leitores RFID/NFC, LPR, facial | — | **não implementado**; sem protocolo presumido |
| SIP/interfonia | — | não iniciado |

## Homologação em hardware real (requisitos)

1. Modelo, firmware e documentação oficial do fabricante.
2. Bancada isolada da produção; o agente em modo de teste.
3. Evidência registrada: capacidades, latência, falhas e capturas sem dados pessoais.
4. Só então mudar para `tested_lab`, por migração ou RPC administrativa auditada (a criar).
5. Comando físico real exige, além disso:
   - driver específico revisado;
   - confirmação física por sensor;
   - teste de falha (portão não deve abrir em erro);
   - autorização explícita.

**Credenciais de câmera:**
- ficam só no `config.json` do gateway, com permissão restrita;
- nunca são enviadas à nuvem nem registradas em log (provado em `TestReportNeverSendsCredentialsOrRealSensor`).
