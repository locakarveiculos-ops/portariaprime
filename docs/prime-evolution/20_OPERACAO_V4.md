# Portaria Prime | Operação dos cinco módulos

Esta entrega usa a main pública 642d461e1701048ef1dfce4eae4a1f3087d756cc e incorpora partes da V3 cade2058f1fa88fd6205be5c8da066fd1134b206. O conteúdo abaixo atualiza o catálogo histórico descrito nos documentos anteriores. Os textos P0 a V3 descrevem aquelas versões.

## Implantação em ambiente de teste

1. Compare o histórico local e o histórico do ambiente de teste. A main original não continha as versões 20261217000100 e 20261217000200. O relatório anterior indica que elas já podem estar no Supabase. O pacote inclui os arquivos originais para instalações novas. Compare as definições e nunca reaplique uma versão existente nem marque uma versão como executada sem conferir o banco.
2. Em banco descartável as migrations rodam em ordem. A versão nova é 20261221000100_prime_operations.sql. Ela publica as opções no catálogo sem ligar contratos. Uma proteção interrompe a instalação se já houver um dos cinco contratos ativos. Investigue o histórico se isso ocorrer. Nenhuma mudança de plano ou preço.
3. No painel de plataforma, o responsável por modules_manage pode habilitar uma opção no detalhe de um condomínio, com justificativa auditada. Mantenha tudo desligado para clientes reais até a validação separada. Teste em dois condomínios fictícios com a mesma numeração de unidades.
4. Os caminhos abaixo seguem /c/{slug}/. A aplicação lê os módulos ao entrar no condomínio. Após trocar o contrato, reabra o app ou recarregue. O banco confere cada nova ação.
5. Teste as regras com dados sintéticos. Rode npm ci, npm run typecheck, npm test, npm run build e npm run test:operations. O último usa o Chromium do Playwright ou CHROME_BIN. Dentro de gateway/agent rode go test ./... com Go 1.27. O teste npm run test:media usa FFmpeg com libx264, Chromium, microfone sintético e PGlite. MEDIA_CASE=video isola vídeo. MEDIA_CASE=no-ice valida o erro esperado em ambiente sem rota de áudio e depois testa vídeo. Para comprovar voz bidirecional use o teste completo sem a variável.
6. Desligar um módulo preserva seu histórico. O desligamento de Controle de acesso revoga solicitações ativas. Interfonia termina as sessões no banco. A Central remota remove delegações e devolve os atendimentos à fila. A reativação exige nova delegação. Não apague migrations nem tabelas para desfazer um lançamento. Retorne à implantação anterior compatível e mantenha os contratos desligados.

## Câmeras e gateway

Rota cameras. Ative concierge e cctv somente no laboratório. Na Central da portaria, o gestor com settings e autenticação recente pode cadastrar ou revogar um gateway. O código de pareamento é temporário. Os passos do agente Linux estão em 14_GATEWAY_LOCAL.md. Não use o simulador para comprovar um equipamento.

O agente verifica disponibilidade e inventário. Um serviço separado precisa receber o vídeo da câmera IP ou de um canal do DVR/NVR. O agente Go sozinho não retransmite vídeo. Não exponha o RTSP na internet. Use um servidor de mídia autorizado e isolado, com HTTPS e publicação privada. Para o adaptador deste projeto, cada canal precisa de um dispositivo identificado separadamente e um caminho exato prime/{uuid-do-condominio}/{uuid-da-camera}/index.m3u8. Use UUIDs em minúsculas. Permita CORS apenas ao aplicativo, inclusive o cabeçalho Authorization, e impeça a gravação de credenciais em logs. Utilize HLS convencional com vídeo compatível com o navegador e sem áudio de vigilância. Teste quatro canais simultâneos antes do piloto.

Configure exclusivamente no servidor da aplicação PRIME_MEDIA_ORIGIN com a origem HTTPS sem barra final e PRIME_MEDIA_PRIVATE_KEY com uma chave RSA PKCS#8 exclusiva para vídeo, de pelo menos 2048 bits. Nunca reutilize a chave de comando do gateway. A rota GET /api/totem/media-jwks publica apenas a chave pública. A rota POST /api/totem/media-ticket exige sessão, condomínio ativo, vínculo de equipe, módulos e fonte online homologada. Emite um JWT de 60 segundos com permissão de leitura de um único caminho. O player tenta renovação em 40 segundos e interrompe ao ocultar a aba. Uma permissão já emitida pode funcionar até expirar, além do vídeo previamente carregado. Se a infraestrutura exigir revogação imediata, valide cada leitura no proxy antes do piloto.

