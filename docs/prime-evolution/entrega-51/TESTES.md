# Entrega 51 · Testes

Execução final em 28/12/2026 sobre o commit `e86b27a8742e93d2078518297961dd6419fde06f`. Dados fictícios, destinos só em 127.0.0.1, provedores simulados. Falha e teste ignorado nunca contam como aprovação.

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
| API e telas simuladas | `npm run test:api` | 427 | 0 | 2 |
| Operações V4 e V5 | `npm run test:operations` | 21 telas | 0 | 0 |
| Atualização do PWA | `npm run test:pwa` | 2 (mesma versão e da publicada para esta) | 0 | 0 |
| Agente Go, Linux | `go vet ./...` e `go test -race ./...` | 23 | 0 | 0 |
| Compilação do agente | amd64 e arm64 | 2 | 0 | arm64 só compilado, não executado |
| Telas novas (demonstração) | `node tests/e2e/ops-areas.mjs` | 154 de 154 | 0 | 0 |
| Telas que já existiam | seção 6 | 36 | 2 | 0 |

Ignorados: um ensaio de banco pede as definições reais de produção e dois de importação pedem planilhas reais. Nenhum desses arquivos deve existir aqui.

## 3. Sistema integrado local (Supabase real nesta máquina)

`npm run test:prime51:stack`, com banco recém-criado e todas as migrations aplicadas em ordem.

| Ensaio | Resultado | O que prova |
|---|---|---|
| supabase-real (`test:e2e`) | 6 de 6 | Trial, isolamento, convites, recebimento, QR, retirada, revogação, funções negadas |
| jornada (`test:journey`) | aprovado | Do cadastro do condomínio ao comprovante e relatório |
| cadastro (`test:signup`) | aprovado | Conta, pedido, aprovação, recusa e isolamento. Exige `PP_STACK_AUTOCONFIRM=true` na bancada, como em produção |
| totem (`test:totem`) | aprovado | Aprovação do aparelho, retirada, comprovante, avisos na fila |
| termo, divulgação, painel | 3 de 3 | Termo próprio e padrão, materiais, painel do síndico |
| concorrência | 11 de 11 | Conexões reais disputando QR, vaga, reserva, chave, chamado e aviso |
| jornadas | 32 de 32 | 24 combinações, seis jornadas de perfil e desligamento com a tela aberta |
| administração | 5 de 5 | Contrato, carteira, suporte, gravação, movimento, troca de condomínio |
| offline | 2 de 2 | Contingência com o aplicativo compilado, reinício e resposta perdida |
| inclusão | 4 de 4 | Teclado, 200%, impressão, totem, rede lenta |
| formulários | 246 aceitos, 20 recusados por regra esperada, 0 erros | Todos os formulários novos enviados pela tela |
| carga | 13 medidas de 300 amostras, sem falha | Seção 5 |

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
- Uma execução de 4 canais e uma de voz terminaram com falha de segmentação do Node na CPU emulada e foram repetidas (notas em `evidencias/video.txt` e `evidencias/interfonia.txt`).
- Com 9 e 16 canais o vídeo sintético é codificado antes e só retransmitido, como faz um DVR.

## 5. Carga e recuperação

| Consulta | Antes p50 / p95 (ms) | Com módulos p50 / p95 (ms) |
|---|---|---|
| Painel ao vivo | 50,7 / 94,6 | 54,6 / 93 |
| Busca | 43,5 / 73,1 | 43,6 / 74,8 |
| Visitas | 96 / 150,7 | 113,8 / 181,1 |

Áreas novas: p95 de 48,1 a 103,6 ms. Rotina periódica completa: 286 ms. Falhas: 0. A tela de indicadores bateu com o recálculo manual sobre 1367 registros.

O p95 de Visitas variou entre rodadas no mesmo dia: 127 para 125 ms, 137 para 132 ms e, na última, 151 para 181 ms (20% a mais). Painel e busca ficaram iguais. A consulta de Visitas é a que mais merece acompanhamento no piloto. Uma rodada feita com outra compilação em andamento foi descartada.

Doze pessoas em quatro portarias, 300 amostras por medida, computador de uso comum. Serve para comparar, não para prever produção. A tabela completa está em `evidencias/carga.txt`.

Recuperação em outro banco e outra pasta: 317 tabelas, 28.697 linhas, 65 arquivos e 4.102 permissões iguais à origem. Login, comprovante e arquivo privado conferidos. Backup 57,0 s, restauração 31,7 s, volta ao ar (RTO) 78 s, perda observada (RPO) 57 s, com 149 contas fictícias.

Na última rodada, a conferência da recuperação falhou uma vez: o serviço de arquivos restaurado não respondeu em 45 segundos, com outra suíte rodando ao mesmo tempo, e não deixou registro da causa. Repetida com a máquina livre, passou. Em três execuções aprovadas neste dia, o tempo de volta ficou entre 58 e 78 segundos.

## 6. Regressão das telas que já existiam

36 de 38 ensaios aprovados. Cada um roda no aplicativo compilado; os que importam arquivos do código-fonte rodam de novo com o Vite, e só a segunda execução conta.

**Defeito desta entrega achado aqui e corrigido.** O totem fazia uma requisição a mais mesmo com o atendimento desligado. A informação passou a vir junto do contexto que ele já pedia (`device-ocr-ui` e novo teste PP-27).

**Ensaios que já falhavam na versão publicada.** Eram nove. Sete ficaram verdes depois de ajustar a expectativa ao que está publicado, sem retirar conferência:

| Ensaio | Motivo |
|---|---|
| comodato, custos, OCR e correções no Super Admin | no celular, o menu agora fica recolhido |
| `demo-offline` | a encomenda só chega ao morador depois de uma hora; a devolução virou "Resolver recusa" |
| `whatsapp-chat-demo` | texto do campo de busca |
| `sindico-atlantico` | a compilação de teste precisa de uma chave pública fictícia de push; roda em duas partes porque o navegador esgota a memória na execução inteira |

Ainda falham, com a mesma causa da versão publicada:

| Ensaio | Causa | Situação |
|---|---|---|
| `public-pages` | espera a minuta "não vigente" e os planos antigos; o contrato e as faixas atuais já foram publicados | substituído na prática por `landing-prime`, `tier-pricing` e `planos-digitacao-impressao`, todos aprovados |
| `assistant-demo` | **defeito visível na versão publicada**: "Testar o assistente na demonstração" (página inicial) e "Testar IA no WhatsApp" (barra da demonstração) abrem "Este módulo não existe" | não alterado: devolver a tela ou retirar os dois atalhos é decisão de produto |

O ensaio do menu do porteiro (`portaria-morador-prime`) contava 16 toques de Tab fixos e a barra antiga do morador. Com o item novo, passou a dar a volta completa e a conferir que o Interfone abre por Serviços.

## 7. O que foi repetido após as últimas correções

| Repetido por inteiro no código final | Repetido em parte |
|---|---|
| Tipos, compilação, banco, API, operações, PWA, telas novas, telas antigas, sistema integrado, carga, recuperação, Go no Linux | Vídeo: o ensaio longo e os quatro casos de voz rodaram uma vez depois da correção do leitor; o mosaico foi repetido de 2 a 3 vezes |

Últimas mudanças em código do produto: `3a2090a` (leitor do gateway, antes dos ensaios de vídeo e do Go) e `e86b27a` (totem, antes da última rodada completa das demais suítes). O gateway não mudou entre uma e outra.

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
