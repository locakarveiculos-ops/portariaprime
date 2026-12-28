# Entrega 51 · Testes

Execução final em 28/12/2026 sobre o commit `@@SHA@@`. Dados fictícios, destinos só em 127.0.0.1, provedores simulados. Falha e teste ignorado nunca contam como aprovação.

## 1. Ambiente

| Peça | Versão |
|---|---|
| Computador | Intel i5-1135G7, 8 threads, 32 GB, Windows 11 |
| Node / npm | 24.24.0 / 11 |
| Go | 1.27.5 |
| PostgreSQL | 17 (stack local) e PGlite (em memória, um banco por caso) |
| Supabase local | Auth, PostgREST e Storage reais, em pasta exclusiva |
| MediaMTX / FFmpeg | 1.23.0 / com libx264 |
| Linux | Debian 13 em máquina virtual **emulada**, sem aceleração |
| Navegadores | Chromium do Playwright, Chrome e Edge |

`npm run lint` é o mesmo comando de `typecheck`: o projeto não tem analisador de estilo.

## 2. Suítes

| Camada | Comando | Aprovados | Falhas | Ignorados |
|---|---|---|---|---|
| Tipos | `npm run typecheck` | web e API | 0 | 0 |
| Compilação | `npm run build` | sim | 0 | 0 |
| Banco (PGlite) | `npm run test:db` | 323 | 0 | 1 |
| API e telas simuladas | `npm run test:api` | 426 | 0 | 2 |
| Operações V4 e V5 | `npm run test:operations` | 21 telas | 0 | 0 |
| Atualização do PWA | `npm run test:pwa` | 2 (mesma versão e da publicada para esta) | 0 | 0 |
| Agente Go, Linux | `go vet ./...` e `go test -race ./...` | @@GO@@ | 0 | 0 |
| Compilação do agente | amd64 e arm64 | 2 | 0 | arm64 só compilado, não executado |
| Telas novas (demonstração) | `node tests/e2e/ops-areas.mjs` | @@TELAS@@ |
| Telas que já existiam | seção 6 | @@ANTIGAS@@ |

Ignorados: um ensaio de banco pede as definições reais de produção e dois de importação pedem planilhas reais. Nenhum desses arquivos deve existir aqui.

## 3. Sistema integrado local (Supabase real nesta máquina)

`npm run test:prime51:stack`, com banco recém-criado e todas as migrations aplicadas em ordem.

| Ensaio | Resultado | O que prova |
|---|---|---|
| supabase-real (`test:e2e`) | 6 de 6 | Trial, isolamento, convites, recebimento, QR, retirada, revogação, funções negadas |
| jornada (`test:journey`) | aprovado | Do cadastro do condomínio ao comprovante e relatório |
| cadastro (`test:signup`) | aprovado na segunda execução | A primeira parou por falta da confirmação automática de e-mail na bancada (`PP_STACK_AUTOCONFIRM=true`) |
| totem (`test:totem`) | aprovado | Aprovação do aparelho, retirada, comprovante, avisos na fila |
| termo, divulgação, painel | 3 de 3 | Termo próprio e padrão, materiais, painel do síndico |
| concorrência | @@CONC@@ | Conexões reais disputando QR, vaga, reserva, chave, chamado e aviso |
| jornadas | 32 de 32 | 24 combinações, seis jornadas de perfil e desligamento com a tela aberta |
| administração | @@ADM@@ | Contrato, carteira, suporte, gravação, movimento, troca de condomínio |
| offline | 2 de 2 | Contingência com o aplicativo compilado, reinício e resposta perdida |
| inclusão | 4 de 4 | Teclado, 200%, impressão, totem, rede lenta |
| formulários | @@FORMS@@ | Todos os formulários novos enviados pela tela |
| carga | 0 falhas em 13 medidas de 300 amostras | Seção 5 |

### 24 combinações de configuração