Valores de referência no MediaMTX, a ajustar com o domínio de homologação e a versão instalada.

    authMethod: jwt
    authJWTJWKS: https://APP-DE-TESTE.invalid/api/totem/media-jwks
    authJWTIssuer: portaria-prime
    authJWTAudience: prime-video

A homologação usa platform_prime_camera_review pela plataforma. Após ensaio real, registre p_tenant, p_device, p_model, p_firmware, p_state e p_evidence com um identificador do relatório sem nomes, fotos ou segredos. Exige primeiro tested_lab e depois tested_field. candidate e unsupported bloqueiam o vídeo. Verifique a revisão de firmware, autorização sobre o local e capacidade stream. A troca de versão volta a exigir testes. Não há modelo Intelbras ou de outra marca homologado por este pacote. Não há gravação, PTZ nem busca em arquivos de NVR.

## Controle de acesso

Rota controle-acesso. A equipe solicita passagem com ponto e referência, sem documento pessoal no texto. Outro responsável com approve aceita ou nega. A janela da autorização é de 15 minutos desde o pedido. O porteiro registra a passagem após conferência local. O banco bloqueia consumo em duplicidade e registra as ações. A aprovação não envia comando a uma porta ou cancela.

O botão de laboratório exige também Portaria e um ponto simulado online. Para o agente Go aceitar comandos, uma chave dedicada GATEWAY_COMMAND_SIGNING_KEY e a chave pública correspondente devem estar configuradas no laboratório. Não existe driver de abertura física nesta entrega. Um retorno lógico ou teste em simulador não comprova abertura física. Nunca vincule saídas de emergência a esse recurso.

## Interfonia pelo app

Rota interfonia. Equipe e morador recebem aviso visual com o aplicativo em primeiro plano. A chamada exige uma ação do usuário para ligar ou atender. A unidade só recebe suas próprias chamadas. Sem gravação. A janela de atendimento é de 60 segundos e a conversa é limitada a cinco minutos. O app usa HTTPS, microfone permitido na própria origem e troca de descrições de sessão pela RPC prime_call. Não há notificação em segundo plano, chamada SIP, discagem telefônica ou abertura de portões.

Para comunicação entre redes, use TURN próprio compatível com credenciais temporárias. Configure no servidor PRIME_TURN_URL no formato turns:turn.exemplo.invalid:5349?transport=tcp e PRIME_TURN_SECRET com o segredo do serviço. Sem as duas variáveis, a tentativa é direta. Com TURN configurado, o app exige relay. Valide em Android, iOS e computador, entre Wi-Fi e rede móvel, com permissão recusada, conexão instável, duas tentativas simultâneas de atender e desativação em andamento. O aplicativo deve informar falha e encerrar o microfone.

## Central remota

Rota central-remota. O administrador com team gerencia a fila e autoriza membros ativos da equipe daquele condomínio. Um operador precisa de vínculo local ativo por condomínio e de autorização específica, salvo o gestor. A tela lista os condomínios acessíveis com os respectivos totais pendentes. Cada mudança de contexto abre a fila isolada do condomínio escolhido. O primeiro operador que assume fica responsável por concluir ou devolver o atendimento. O gestor pode liberar uma reserva. A lista mostra até 100 itens, priorizando os ativos urgentes. O perfil de operador não concede acesso global. Não há central telefônica externa nesta versão.

## Inteligência operacional

Rota inteligencia. Apenas administração local. Agrega eventos de recebimento, retirada e exceção pelo fuso local. A série inclui o dia de hoje, ainda parcial, e sete dias anteriores. O alerta de pico exige quatro dias com recebimentos e volume acima da média acrescida do maior valor entre três e dois desvios padrão. Outro alerta sinaliza atendimentos pendentes há mais de 15 minutos, somente para gestores ou operadores autorizados. Nenhuma decisão física é tomada a partir das estatísticas. Sem LPR, biometria ou modelo generativo.

## Dados e operação

O job tick chama prime_cleanup com acesso de serviço. A consulta de chamadas limpa as sessões vencidas do condomínio. Encerrar ou recusar descarta a sinalização. Se uma sessão for abandonada, a remoção física ocorre na consulta seguinte ou no job. Verifique a frequência no ambiente de teste. O cron versionado é diário. Metadados de chamadas são removidos após sete dias e tarefas resolvidas ou expiradas depois de 90 dias desde a última mudança. Esses prazos são sugestões de implementação para revisão do condomínio antes do uso real. A trilha de auditoria preexistente tem política própria. Nenhuma alteração no prazo das fotos de retirada, no OCR D2, em envios ou na VM.

## Referências para a instalação

- [Autenticação do MediaMTX](https://mediamtx.org/docs/features/authentication)
- [Player HLS.js](https://github.com/video-dev/hls.js/)
- [Sinalização WebRTC](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling)
- [Autorização por recurso](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
