/**
 * Explicação de cada módulo para quem contrata, em Super Admin › Condomínios › Módulos.
 * Só texto e ordem de exibição: ligar, desligar e conferir permissão continuam no servidor.
 * `needs` repete app.module_needs (conferido por teste contra as migrations).
 */
export const MODULE_GROUPS = [
  ['encomendas', 'Encomendas'], ['portaria', 'Portaria e visitas'], ['seguranca', 'Segurança e equipamentos'],
  ['moradores', 'Moradores e agenda'], ['gestao', 'Gestão do condomínio'], ['apoio', 'Implantação e continuidade'],
] as const;
export type ModuleGroup = (typeof MODULE_GROUPS)[number][0];
export interface ModuleInfo {
  group: ModuleGroup;
  /** O que é, em uma frase. */
  what: string;
  /** Como funciona, na ordem de uso. */
  how: string[];
  /** Quem usa e onde aparece. */
  who: string;
  /** O que o condomínio precisa ter ou cadastrar antes. */
  before?: string;
  /** O que o módulo não faz. */
  limit: string;
  /** Outros módulos de que depende, com o motivo. */
  needs?: Record<string, string>;
}

export const MODULE_INFO: Record<string, ModuleInfo> = {
  // Encomendas
  parcels: {
    group: 'encomendas', what: 'Recebe, guarda, avisa e entrega encomendas, com QR de retirada e comprovante.',
    how: ['A portaria fotografa a etiqueta e confere a unidade.', 'O morador recebe o aviso pelos canais que autorizou.', 'Na retirada, a portaria lê o QR ou o documento e guarda a assinatura.'],
    who: 'Portaria, administração e moradores.', limit: 'É a base do Portaria Prime: fica sempre ligado e não pode ser alterado aqui.',
  },
  batch_receipt: {
    group: 'encomendas', what: 'Compara o total declarado pelo entregador com os volumes contados e gera um protocolo com as ressalvas.',
    how: ['A portaria conclui o lote de fotos.', 'Informa quantos volumes o entregador declarou e quantos contou no balcão.', 'O protocolo mostra faltas, sobras e fotos repetidas.', 'Se a falta chegar depois, a portaria registra a solução em nova versão.'],
    who: 'Portaria e administração, no recebimento em lote e em Recibo de lote.', limit: 'Foto não vale como volume: sem a contagem, nenhum protocolo é gerado. O protocolo não traz dados de morador.',
  },
  pickup_eta: {
    group: 'encomendas', what: 'O morador avisa que está a caminho e a portaria já deixa os volumes separados.',
    how: ['O morador toca em Vou retirar em 10 min numa encomenda liberada.', 'A portaria aceita e separa na ordem das estantes.', 'Se ninguém vier no prazo, o pedido vence e o local é reconferido.'],
    who: 'Moradores e portaria.', limit: 'O aviso não vale como retirada: a entrega continua com QR ou documento e assinatura.',
  },
  label_check: {
    group: 'encomendas', what: 'Mede no próprio aparelho se a foto da etiqueta saiu nítida, inteira, sem reflexo e sem repetição.',
    how: ['A portaria fotografa o lote como sempre.', 'Foto com problema mostra um aviso em segundos, com o entregador ainda no balcão.', 'A área Etiqueta conferida mostra se as fotos avisadas geram mais revisões.'],
    who: 'Portaria e administração.', limit: 'Trabalha em observação: não troca o leitor de etiquetas nem bloqueia o envio.',
  },
  pre_alert: {
    group: 'encomendas', what: 'O morador informa o rastreio antes, e isso ajuda a conferir uma etiqueta difícil quando o volume chega.',
    how: ['O morador cadastra o rastreio e por quanto tempo ele vale.', 'Se a etiqueta ficar em dúvida, a portaria vê apenas qual endereço conferir.', 'A portaria registra o volume com a etiqueta na mão.'],
    who: 'Moradores informam; a portaria vê a dica na conferência.', limit: 'Não registra encomenda sozinho nem consulta transportadoras.',
  },
  notice_recovery: {
    group: 'encomendas', what: 'Mostra os avisos que falharam e oferece outro canal permitido pelo morador.',
    how: ['A lista separa enviado, entregue, lido e com falha.', 'A portaria reenvia por outro canal que o morador autorizou.', 'Sem canal disponível, registra o contato pelo interfone.'],
    who: 'Portaria e administração.', limit: 'Só mostra o que foi comprovado e respeita as preferências do morador. O reenvio usa os mesmos canais e a franquia do condomínio.',
  },
  parcel_inventory: {
    group: 'encomendas', what: 'Contagem das estantes, conciliação das diferenças, etiqueta interna e uso de armários.',
    how: ['A portaria inicia a contagem de uma estante sem ver o total esperado.', 'Lê a etiqueta de cada volume.', 'Ao encerrar, a diferença vira uma tarefa que mostra o volume que falta.'],
    who: 'Portaria e administração.', before: 'Estantes cadastradas e etiquetas internas impressas.', limit: 'Armário eletrônico só responde com integração própria. Sem ela, funciona apenas o simulador.',
  },
  capacity_forecast: {
    group: 'encomendas', what: 'Prevê os dias e horários em que a guarita pode ficar sem espaço para guardar volumes.',
    how: ['Usa entradas, retiradas e a capacidade das estantes.', 'Mostra o valor provável com mínimo e máximo.', 'A administração pode criar uma tarefa de reforço no plantão.'],
    who: 'Administração.', before: 'Capacidade das estantes cadastrada e histórico de uso.', limit: 'É estimativa, com margem de erro informada. Não muda escala nem estante sozinho.',
  },

  // Portaria e visitas
  concierge: {
    group: 'portaria', what: 'Reúne na mesma tela encomendas, visitas esperadas, ocorrências, turno e situação dos equipamentos.',
    how: ['A portaria abre o turno na Central da portaria.', 'Acompanha o que espera atendimento.', 'A administração pareia o gateway local, quando houver equipamento.'],
    who: 'Portaria e administração, em Central da portaria.', limit: 'Sozinho não mostra imagem nem abre porta. É a base para Câmeras, Portaria avançada e Resumo do turno.',
  },
  visitors: {
    group: 'portaria', what: 'Convites com QR, validade e registro de entrada e saída, ligados à unidade.',
    how: ['O morador cria o convite no aplicativo.', 'A portaria lê o QR ou registra a entrada sem convite.', 'A saída fecha a visita e o histórico fica guardado.'],
    who: 'Moradores, portaria e administração.', limit: 'O convite não abre portão: a entrada é registrada pela portaria.',
  },
  incident: {
    group: 'portaria', what: 'Registro de ocorrências e recados da portaria, com data, autor e histórico.',
    how: ['A portaria registra a categoria, a gravidade e a descrição.', 'Gravidade alta aparece como aviso para a administração.', 'A equipe encerra informando a solução.'],
    who: 'Portaria e administração, dentro de Visitantes.', limit: 'Não aciona polícia, bombeiros nem ambulância.', needs: { visitors: 'As ocorrências aparecem dentro da tela de Visitantes.' },
  },
  portaria_plus: {
    group: 'portaria', what: 'Aprovação de visita na hora, prestadores recorrentes, passagem de plantão, pedidos, contestações e atendimento no balcão.',
    how: ['Chegou sem convite: a portaria pede a aprovação da unidade e o morador responde no celular.', 'Quem vem sempre fica cadastrado com dias e horários.', 'O que ficar aberto passa para o próximo turno, com responsável e prazo.', 'Morador sem celular é atendido no balcão, com a mesma conferência.'],
    who: 'Portaria, administração e moradores.', limit: 'Falta de resposta nunca vira autorização.',
    needs: { visitors: 'As fichas de visita ficam em Visitantes.', concierge: 'O plantão fica na Central da portaria.' },
  },
  unattended: {
    group: 'portaria', what: 'Sequência de contato para quando não há porteiro no local, até uma pessoa atender.',
    how: ['A administração preenche o plano: telefones, instruções e atendimento humano.', 'O chamado segue a ordem do plano.', 'Quem atende registra o que foi feito.'],
    who: 'Administração e equipe de plantão.', before: 'Plano de contingência e escala de plantão preenchidos.', limit: 'Falha, silêncio ou queda de internet nunca liberam a entrada.',
    needs: { continuity: 'Plantão e alertas ficam em Continuidade.' },
  },
  assisted_help: {
    group: 'portaria', what: 'Pedido de ajuda com protocolo, prazo visível e retorno de uma pessoa.',
    how: ['O morador toca em Preciso de ajuda ou é atendido no balcão.', 'Recebe um protocolo com o prazo de retorno.', 'Sem resposta, o pedido passa para a próxima pessoa da escala e continua aberto.'],
    who: 'Moradores, portaria e administração.', before: 'Escala de plantão com telefones.', limit: 'Não é serviço de emergência e nunca libera acesso por falta de resposta.',
    needs: { unattended: 'Plantão e chamada de contingência ficam na Entrada sem porteiro.', continuity: 'O pedido sem resposta vira alerta com responsável.' },
  },
  shift_digest: {
    group: 'portaria', what: 'Resumo do que mudou desde o último turno, do que segue aberto e do que está sem responsável.',
    how: ['A pessoa assume o turno na Central da portaria.', 'Lê o resumo e abre o registro de origem de cada item.', 'Define responsáveis e confirma o aceite.'],
    who: 'Portaria e administração.', limit: 'O aceite continua humano. O que chega durante a leitura fica para o próximo resumo.',
    needs: { portaria_plus: 'As pendências do plantão ficam na Portaria avançada.', concierge: 'O plantão fica na Central da portaria.' },
  },
  arrival_guide: {
    group: 'portaria', what: 'Orientação de chegada por guarita, enviada junto com o convite: portão certo, referência e acesso acessível.',
    how: ['A administração escreve e aprova o texto de cada guarita.', 'O morador ou a portaria gera o link do guia para um convite.', 'Convite cancelado ou guarita trocada: o link antigo deixa de funcionar.'],
    who: 'Moradores, portaria, administração e visitantes com o link.', before: 'Setores e guaritas cadastrados e textos aprovados.', limit: 'O guia orienta, não autoriza a entrada.',
    needs: { visitors: 'O guia acompanha o convite de visita.', sites: 'As orientações são por setor e guarita.' },
  },
  meeting_desk: {
    group: 'portaria', what: 'Transforma a lista ou o convite de agenda de uma reunião em visitas e crachás por empresa.',
    how: ['A recepção importa a lista ou o arquivo do evento.', 'Confere nomes repetidos ou em branco e salva o rascunho.', 'O anfitrião aprova e cada pessoa recebe um convite só para aquele horário.'],
    who: 'Recepção das empresas, portaria e administração.', limit: 'Não lê a agenda de ninguém: usa somente o arquivo ou a lista enviada.',
    needs: { business: 'As reuniões pertencem a uma empresa cadastrada.', visitors: 'Os participantes entram pela ficha de visita.' },
  },
  business: {
    group: 'portaria', what: 'Empresas ocupantes, recepção própria, salas compartilhadas e crachás temporários.',
    how: ['A administração cadastra a empresa, a sala e o horário de uso.', 'A recepção de cada empresa agenda os próprios visitantes.', 'O crachá tem validade curta e cai quando a ocupação termina.'],
    who: 'Empresas, portaria e administração de prédios comerciais ou mistos.', limit: 'Uma empresa não vê os visitantes da outra. O crachá não aciona catraca.',
    needs: { visitors: 'Visitantes de empresas entram pela ficha de visita.' },
  },
  lodging: {
    group: 'portaria', what: 'Estadias de temporada com hóspedes, prazo e convites próprios.',
    how: ['A administração define se a hospedagem é permitida e as regras.', 'O anfitrião registra datas e hóspedes.', 'Os convites valem só na estadia. Mudou a data, os antigos param.'],
    who: 'Anfitriões, portaria e administração.', limit: 'Hóspede não vira morador nem recebe acesso ao aplicativo do condomínio.',
    needs: { visitors: 'Hóspedes entram pela ficha de visita.' },
  },
  calendar_review: {
    group: 'portaria', what: 'Lê o calendário de reservas de temporada e mostra o que mudou para o anfitrião decidir.',
    how: ['O anfitrião envia o arquivo do calendário.', 'A tela aponta datas novas, alteradas e canceladas.', 'Ele registra a estadia, mantém como está ou encerra.'],
    who: 'Anfitriões, portaria e administração.', limit: 'O calendário não é credencial: nenhum convite nasce ou muda sem aceite.',
    needs: { lodging: 'As estadias ficam em Temporada.' },
  },

  // Segurança e equipamentos
  cctv: {
    group: 'seguranca', what: 'Imagem das câmeras do condomínio para a equipe, por um computador local (gateway).',
    how: ['O gateway é instalado e pareado no condomínio.', 'A câmera ou o gravador passa por avaliação técnica e recebe permissão por pessoa.', 'A equipe vê a imagem com a idade do quadro e o mapa dos equipamentos.'],
    who: 'Portaria e administração com permissão.', before: 'Computador local, servidor de mídia e câmera ou gravador aprovado em ensaio.', limit: 'Ligar aqui não mostra imagem sem os equipamentos avaliados. Ver ao vivo, consultar e exportar são permissões separadas. Morador não tem acesso.',
    needs: { concierge: 'O gateway local é gerenciado na Portaria.' },
  },
  access_control: {
    group: 'seguranca', what: 'Pedido, aprovação e registro de passagem por ponto de acesso.',
    how: ['A equipe pede a passagem com ponto e motivo.', 'Outra pessoa responsável aprova ou nega, com validade de 15 minutos.', 'A portaria registra quem passou após conferir no local.'],
    who: 'Portaria e administração.', limit: 'Não abre porta, portão ou catraca. O acionamento existe só no simulador de laboratório.',
  },
  intercom: {
    group: 'seguranca', what: 'Chamada de voz entre portaria e morador pelo aplicativo.',
    how: ['A portaria ou o morador inicia a chamada.', 'O outro lado atende com o aplicativo aberto e o microfone liberado.', 'Sem resposta, a tela indica o telefone alternativo cadastrado.'],
    who: 'Moradores e portaria.', before: 'Aplicativo aberto e microfone permitido. Entre redes diferentes, servidor de voz configurado.', limit: 'Não substitui o interfone físico, não grava e não toca de forma garantida com a tela bloqueada.',
  },
  garage: {
    group: 'seguranca', what: 'Veículos e placas por unidade, vagas, cessões, rodízio e entrada e saída.',
    how: ['Moradores e administração cadastram os veículos.', 'A portaria consulta a placa, a vaga e quem pode usar.', 'Cessão de vaga vale só pelo prazo definido.'],
    who: 'Moradores, portaria e administração.', limit: 'A placa é conferida pela portaria. Leitura automática por câmera exige equipamento homologado.',
  },
  custody: {
    group: 'seguranca', what: 'Controle de chaves, controles remotos, ferramentas e objetos achados.',
    how: ['Cada item é cadastrado com um código.', 'No empréstimo, registra quem levou, a condição e o prazo.', 'Na devolução, registra a condição. Atraso avisa o plantão.'],
    who: 'Portaria e administração.', limit: 'O aviso de atraso não cita a unidade da chave.',
  },
  patrol: {
    group: 'seguranca', what: 'Rondas com pontos de verificação e procedimentos de emergência que também podem ser impressos.',
    how: ['A administração monta rota, pontos, janela e supervisor.', 'A equipe lê o QR de cada ponto ou registra manualmente.', 'Ronda não iniciada no prazo avisa o supervisor.'],
    who: 'Portaria, rondantes e administração.', before: 'Rotas cadastradas e QR dos pontos fixados no local.', limit: 'Acionar a equipe avisa o plantão. Bombeiros, polícia e ambulância são chamados por telefone.',
    needs: { continuity: 'O atraso da ronda gera alerta com responsável.' },
  },
  remote_operations: {
    group: 'seguranca', what: 'Fila de atendimento para uma equipe que cuida de mais de um condomínio.',
    how: ['A administração autoriza cada operador no condomínio.', 'O operador assume o pedido e fica responsável por concluir.', 'Transferência precisa de aceite. Se o operador perder o sinal, o pedido volta para a fila.'],
    who: 'Operadores autorizados e administração.', before: 'Operadores com vínculo e autorização em cada condomínio.', limit: 'Assumir um atendimento não dá acesso às câmeras nem aos dados de outros condomínios.',
  },
  task_credential: {
    group: 'seguranca', what: 'Acesso de um profissional preso a uma ordem de serviço, com local e horário.',
    how: ['A equipe escolhe a ordem e informa quem vem, onde e quando.', 'A administração autoriza e o convite é gerado.', 'Trocou o profissional: o anterior perde o acesso e o novo espera autorização.'],
    who: 'Portaria e administração.', limit: 'Não substitui a conferência de documento na chegada.',
    needs: { maintenance: 'A credencial nasce de uma ordem de serviço.', visitors: 'O profissional entra pela ficha de visita.' },
  },
  biometrics: {
    group: 'seguranca', what: 'Registro da biometria como recurso opcional, com finalidade, consentimento e alternativa.',
    how: ['A pessoa responsável registra finalidade, riscos e alternativa.', 'Cada morador decide se participa e pode sair quando quiser.', 'A leitura é uma sugestão: alguém confere.'],
    who: 'Administração, portaria e moradores que aceitarem.', before: 'Leitor homologado e avaliação de privacidade concluída.', limit: 'Sem equipamento homologado, não há leitura. A biometria nunca decide sozinha e sempre existe outro meio.',
    needs: { access_control: 'A biometria só complementa o controle de acesso.' },
  },

  // Moradores e agenda
  my_day: {
    group: 'moradores', what: 'Lista única do que o morador precisa resolver hoje.',
    how: ['Mostra decisões com prazo, volumes liberados e atividades do dia.', 'Um toque abre a tela certa.', 'O que for resolvido em outro aparelho sai da lista.'],
    who: 'Moradores, no início do aplicativo e em Meu dia.', limit: 'Só reúne o que já existe nos módulos ligados. Não envia avisos.',
  },
  occupancy: {
    group: 'moradores', what: 'Quem responde pela unidade: proprietário, inquilino, dependente e procurador, com início e fim.',
    how: ['A administração define papel e vigência.', 'Na mudança, encerra só o vínculo de quem saiu.', 'O morador pode delegar tarefas a outra conta por prazo.'],
    who: 'Administração e moradores.', limit: 'O novo morador não vê o histórico do anterior.',
  },
  booking: {
    group: 'moradores', what: 'Agenda única de espaços, elevador, mudanças, obras, vagas de carga e docas.',
    how: ['A administração cadastra os recursos e as regras.', 'O morador escolhe dia e horário ou entra na fila de espera.', 'Itens que dependem um do outro são reservados juntos.'],
    who: 'Moradores, portaria e administração.', before: 'Recursos e regras de uso cadastrados.', limit: 'A taxa de uso vira pedido para a administradora. O Portaria Prime não cobra.',
  },
  event_planner: {
    group: 'moradores', what: 'Simula e reserva de uma vez o espaço, as vagas e o elevador de um evento ou mudança.',
    how: ['O morador informa local, horário, pessoas e vagas.', 'A simulação mostra o que cabe e sugere outros horários.', 'Ao confirmar, entram todos os itens ou nenhum.'],
    who: 'Moradores, portaria e administração.', limit: 'Nada fica reservado pela metade nem antes da confirmação.',
    needs: { booking: 'Espaços, vagas e elevador são recursos da agenda.' },
  },
  dock_queue: {
    group: 'moradores', what: 'Ordem de atendimento das cargas nas docas, com previsão e link para o motorista.',
    how: ['A portaria gera o link da carga ou anota a previsão por telefone.', 'O motorista informa atraso pelo link.', 'A fila se ajusta e sugere outra doca ou horário.'],
    who: 'Portaria, administração e motoristas com o link.', before: 'Docas cadastradas na agenda.', limit: 'O link vale para uma carga. A entrada é sempre decisão da portaria.',
    needs: { booking: 'As docas são recursos da agenda.' },
  },
  community: {
    group: 'moradores', what: 'Pets, bicicletas, classificados com moderação, relatos restritos, advertência e recurso.',
    how: ['O morador cadastra pets e bicicletas da unidade.', 'Anúncios aparecem depois da moderação.', 'O relato vai só para a administração, com ou sem identificação.'],
    who: 'Moradores, portaria e administração.', limit: 'Advertência exige revisão de outra pessoa e tem recurso.',
  },
  rules_assistant: {
    group: 'moradores', what: 'Busca nos documentos do condomínio e mostra o trecho, com artigo e página.',
    how: ['A pessoa escreve a dúvida com as próprias palavras.', 'A tela mostra o trecho, o documento e a versão.', 'Sem fonte ou com conflito, a pergunta vai para a administração.'],
    who: 'Moradores, portaria e administração.', before: 'Regimento e demais documentos publicados.', limit: 'É busca textual: não inventa resposta nem dá parecer jurídico.',
    needs: { documents: 'A busca usa os documentos publicados.' },
  },

  // Gestão do condomínio
  documents: {
    group: 'gestao', what: 'Regulamentos, atas e avisos formais por público, com versão, leitura e aceite separados.',
    how: ['A administração escolhe quem recebe: todos, setor, bloco ou unidades.', 'Publica o texto ou o arquivo.', 'Mudanças viram nova versão, com a explicação do que mudou.'],
    who: 'Administração, portaria e moradores do público escolhido.', limit: 'Leitura não vale como aceite. Não é assinatura digital com certificado.',
  },
  maintenance: {
    group: 'gestao', what: 'Equipamentos, planos preventivos, cotações e ordens de serviço.',
    how: ['A equipe registra a falha. Se já existe ordem aberta, soma a ocorrência.', 'A administração compara cotações e aprova dentro da alçada.', 'O prestador é agendado e a ordem fecha com custo e resultado.'],
    who: 'Portaria e administração.', limit: 'Não contrata nem paga fornecedor.',
  },
  consumption_watch: {
    group: 'gestao', what: 'Compara as leituras dos medidores, como o de água, com o mesmo dia e horário das semanas anteriores.',
    how: ['A administração cadastra o medidor e importa as leituras.', 'Com três semanas de histórico, a comparação começa.', 'Desvio que persiste abre um único chamado de inspeção, com o gráfico.'],
    who: 'Portaria e administração.', before: 'Medidor com calibração válida e leituras importadas.', limit: 'Aponta desvio, não prova vazamento. Não lê medidor automaticamente.',
    needs: { maintenance: 'O desvio persistente abre um chamado de manutenção.' },
  },
  condo_finance: {
    group: 'gestao', what: 'Segunda via, consumos, orçamento e prestação de contas vindos da administradora.',
    how: ['A administração cadastra a origem dos dados.', 'Importa as cobranças, com Pix ou linha digitável, e vê cada linha recusada.', 'Só publica o demonstrativo que fecha e tem aprovação do conselho.'],
    who: 'Administração e moradores.', before: 'Arquivos da administradora no formato aceito.', limit: 'Não emite boleto nem recebe pagamento. É separado da assinatura do Portaria Prime.',
  },
  assembly: {
    group: 'gestao', what: 'Enquetes informais e assembleias com edital, representação, quórum, votação e ata.',
    how: ['A administração cria a pauta e valida as regras com o responsável jurídico.', 'Convoca e recebe procurações. Cada unidade vota uma vez por item.', 'Encerrado o prazo, apura, confere com a mesa e emite a ata.'],
    who: 'Administração e moradores.', before: 'Regras de quórum e peso validadas conforme a convenção.', limit: 'A validade jurídica depende da convenção e de quem conduz a assembleia.',
  },
  analytics_ai: {
    group: 'gestao', what: 'Tempos, falhas, volumes e custos conhecidos, com alertas de pico e de atraso.',
    how: ['A administração escolhe o período.', 'Cada número informa se é medido, estimativa ou sem dado.', 'Volume fora do padrão gera um alerta na tela.'],
    who: 'Administração.', limit: 'Usa estatística sobre dados agregados. Não identifica pessoas nem lê rosto ou placa.',
  },
  rule_simulator: {
    group: 'gestao', what: 'Compara a regra atual com uma proposta usando eventos dos últimos dias, sem mudar nada.',
    how: ['A administração escolhe a regra e altera os valores da proposta.', 'Compara volume, causas e falsos bloqueios.', 'Para valer, muda a regra na tela dela.'],
    who: 'Administração.', limit: 'Só leitura: a simulação nunca altera a regra nem envia avisos.',
  },
  rollout_results: {
    group: 'gestao', what: 'Relatório mensal de volumes, tempos, falhas e custo conhecido, com antes e depois.',
    how: ['A administração define o primeiro dia de uso.', 'Escolhe o mês e lê a situação de cada número.', 'Usa os percursos com dados fictícios para apresentar o produto.'],
    who: 'Administração.', limit: 'Sem amostra suficiente, o número aparece como sem dado. Custo só entra com documento.',
  },
  privacy_desk: {
    group: 'gestao', what: 'Pedidos de acesso, correção ou eliminação de dados pessoais, com prazo e resposta.',
    how: ['A pessoa faz o pedido e acompanha o prazo.', 'O responsável responde pela mesma tela.', 'A guarda é definida por tipo de dado, com exceção justificada.'],
    who: 'Moradores, portaria e administração.', before: 'Pessoa responsável pela privacidade definida.', limit: 'Registros que a lei manda guardar não são apagados.',
  },
  integrations: {
    group: 'gestao', what: 'Ligação com sistemas de manutenção, financeiro, armários e transporte, cada um com a própria chave.',
    how: ['A administração cria a integração e copia a chave uma única vez.', 'O responsável técnico configura o outro sistema.', 'Evento com falha pode ser reprocessado sem duplicar.'],
    who: 'Administração com permissão de configurações.', before: 'Fornecedor com sistema compatível e responsável técnico.', limit: 'Nenhum fornecedor vem conectado: cada integração precisa ser feita e testada.',
  },

  // Implantação e continuidade
  setup_guide: {
    group: 'apoio', what: 'Roteiro de implantação: perfil do condomínio, diagnóstico, importação, treinamento e aceite.',
    how: ['A administração escolhe o perfil e o tipo de atendimento.', 'O diagnóstico mostra o que falta e por quê.', 'A planilha de moradores tem prévia, correção por linha e reversão.', 'O aceite é assinado antes de convidar moradores.'],
    who: 'Administração e portaria.', limit: 'A importação grava só o pré-cadastro: ninguém recebe convite nem acesso.',
  },
  sites: {
    group: 'apoio', what: 'Torres, ruas, docas e guaritas, com a rota certa para cada unidade.',
    how: ['A administração cadastra setores e postos.', 'Liga cada unidade ao setor e ao posto que a atende.', 'Exceções têm motivo e prazo.'],
    who: 'Administração e portaria.', limit: 'Não altera a numeração das unidades. Útil para mais de uma torre ou guarita.',
  },
  continuity: {
    group: 'apoio', what: 'Escala de plantão, alertas com responsável, saúde da operação e trabalho sem internet.',
    how: ['A administração monta a escala com substituto.', 'Cada falha vira alerta. Sem aceite no prazo, passa para a próxima pessoa.', 'Sem internet, a portaria anota no aparelho e concilia depois.'],
    who: 'Portaria e administração.', before: 'Escala de plantão com telefones.', limit: 'Sem informação não significa que está tudo bem: a tela mostra a idade de cada medida.',
  },
  site_survey: {
    group: 'apoio', what: 'Laudo do que cada equipamento comprovou, por função, modelo e versão.',
    how: ['Registra o equipamento sem endereço de rede nem senha.', 'Ensaia cada função em separado, inclusive perda e retorno da rede.', 'Emite o laudo técnico ou a versão comercial.'],
    who: 'Administração e responsável técnico.', limit: 'Laudo não homologa equipamento: a aprovação em campo é feita à parte.',
  },
  continuity_board: {
    group: 'apoio', what: 'Situação de sinal, imagem, fila e contingência em um painel, com um chamado por incidente.',
    how: ['Começa pelo que está em falha ou incerto.', 'Quem assume o chamado fica com ele até o sinal voltar.', 'Encerra contando o que foi feito.'],
    who: 'Administração e quem ela autorizar.', limit: 'Mostra só situação e horário do sinal. Sem imagens, nomes ou telefones.',
    needs: { continuity: 'Os sinais vêm da saúde da operação.' },
  },
};

const EMPTY: string[] = [];
export const needsOf = (key: string) => (MODULE_INFO[key]?.needs ? Object.keys(MODULE_INFO[key].needs!) : EMPTY);
/** Tudo de que o módulo depende, direta ou indiretamente. */
export function allNeeds(key: string, seen = new Set<string>()): Set<string> {
  for (const n of needsOf(key)) if (!seen.has(n)) { seen.add(n); allNeeds(n, seen); }
  return seen;
}
/** Ligar: primeiro a base, depois quem depende dela. Desligar: o contrário. */
export const inOrder = (keys: string[], on: boolean) => [...keys].sort((a, b) => (allNeeds(a).size - allNeeds(b).size) * (on ? 1 : -1));