| Perfil | Presencial | Híbrida | Remota | Sem porteiro fixo |
|---|---|---|---|---|
| Residencial vertical | ok | ok | ok | ok |
| Casas e loteamentos | ok | ok | ok | ok |
| Comercial | ok | ok | ok | ok |
| Uso misto | ok | ok | ok | ok |
| Temporada | ok | ok | ok | ok |
| Industrial e logístico | ok | ok | ok | ok |

Em cada uma: assistente, módulos sugeridos, contrato, menu visível, consulta permitida e chamada direta negada ao que não foi contratado.

## 4. Vídeo e voz

| Ensaio | Onde rodou | Resultado |
|---|---|---|
| 4 canais, 63 s, renovação por canal, isolamento, detalhe, gravação | Linux emulado | aprovado |
| Ensaio longo de 8,6 min: 13 emissões por canal, 32 sinais do gateway, perda e volta de um canal, rede lenta, queda | Linux emulado | aprovado |
| 4 canais (3 vezes) | Windows nativo | aprovado, abertura em 2,7 a 3,3 s |
| 9 canais (2 vezes) | Windows nativo | aprovado, abertura em 3,3 e 3,4 s |
| 16 canais (3 vezes) | Windows nativo | aprovado, abertura em 3,7 s |
| 9 canais | Linux emulado | **não abriu em 120 s, duas vezes** |
| 32 canais | não medido | opção continua bloqueada |
| Voz e HLS: com rota, loopback, permissão negada, sem rota | Linux emulado | 4 de 4 |

- No Linux emulado, banco, ponte e navegador dividem uma CPU simulada. Os nove canais não cabem ali. Por isso a capacidade foi medida no Windows.
- No Windows, o agente é compilado com uma cópia temporária que dispensa só a conferência de permissão 0600/0700, que esse sistema não representa. O produto não muda, e as permissões seguem provadas no Linux.
- Uma execução de 4 canais e uma de voz terminaram com falha de segmentação do Node na CPU emulada e foram repetidas. As tentativas constam em `evidencias/video.txt`.
- Com 9 e 16 canais o vídeo sintético é codificado antes e só retransmitido, como faz um DVR.

## 5. Carga e recuperação

@@CARGA@@

Doze pessoas em quatro portarias, 300 amostras por medida, computador de uso comum. Serve para comparar, não para prever produção. A tabela completa está em `evidencias/carga.txt`.

@@RECUP@@

## 6. Regressão das telas que já existiam

@@REGR@@

## 7. O que foi repetido após as últimas correções

| Repetido por inteiro no código final | Repetido em parte |
|---|---|
| Tipos, compilação, banco, API, operações, PWA, telas novas, telas antigas, sistema integrado, carga, recuperação, Go no Linux | Vídeo: o ensaio longo e os quatro casos de voz rodaram uma vez depois da correção do leitor; o mosaico foi repetido de 2 a 3 vezes |

Depois da última mudança em código do produto (`3a2090a`, leitor do gateway) só entraram ajustes em `tests/e2e/prime-dvr.mjs` e documentos.

## 8. Não executado

- Android e quiosque em emulador ou aparelho: não há emulador disponível nesta máquina e o aparelho do cliente não pode ser usado.
- Câmera, DVR, motor, porta, leitor, sensor, armário, impressora térmica e central telefônica reais.
- Toque com tela bloqueada, rede móvel e TURN entre redes distintas.
- Leitor de tela (NVDA, VoiceOver): conferidos papéis, nomes e teclado, não o programa.
- WhatsApp, push e e-mail reais: os destinos foram capturadores locais.
- Execução do agente em ARM.
- `test:devices` e `test:kiosk-lab`: dependem de aparelho.

## 9. Simulador, ensaio local e equipamento

| Nível | Itens |
|---|---|
| Só simulador | Comando de porta, sensor, leitor, motor, central telefônica, armário, placas, biometria, provedores de aviso e cobrança |
| Ensaio local integrado | Contas, permissões, arquivos, vídeo sintético, voz entre navegadores, contingência, carga, recuperação |
| Equipamento físico | Nenhum |
