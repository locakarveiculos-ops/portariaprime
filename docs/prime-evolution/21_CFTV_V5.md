# Portaria Prime | Câmeras, DVR e operação por condomínio

**Revisão de 25/12/2026 · Pacote V5 de laboratório**
O código reproduziu quatro fluxos simultâneos com um DVR virtual. Nenhuma câmera física foi homologada. A implantação de cliente continua bloqueada até o teste de campo. A V5 é o nome deste pacote local.

## 1. O que já existia e o que mudou

Analisei [locakarveiculos-ops/portariaprime](https://github.com/locakarveiculos-ops/portariaprime). A árvore de arquivos da cópia base corresponde à do commit público da main. A comparação entre as duas linhas de desenvolvimento mostrou seis commits exclusivos da V4 e 25 exclusivos da main. A integração local preservou as mudanças posteriores da main e reconciliou telas, rotas, dependências, permissões, testes e funções do servidor.

| Referência | Identificador |
|---|---|
| main usada como base do patch | `e10d3ec6b46fd37b49cb799a49ca0942c002e62d` |
| Árvore Git da base | `88e35df8143ed0c845065deda12a3be3fce6461e` |
| feat/prime-operacoes-v4 | `0063661090fc80a4727286eea9c2952cf6651c98` |
| Ancestral comum | `642d461e1701048ef1dfce4eae4a1f3087d756cc` |

| Área | Resultado na cópia de trabalho | Limite para o piloto |
|---|---|---|
| Encomendas, morador, síndico, totem e Super Admin | Base existente preservada. Eventos de encomendas e integração à central incorporados. | Confirmar regressão de OCR, fotos, notificações, planos e fluxo de retirada no ambiente de teste. |
| Portaria e visitantes | Central, cadastros, convites e gestão do gateway da V3/V4 integrados. | O computador de cada condomínio deve ser pareado separadamente. |
| Garagem e ocorrências | Recursos já presentes continuam com as regras de cada módulo. | Conferir permissões no cadastro do condomínio. Reconhecimento de placas segue fora do pacote. |
| Câmeras | Agente local, geração de configuração, leitor HLS, integração ao painel, mosaico de até quatro, filtro, zoom digital e reconexão manual. | Vídeo ao vivo em bancada. Falta comprovar equipamentos e rede do condomínio. |
| Controle de acesso | Pedido com referência, aprovação por outro responsável, validade de 15 minutos e registro único da passagem. | Comando de abertura somente em simulador. Nenhum acionamento de relé ou fechadura real. |
| Interfonia | Chamada pelo app em primeiro plano, microfone sob ação do usuário, atendimento, mudo e encerramento. | Voz sintética testada em rede local. Validar TURN, rede móvel, aparelhos e permissão. SIP e chamadas em segundo plano pendentes. |
| Central remota | Atendimento com fila, reserva exclusiva, operador autorizado a cada condomínio e devolução. | A atribuição de atendimento não dá acesso global a imagens. |
| Inteligência | Volumes, picos e atrasos com dados agregados. | Sem reconhecimento facial, LPR ou decisão automática sobre portão. |

A leitura do GitHub comprova o estado do código nessa revisão. A versão realmente implantada na Vercel, o histórico remoto de migrations e os módulos ativos dos clientes não foram consultados. Nada foi publicado, enviado ao GitHub, instalado em cliente ou executado na VM Oracle. A operação do Tubarão ficou fora dos testes.

## 2. Quais equipamentos entram

| Entrada | Como integrar | O que foi comprovado |
|---|---|---|
| Câmera IP ou canal RTSP | IPv4 privado autorizado, porta, caminho do manual e usuário local de visualização | Quatro fluxos H.264 de teste por TCP passaram de RTSP a HLS e foram decodificados no Chromium. |
| DVR ou NVR Intelbras | Se o manual confirmar, usar o modo intelbras com canal e subtipo. Exemplo de rota gerada `/cam/realmonitor?channel=1&subtype=1`. | Montagem, isolamento e codificação de credenciais testados em software. Modelo físico pendente. |
| ONVIF Media1 ou Media2 | Descoberta assistida na rede autorizada, inspeção local de serviços e perfis, escolha explícita do perfil e GetStreamUri | Testes SOAP simulados cobrem os dois formatos. WS-Discovery depende da rede local. |
| Analógica, HDCVI, TVI, AHD, CVBS | Usar o canal publicado pelo gravador ou por um encoder compatível. | Câmera analógica exige conversão. O nome do padrão elétrico não garante a interface do gravador. |
| PTZ motorizado | Perfil compatível, permissão local e confirmação explícita. Movimento relativo curto e parada em CLI. | Teste de protocolo simulado. Controle remoto de motor no app segue pendente. |
| Arquivo do DVR | A inspeção consulta a contagem e o intervalo global de gravações se existir o serviço ONVIF Search. Distingue retorno vazio de falha. | Resposta simulada com datas UTC, zero e intervalo inválido. Sem linha do tempo, reprodução, alteração ou exportação de gravações. |
| Câmera Wi-Fi com aplicativo exclusivo, P2P ou nuvem proprietária | Verificar se há RTSP ou ONVIF local, integração oficial ou SDK licenciado por família. | Quando nenhuma interface autorizada existe, o produto fica incompatível até surgir um adaptador viável. |

A conformidade é específica do modelo e do firmware. Para verificar uma família, consulte o [registro ONVIF](https://www.onvif.org/conformant-products/), o [Profile T](https://www.onvif.org/profiles/profile-t/), o [Profile G](https://www.onvif.org/profiles/profile-g/) e o manual exato do fabricante. A presença do serviço de gravação não garante busca, reprodução ou permissão de leitura. Veja [especificações ONVIF](https://www.onvif.org/profiles/specifications/), [resumo de gravações, seção 5.4](https://www.onvif.org/specs/srv/rsrch/ONVIF-RecordingSearch-Service-Spec-v1812.pdf) e [referência Intelbras](https://botminio.apps.intelbras.com.br/dvr/HTTP_API_V3_59_Intelbras.pdf).

## 3. Desenho operacional

1. **Nuvem**. A aplicação web e a API continuam na estrutura existente. Supabase registra o vínculo entre condomínio, gateway e dispositivo. A RPC prime_cameras exige equipe local, módulos concierge e cctv, fonte com stream, revisão de campo e contato recente. O pedido de leitura gera auditoria.
2. **Condomínio**. O agente Linux em Go é pareado com um só condomínio, mantém inventário e consulta os dispositivos cadastrados. Cada canal tem UUID próprio, mesmo quando dezesseis câmeras usam o mesmo DVR. O agente faz uma sonda RTSP por endereço em cada ciclo. Uma resposta indica presença do serviço. Somente o player confirma que recebeu e decodificou imagem.
3. **Mídia**. MediaMTX lê sob demanda as fontes locais e entrega HLS fMP4 internamente. O leitor Go confere assinatura, emissor, audiência, intervalo, ação e caminho a cada playlist e fragmento. A senha do gravador permanece no condomínio. O navegador recebe somente o caminho HTTPS e uma autorização curta para aquele canal.
4. **Acesso externo**. Provisionar separadamente origem de mídia HTTPS com túnel autenticado de saída e mapeamento fixo da combinação condomínio e dispositivo ao gateway correto. Repasse exclusivamente a rota autorizada a 127.0.0.1 na porta 18889 do gateway. A porta 18888 é interna do MediaMTX. Mantenha essa porta, RTSP, ONVIF e interfaces administrativas sem publicação. Não usar um destino de proxy escolhido pelo usuário. Não encaminhar vídeo pelas funções da Vercel.
5. **Player**. O painel usa hls.js, até quatro fluxos selecionados e zoom local 1×, 2× ou 3×. A aba oculta encerra a exibição. A autorização dura até 60 segundos e começa a ser renovada aos 40. Se o módulo for desligado, novas emissões são bloqueadas. Uma credencial anterior pode continuar válida até o fim da janela, além do conteúdo já carregado. Em incidente, bloquear a rota do túnel e parar o leitor local imediatamente.

A primeira abordagem interrompia o mosaico quando a sessão HLS original expirava. A versão incluída confere a credencial nova em cada requisição, mantendo o prazo de 60 segundos. O serviço interno usa segredo aleatório próprio em arquivo privado. A chave pública fica em cache por até 120 segundos. Coordenar rotação e testar interrupções de rede. Impedir cache intermediário, redirecionamentos, captura de cabeçalhos e logs com imagens, credenciais ou URLs RTSP.

## 4. Reproduzir o laboratório

Aplicar o patch uma única vez sobre uma árvore limpa da main indicada. O pacote já contém as diferenças reconciliadas da V4. Evitar sobrepor a branch antiga. O arquivo SHA256SUMS.txt verifica integridade local. Conferir mudanças se a main avançou. Em Windows, preferir WSL2 com diretórios Linux para preservar permissões.

~~~bash
git status --short
git rev-parse HEAD
git switch -c feat/prime-video-v5
git apply --check /caminho/portaria-prime-v5.patch
git apply --index /caminho/portaria-prime-v5.patch
git diff --cached --check
git diff --cached --stat
~~~

Ambiente de referência com Node 24, npm 11, Go 1.27, FFmpeg com libx264, MediaMTX 1.23.0 e Chromium compatível com o Playwright do projeto. Usar binários oficiais verificados. O teste de corrida Go requer compilador C. PGlite cria o banco descartável. Não carregar chaves de produção.

~~~bash
npm ci
npm run typecheck
npm run build
npm test
npm run test:operations
(cd gateway/agent && go vet ./... && go test -race ./...)
export MEDIAMTX_BIN=/caminho/mediamtx
# Se o Chromium não estiver no local padrão do Playwright
export CHROME_BIN=/caminho/chromium
QA_RENEW=1 QA_DVR=/tmp/mosaico.png npm run test:dvr
MEDIA_CASE=loopback npm run test:media
MEDIA_CASE=denied npm run test:media
~~~

Em ambiente deliberadamente sem rota de áudio, rodar também `MEDIA_CASE=no-ice npm run test:media`. Em redes convencionais executar `npm run test:media` em separado. O teste de voz usa dispositivos virtuais. Quando o wrapper tsx não puder criar seu socket local, executar o mesmo conjunto de arquivos de API via `node --import tsx --test`. Os testes de operação verificam sete telas em três larguras. Ver os relatórios do pacote para os testes não executados.

O teste DVR gera barras e padrões com FFmpeg, simula o gravador com quatro canais e executa outro MediaMTX, o agente compilado, o leitor Go, as regras SQL em PGlite e o componente React em Chromium. Navegação, autenticação do app e transporte entre origens usam adaptadores locais de teste. O ensaio não valida DNS, TLS público, CORS do túnel real, login em Supabase remoto ou latência de um condomínio. A marca “Homologada” da captura vem de registros fictícios descartados ao final do teste.

## 5. Implantação isolada em homologação

### Pré-requisitos no servidor

- Conferir versões, hashes e definições das migrations 20261217000100, 20261217000200 e 20261221000100. Em projeto descartável aplicar o conjunto em ordem. Se uma versão já existir em outro banco, comparar o conteúdo antes de planejar correção incremental. Preservar a trava de contratos ativos. Nunca reaplicar, forçar ou marcar como executada sem evidência.
- Guardar os segredos apenas no servidor. GATEWAY_COMMAND_SIGNING_KEY recebe Ed25519 PKCS#8 DER em base64. PRIME_MEDIA_PRIVATE_KEY recebe chave de vídeo RSA PKCS#8 PEM exclusiva com 2048 bits ou mais e expoente 65537. PRIME_MEDIA_ORIGIN recebe origem HTTPS de mídia sem barra final. A rota /api/totem/media-jwks publica somente a chave pública. Não usar variáveis VITE_ para segredos.
- Para voz entre redes configurar PRIME_TURN_URL em formato `turns:turn.exemplo.invalid:5349?transport=tcp` e PRIME_TURN_SECRET. O cabeçalho de permissões da aplicação permite microfone na própria origem. O app solicita o microfone ao ligar ou atender. Revisar essa alteração antes do deploy.
- Proteger o túnel com TLS e autenticação de infraestrutura. Permitir somente GET e OPTIONS na rota `/prime/{tenant_uuid}/{device_uuid}/{arquivo}`, conservar Authorization e Range, restringir a origem ao app e evitar cache no proxy, CDN e service worker. Configurar limites de tráfego por implantação. Para vários condomínios, manter uma tabela explícita de destino por caminho e negar todo caminho desconhecido.

### Agente do condomínio

1. Usar computador Linux dedicado na rede autorizada do CFTV. Criar usuário de serviço sem privilégios, pastas privadas 0700 e credencial exclusiva com leitura mínima. Isolar câmeras em rede restrita, permitir saída local somente aos destinos cadastrados e às dependências de nuvem necessárias. Preferir ONVIF HTTPS com certificado válido. Garantir relógio sincronizado.
2. Construir o agente dentro de gateway/agent com `go build -trimpath -o pp-gateway .`. Usar o arquivo deploy/video.example.json como modelo para /etc/pp-gateway/config.json com modo 0600 e dono pp-gateway. Os endereços são fictícios. Substituir a origem, IDs, fabricante, modelo e firmware. Não colocar senha na URL, no terminal, em mensagens, repositório ou logs.
3. No condomínio fictício habilitar concierge e cctv. Um gestor autorizado cria o gateway Linux na Central da portaria com autenticação recente. Usar o código temporário em sessão local privativa para o comando `pp-gateway pair -cloud "$APP" -code "$CODIGO_TEMPORARIO" -state /var/lib/pp-gateway -pubkey "$CHAVE_PUBLICA"`. Proteger a linha de processos e limpar o código após o uso. Usar pareamento novo de teste. Um vínculo legado sem identificação do condomínio não habilita vídeo.
4. Registrar somente os endereços IPv4 privados autorizados em discovery.allowed_cidrs, preferencialmente /32. Para cada fonte preencher address com IP e porta RTSP. Cadastrar uma entrada por canal, tipo camera ou nvr, driver rtsp ou onvif e capacidade stream. O limite de configuração é 50 dispositivos e 32 KiB por comunicação de inventário. Isso não mede capacidade simultânea.
5. Para ONVIF, a descoberta multicast deve ocorrer apenas no segmento do equipamento autorizado. O filtro de CIDR seleciona respostas e não isola a rede. O comando `pp-gateway inspect -config /etc/pp-gateway/config.json -device "$UUID"` consulta fabricante, firmware, perfis e serviços. Registrar o perfil escolhido. A origem dos serviços deve coincidir com a cadastrada e a URI RTSP deve corresponder ao endereço e à porta da fonte. Caso o aparelho anuncie outro IP, corrigir sua configuração com o instalador ou escolher o caminho RTSP documentado.
6. Começar com subfluxo H.264 sem áudio. O serviço não transcodifica. O botão de mudo do player não remove uma faixa de áudio da origem. Desabilitar o áudio na fonte e conferir a ausência da faixa. H.265, codecs proprietários e dispositivos sem suporte a hls.js exigem validação ou conversão separada.
7. Verificar o primeiro ciclo com `pp-gateway run -config /etc/pp-gateway/config.json -once`. Não executar em paralelo com a instância permanente. Revisar os arquivos de exemplo pp-gateway.service, pp-video.service e pp-reader.service. O segundo gera /run/pp-video/mediamtx.yml em diretório 0700, o terceiro lê o mesmo arquivo e protege os fragmentos. A cada nova geração, reiniciar os dois serviços de mídia em conjunto. Os exemplos systemd não foram instalados neste ensaio.
8. Se uma fonte ONVIF falhar na resolução, os canais válidos podem entrar sem ela. O leitor recusa caminhos ausentes. Corrigir a fonte e regenerar a configuração para reincluí-la. Se todas falharem, a geração para. Verificar duplicidades de canal e monitorar a duração do ciclo quando houver muitos endereços indisponíveis.
9. Em equipamento PTZ autorizado e com operador local, a opção allow_ptz vem desligada. A CLI ptz requer perfil compatível, direção e confirmação explícita para mover. O comando stop solicita parada. Um aceite SOAP não comprova movimento físico. Testar com supervisão e sem apontar para áreas privadas. Nenhum controle motorizado foi exposto ao app.

### Homologação e liberação

Em bancada, conferir vídeo no equipamento e em ferramenta local autorizada, depois repetir em campo com o responsável. A reprodução normal no painel fica protegida até concluir a revisão. A função platform_prime_camera_review é restrita a modules_manage. Exige condomínio, UUID, modelo, firmware, estado e referência de evidência de 8 a 160 caracteres sem dados pessoais. Registrar tested_lab após bancada e tested_field após campo. Nunca copiar a aprovação fictícia do teste. Mudanças de fabricante, modelo, firmware, driver ou gateway reportadas ao banco invalidam a revisão. Para troca de canal ou remapeamento local usar novo UUID e repetir a avaliação, inclusive com modelo e firmware idênticos. A troca de firmware precisa constar do inventário local.

## 6. Critérios antes de oferecer a clientes

- Separar dois condomínios de teste com unidades numeradas igualmente. Confirmar recusa para morador, equipe do outro condomínio, operador sem vínculo, canal indevido, credencial vencida e módulo desativado. Repetir depois de trocar de perfil e de ocultar a aba.
- Validar nome e enquadramento de cada canal. Medir abertura, atraso em relação à cena, quadros perdidos, banda de upload, uso de CPU e memória em um e quatro canais, com mais de um operador. Exemplo de dimensionamento a 500 kbit/s por canal, quatro canais e dois usuários externos exigem cerca de 4 Mbit/s antes de sobrecarga de rede. É uma hipótese de planejamento.
- Manter teste supervisionado por 24 a 72 horas. Interromper um canal de teste, reiniciar o gravador de bancada, desconectar internet, restaurar e repetir. Conferir o registro auditável e se o atendimento manual continua disponível. Jamais desligar o gravador principal para simular uma falha.
- Testar Android, iPhone, tablet e computador. Validar voz Wi-Fi para rede móvel com TURN e o encerramento do microfone. Conferir alterações de permissão de navegador, PWA instalada, contrato, preços e notificações em ambiente descartável.
- Registrar o escopo de visualização e a finalidade com o responsável do condomínio. Restringir contas, revisar retenção e acesso a registros de auditoria. As fotos de retirada e o prazo anteriormente previsto para essas fotos são independentes da gravação do DVR. Esta integração não cria arquivo contínuo na nuvem.
- Só então liberar um piloto expressamente escolhido para CFTV, canal a canal, mantendo o monitoramento original. O piloto anterior de OCR não concede aprovação para vídeo. Para reverter, bloquear a rota de mídia, interromper o leitor e o serviço de vídeo, desligar cctv, revogar o gateway dedicado se necessário e restaurar a versão compatível. Preservar dados, histórico, comprovantes e auditoria.

## 7. Próximas entregas por capacidade

1. Assistente de instalação local para importar canais e comparar identidade, perfil e firmware, com reteste automático de alterações. Registro por fabricante com evidência de imagem, áudio, movimento e gravação separados.
2. Histórico de DVR via ONVIF Profile G ou SDK autorizado. Mapear faixa de tempo por canal, validar relógio, fuso e lacunas, implementar busca, reprodução e exportação auditável com permissão diferente da exibição ao vivo. Este pacote lê somente o resumo global disponível.
3. PTZ remoto com autorização por câmera, exclusão mútua entre operadores, limites e parada de segurança. Só liberar depois do ensaio físico em bancada. Para hardware de acesso, validar driver, sensor independente e contingência com o instalador.
4. Integrações com outras famílias mediante documentação oficial, SIP, monitoramento de disponibilidade e capacidade da central. Manter a operação atual como contingência durante o piloto.

A pasta docs/prime-evolution contém as decisões das versões anteriores. Para a camada de mídia, este guia atualiza as orientações históricas dos arquivos 14, 15 e 20. Considere também a [configuração do MediaMTX](https://mediamtx.org/docs/references/configuration-file) e a documentação da versão instalada.
