-- Contrato SaaS versão 1.2: comodato de 01 (um) aparelho celular em todas as faixas (Cláusula 7ª-A),
-- ajustes de coerência (4.3, 5.1 VIII, 6.1 I/IX, 7.5, 11.2, 11.3, 11.11, 12.2, 13.2–13.4, 14.2, 19.1 IV, 20.1, 21.2)
-- e Anexo I com equipamento, identificação do aparelho e custo por unidade explícito por ciclo.
-- Gerado de docs/legal/contrato-saas.md. Aditiva: a v1.1 fica no histórico (archived, imutável); aceites antigos
-- continuam ligados ao documento aceito. material_change = false: sem novo aceite para quem já contratou.
-- Só substitui um contrato já publicado (produção); ambiente novo publica pelo painel.

-- Termo do aceite passa a registrar a mensalidade da tabela mensal do plano (referência do custo por unidade).
do $fn$
declare d text; n text := '''price_kept'', v_kept, ''addons''';
  r text := '''price_kept'', v_kept, ''monthly_amount_cents'', (select x.amount_cents from public.plan_prices x where x.plan_id = pl.id and x.cycle = ''monthly'' and x.active), ''addons''';
begin
  d := pg_get_functiondef('app.contract_terms(uuid,text,text,text)'::regprocedure);
  if position(r in d) > 0 then return; end if;
  if (length(d) - length(replace(d, n, ''))) / length(n) <> 1 then raise exception 'Trecho esperado não encontrado em app.contract_terms'; end if;
  execute replace(d, n, r);
end $fn$;

do $mig$
begin
  if exists (select 1 from public.legal_documents where kind = 'contrato_saas' and version = '1.2') then return; end if;
  if not exists (select 1 from public.legal_documents where kind = 'contrato_saas' and status = 'published') then return; end if;
  update public.legal_documents set status = 'archived', effective_until = app.now() where kind = 'contrato_saas' and status = 'published';
  insert into public.legal_documents (kind, version, status, content_md, content_sha256, summary, change_note, material_change,
    effective_from, approved_at, published_at)
  values ('contrato_saas', '1.2', 'published', $ctr$# CONTRATO DE LICENCIAMENTO DE SOFTWARE (SaaS), COMODATO DE EQUIPAMENTO, PRESTAÇÃO DE SERVIÇOS DE TECNOLOGIA E TRATAMENTO DE DADOS PESSOAIS – PORTARIA PRIME

**VERSÃO OFICIAL 1.2 — PREENCHIMENTO AUTOMÁTICO E ASSINATURA ELETRÔNICA VIA AUTENTIQUE**

Pelo presente instrumento particular, de um lado:

CONTRATADA: 59.760.458/0001-91 MARCO ANTONIO BOGGIAN, empresário individual enquadrado como Microempreendedor Individual – MEI, inscrito no CNPJ sob nº 59.760.458/0001-91, com endereço comercial na Rua Jacques Pilon, nº 189, Vila Piauí, São Paulo/SP, CEP 05109-160, titular e licenciante da plataforma eletrônica PORTARIA PRIME (https://portariaprime.com.br), neste ato representado por seu titular, Marco Antonio Boggian, e-mail oficial avisos@portariaprime.com.br, doravante denominada simplesmente CONTRATADA; e, de outro lado:

CONTRATANTE: {{CONDOMINIO_NOME}}, inscrito no CNPJ/CPF sob nº {{CONDOMINIO_CNPJ}}, situado em {{CONDOMINIO_ENDERECO}}, neste ato representado por seu síndico(a) ou administrador(a) legal {{SINDICO_NOME}}, inscrito(a) no CPF sob nº {{SINDICO_CPF}}, e-mail {{SINDICO_EMAIL}} e telefone/WhatsApp {{SINDICO_TELEFONE}}, doravante denominado(a) simplesmente CONTRATANTE;

CONTRATADA e CONTRATANTE, conjuntamente denominadas Partes, resolvem celebrar o presente Contrato de Licenciamento de Software, Comodato de Equipamento, Prestação de Serviços de Tecnologia e Tratamento de Dados Pessoais, que se regerá pela legislação brasileira aplicável (em especial a Lei nº 9.609/1998, os arts. 579 a 585 e demais disposições do Código Civil, o art. 784, § 4º do Código de Processo Civil e a Lei nº 13.709/2018 – LGPD) e pelas cláusulas e condições seguintes.

## CLÁUSULA 1ª – DEFINIÇÕES

1.1. Para fins deste contrato, aplicam-se as seguintes definições:

I – Plataforma: sistema eletrônico SaaS multi-tenant denominado Portaria Prime (acessível em https://portariaprime.com.br, via navegador, PWA ou aplicativo Android complementar), incluindo painéis, APIs, bancos de dados operacionais, documentação e recursos habilitados no plano contratado;

II – Usuários: síndicos, administradores, porteiros, controladores de acesso, zeladores, moradores, condôminos, entregadores e demais pessoas vinculadas ou autorizadas pela CONTRATANTE a utilizar ou interagir com a Plataforma;

III – Dados da CONTRATANTE: informações, cadastros de unidades e moradores, planilhas importadas, fotos de encomendas e etiquetas, imagens e dados de documentos de entregadores (CNH/RG/CPF), registros biométricos faciais de funcionários da portaria, assinaturas em tela, palavras-chave de recebimento, logs e demais conteúdos inseridos ou gerados na operação da CONTRATANTE;

IV – Dados Pessoais e Dados Pessoais Sensíveis: informações relacionadas a pessoa natural identificada ou identificável, incluindo dados biométricos faciais e imagens de documentos tratados nos termos da Lei nº 13.709/2018 (LGPD);

V – Recursos de Inteligência Artificial (OCR e Biometria): ferramentas automatizadas de visão computacional e leitura óptica de caracteres (OCR) utilizadas para leitura assistida de etiquetas de encomendas, leitura de documentos (CNH/RG) de entregadores/funcionários e verificação facial de turno da portaria;

VI – Modo Portaria Exclusiva (Kiosk Android): módulo complementar e opcional, fornecido em caráter piloto para dispositivos Android compatíveis, destinado a restringir o aparelho da portaria ao uso operacional da Plataforma;

VII – Incidente de Segurança: evento confirmado que comprometa a confidencialidade, integridade ou disponibilidade de Dados Pessoais tratados sob responsabilidade direta da CONTRATADA;

VIII – Indisponibilidade: período em que as funções essenciais de registro e baixa de encomendas da Plataforma não puderem ser acessadas por falha exclusivamente atribuível à infraestrutura sob controle direto da CONTRATADA, excluídas as hipóteses da Cláusula 9ª;

IX – Equipamento em Comodato: 01 (um) aparelho celular (smartphone) de propriedade exclusiva da CONTRATADA, acompanhado de seus acessórios originais de fornecimento, cedido gratuitamente em regime de comodato à CONTRATANTE durante a vigência ativa do plano contratado, exclusivamente para operação da Plataforma na portaria do condomínio, nos termos da Cláusula 7ª-A.

## CLÁUSULA 2ª – OBJETO

2.1. O presente contrato tem por objeto: (I) a concessão de licença de uso temporária, não exclusiva, não sublicenciável, revogável nas hipóteses contratuais e intransferível da Plataforma Portaria Prime; (II) a prestação de serviços tecnológicos de disponibilização em nuvem, manutenção corretiva/evolutiva, suporte remoto e tratamento de dados necessários à execução da Plataforma; e (III) a cessão gratuita, em regime de comodato (arts. 579 a 585 do Código Civil), de 01 (um) aparelho celular (smartphone) de propriedade da CONTRATADA para uso exclusivo na portaria do condomínio, conforme a Cláusula 7ª-A e o Anexo I.

2.2. A Plataforma destina-se exclusivamente ao apoio tecnológico na gestão de encomendas, correspondências, identificação cadastral de entregadores, autenticação de turno de portaria e comunicação com moradores no empreendimento da CONTRATANTE.

2.3. O objeto deste contrato NÃO compreende, em nenhuma hipótese, a prestação física de serviços de portaria, vigilância, segurança patrimonial ou pessoal, custódia, depósito, transporte, seguro de cargas, conferência de conteúdo de pacotes ou substituição dos empregados, prepostos e procedimentos físicos da CONTRATANTE.

2.4. A licença contratada não implica cessão ou transferência de código-fonte, algoritmos, propriedade intelectual, marcas, segredos de negócio, arquitetura de banco de dados ou qualquer ativo imaterial da CONTRATADA, tampouco transfere a propriedade do Equipamento em Comodato.

## CLÁUSULA 3ª – ESCOPO FUNCIONAL E MÓDULOS DO SISTEMA

3.1. Conforme o plano contratado no Anexo I, a Plataforma disponibilizará os seguintes módulos, funcionalidades e benefício de equipamento:

I – Suporte a condomínios verticais e horizontais (configuração flexível de Bloco/Apartamento, Torre/Unidade, Quadra/Lote, Rua/Casa ou nomenclatura personalizada);

II – Cadastro, edição, aprovação, revogação e exclusão de unidades e moradores pelo síndico, bem como ferramenta de pesquisa dinâmica e importação em lote de planilhas (CSV/XLSX) com disparo de convites de ativação;

III – Registro de chegada de encomendas com suporte a leitura assistida de etiquetas por IA (OCR), pop-up de confirmação visual obrigatória pelo porteiro, alocação em estantes/compartimentos e geração de QR Code de retirada;

IV – Identificação e cadastro básico de entregadores na portaria mediante leitura OCR de CNH/documento ou preenchimento manual, com histórico de entregas consultável pelo síndico;

V – Autocadastro de funcionários da portaria (porteiros) via link/QR Code com coleta de aceite LGPD, login por documento com verificação facial ao vivo e expiração automática de sessão a cada 12 (doze) horas (controle de turno);

VI – Envio de notificações eletrônicas aos moradores (via WhatsApp, E-mail transacional com comprovante PDF e/ou Web Push, conforme disponibilidade técnica e permissões do usuário);

VII – Funcionalidades no aplicativo do morador para acompanhamento de encomendas, apresentação de QR Code de retirada, acionamento do botão de Recusa de Encomenda (compra cancelada ou unidade incorreta) e registro voluntário de Palavra-Chave/PIN para entregas que exijam código junto à transportadora;

VIII – Gestão de encomendas com 'Morador Não Identificado' (por ausência de cadastro ou nome incompleto na etiqueta), permitindo reatribuição e saneamento pelo síndico;

IX – Baixa de entrega mediante leitura de QR Code ou confirmação manual, coleta de assinatura digital na tela, fotografia do pacote/retirada e emissão de comprovante digital auditável em PDF;

X – Módulo opcional 'Modo Portaria Exclusiva (Kiosk Android)' em caráter piloto para dispositivos Android compatíveis e homologados;

XI – Fornecimento, em regime de comodato gratuito vinculado à vigência do contrato, de 01 (um) aparelho celular (smartphone) de propriedade da CONTRATADA para uso exclusivo na portaria, observadas integralmente as regras de guarda, responsabilidade por danos e devolução da Cláusula 7ª-A.

3.2. Somente estarão incluídos os módulos, franquias e limites correspondentes ao plano selecionado pela CONTRATANTE no ato da contratação e descritos no Anexo I.

3.3. Com exceção exclusiva de 01 (um) aparelho celular cedido em regime de comodato na forma da Cláusula 7ª-A, não estão incluídos no preço do software o fornecimento de celulares adicionais, tablets, totens, computadores, câmeras, impressoras, chips de telefonia (SIM card), planos de internet Wi-Fi/dados móveis ou serviços presenciais.

## CLÁUSULA 4ª – CADASTRO, PERÍODO DE TESTE GRATUITO (FREE TRIAL) E IMPLANTAÇÃO

4.1. Ao aderir à Plataforma na página de planos, os dados informados pela CONTRATANTE no formulário eletrônico preenchem automaticamente este contrato e o Anexo I, seguindo para assinatura eletrônica das Partes via plataforma Autentique.

4.2. PERÍODO DE TESTE GRATUITO (1 MÊS GRÁTIS): Salvo disposição diversa na oferta comercial selecionada, a CONTRATANTE fará jus a 1 (um) mês-calendário (30 dias corridos) de teste gratuito a contar da data de criação da conta do condomínio. A implantação inicial assistida e o treinamento presencial são serviços adicionais opcionais, contratados e pagos à parte, nos termos da Cláusula 11ª; a ausência deles não impede o uso da Plataforma.

4.3. Durante o Período de Teste Gratuito, qualquer das Partes poderá encerrar o uso e rescindir o presente instrumento imediatamente, diretamente pelo painel ou por comunicação escrita, sem incidência de multa ou cobrança de mensalidade, permanecendo integralmente obrigatória a devolução do Equipamento em Comodato (caso já entregue à CONTRATANTE), no prazo e sob as penalidades da Cláusula 7ª-A.

4.4. Não havendo manifestação de cancelamento até o término do Período de Teste Gratuito e sendo confirmado o pagamento da primeira mensalidade do plano escolhido, o contrato prosseguirá em plena vigência regular pelo prazo da Cláusula 13ª.

4.5. Considera-se concluída a implantação no momento da liberação das credenciais de acesso da CONTRATANTE à Plataforma.

## CLÁUSULA 5ª – OBRIGAÇÕES DA CONTRATADA

5.1. São obrigações da CONTRATADA:

I – Disponibilizar a Plataforma em ambiente de nuvem conforme o plano contratado;

II – Prestar suporte técnico remoto nos horários e canais definidos na Cláusula 10ª e no Anexo I;

III – Corrigir falhas comprovadas de programação atribuíveis exclusivamente à Plataforma;

IV – Empregar medidas técnicas e administrativas razoáveis de segurança da informação, controle de acesso multi-tenant (isolamento lógico por condomínio) e criptografia em trânsito (HTTPS/TLS);

V – Comunicar à CONTRATANTE eventuais incidentes relevantes de segurança confirmados em sua infraestrutura que afetem Dados Pessoais da CONTRATANTE;

VI – Permitir a exportação dos dados cadastrais e operacionais básicos da CONTRATANTE nos formatos disponibilizados pelo sistema (CSV/PDF);

VII – Manter sigilo sobre os Dados da CONTRATANTE;

VIII – Fornecer em comodato 01 (um) aparelho celular (smartphone) em perfeitas condições de uso na forma da Cláusula 7ª-A, providenciando reparo ou substituição sem custo adicional exclusivamente nos casos de defeito de fabricação ou desgaste natural não atribuível a mau uso.

## CLÁUSULA 6ª – OBRIGAÇÕES E DECLARAÇÕES DA CONTRATANTE

6.1. São obrigações exclusivas da CONTRATANTE:

I – Efetuar pontualmente o pagamento das mensalidades após o período de teste gratuito, bem como eventuais cobranças de serviços adicionais ou reposição de equipamento previstas neste instrumento;

II – Fornecer dados cadastrais reais, exatos e atualizados do condomínio e de seu representante legal;

III – Garantir que possui base legal legítima (nos termos dos arts. 7º e 11 da LGPD) para inserir dados de moradores, importar planilhas cadastrais (CSV/XLSX), disparar convites de ativação, fotografar encomendas/documentos de entregadores e coletar biometria facial de seus porteiros/funcionários;

IV – Afixar aviso visível na portaria física informando a moradores, visitantes, entregadores e funcionários que o condomínio utiliza sistema informatizado de registro de encomendas, captura de imagem documental e autenticação biométrica para fins de segurança operacional e auditoria;

V – Orientar e fiscalizar seus porteiros e prepostos quanto à obrigatoriedade de conferência visual de todas as etiquetas lidas por OCR antes de confirmar o registro no pop-up da Plataforma;

VI – Revogar imediatamente no painel do síndico o acesso de funcionários desligados, ex-moradores ou aparelhos substituídos;

VII – Manter a guarda física segura de todas as encomendas na portaria e conferir presencialmente a identidade do recebedor no ato da entrega;

VIII – Manter livro ou protocolo manual de contingência na portaria para uso imediato em caso de queda de energia elétrica, queda de internet local ou manutenção técnica;

IX – Zelar pela guarda, conservação, uso exclusivo na portaria e devolução integral do Equipamento em Comodato fornecido pela CONTRATADA, ressarcindo prontamente seu valor atual de mercado em caso de mau uso, quebra, avaria, extravio, furto, roubo ou não devolução, nos termos da Cláusula 7ª-A.

6.2. A CONTRATANTE é a única e exclusiva responsável pela veracidade dos dados inseridos por seus síndicos, porteiros e moradores, bem como pelo uso das credenciais vinculadas ao seu condomínio.

## CLÁUSULA 7ª – REGRAS ESPECÍFICAS DE OPERAÇÃO: IA (OCR), PALAVRA-CHAVE, RECUSA, CNH, FACIAL E MODO KIOSK

7.1. CARÁTER AUXILIAR DA INTELIGÊNCIA ARTIFICIAL (OCR DE ETIQUETAS E CNH): A CONTRATANTE declara plena ciência de que os recursos de leitura óptica de caracteres (OCR) de etiquetas e de CNH baseiam-se em modelos probabilísticos de Inteligência Artificial, sujeitos a variações conforme iluminação, foco, reflexo, rasuras ou layout da transportadora. O OCR NÃO substitui a conferência humana: é obrigação estrita do porteiro verificar e confirmar os dados lidos (Bloco/Quadra, Apartamento/Lote, Nome e Documento) no pop-up de confirmação antes de salvar o registro. A CONTRATADA não responde por erros de endereçamento decorrentes de confirmação humana sem conferência.

7.2. PALAVRA-CHAVE DE ENTREGA E ENCOMENDAS DE ALTO VALOR: O campo 'Palavra-Chave de Entrega' disponibilizado no aplicativo do morador para visualização da portaria constitui ferramenta meramente informativa de conveniência interna entre condômino e portaria. A CONTRATADA não participa da entrega física, não valida o conteúdo ou valor de mercadorias e NÃO responderá, sob qualquer título ou fundamento, por extravio, furto, roubo, golpe de falsos entregadores, entrega de pacotes violados ou uso indevido da palavra-chave por funcionários da portaria ou terceiros.

7.3. RECUSA DE ENCOMENDA PELO MORADOR E MORADOR NÃO IDENTIFICADO: O acionamento do botão 'Recusar Encomenda' pelo morador no aplicativo, bem como o registro de pacotes na aba 'Morador Não Identificado', gera apenas sinalização eletrônica interna no painel do condomínio. Cabe exclusivamente à CONTRATANTE realizar a separação física do pacote, a devolução junto à transportadora ou a correta destinação interna, sem qualquer responsabilidade da CONTRATADA por prazos de devolução postal ou disputas comerciais entre morador e loja.

7.4. LOGIN FACIAL DE PORTEIROS E TURNOS DE 12 HORAS: O reconhecimento facial de funcionários da portaria e a expiração automática de sessão a cada 12 (doze) horas visam auxiliar a rastreabilidade de turnos da CONTRATANTE, cabendo ao síndico auditar periodicamente os registros de acesso e orientar sua equipe a não compartilhar terminais abertos.

7.5. MODO PORTARIA EXCLUSIVA (KIOSK ANDROID / MDM – ACESSO PILOTO): O módulo de gerenciamento e trava de dispositivos Android é de ativação opcional e fornecido em caráter piloto ('no estado em que se encontra' / as-is), compatível apenas com aparelhos Android homologados (podendo ser pré-configurado no Equipamento em Comodato fornecido pela CONTRATADA):

a) Caso a CONTRATANTE opte por ativar o Modo Kiosk em aparelhos próprios adicionais, declara ciência de que o provisionamento técnico como Device Owner pode exigir a RESTAURAÇÃO DE FÁBRICA (formatação completa) do aparelho, apagando todos os dados anteriores nele contidos;

b) É obrigação exclusiva da CONTRATANTE realizar backup prévio de quaisquer dados em aparelhos próprios antes da ativação e guardar em local seguro o código de manutenção e recuperação do síndico;

c) A CONTRATADA não responderá por perda de fotos, contatos ou arquivos locais em aparelhos próprios da CONTRATANTE, incompatibilidades de fabricantes, atualizações do sistema operacional Android ou necessidade de formatação física via modo recovery.

## CLÁUSULA 7ª-A – FORNECIMENTO E COMODATO DE APARELHO CELULAR (SMARTPHONE PORTARIA PRIME)

7A.1. INCLUSÃO EM TODOS OS PLANOS E REGIME DE COMODATO: Todos os planos comerciais vigentes do Portaria Prime (PLANO 100 a PLANO 1000) incluem a cessão gratuita, em regime de comodato (arts. 579 a 585 do Código Civil), de 01 (um) aparelho celular (smartphone) de propriedade exclusiva da CONTRATADA, destinado exclusivamente à operação da Plataforma na portaria do condomínio. A cessão não transfere a propriedade do equipamento à CONTRATANTE em nenhuma hipótese.

7A.2. CONDIÇÕES DE ENTREGA, REGISTRO E TERMO DE COMODATO: A entrega física ou envio do smartphone pela CONTRATADA ocorrerá após a assinatura eletrônica deste contrato e validação cadastral da CONTRATANTE, podendo a CONTRATADA condicionar a remessa à confirmação da primeira mensalidade (após o período de teste) ou à assinatura de Termo de Recebimento/Comodato com registro de marca, modelo, número de série/IMEI, acessórios entregues e fotos do estado de conservação. A marca e o modelo do smartphone serão definidos pela CONTRATADA dentre aparelhos compatíveis com a operação da Plataforma.

7A.3. DEVER DE GUARDA, CONSERVAÇÃO E USO EXCLUSIVO: A CONTRATANTE recebe o Equipamento em Comodato na qualidade de fiel depositária/comodatária, obrigando-se a mantê-lo exclusivamente nas dependências da portaria do condomínio e a conservá-lo em perfeito estado de funcionamento e aparência. É expressamente vedado à CONTRATANTE e a seus prepostos: (I) vender, emprestar, alugar, penhorar, doar ou transferir o aparelho a terceiros ou a outro condomínio; (II) remover, fraudar ou desabilitar controles de gerenciamento (Modo Kiosk/MDM), efetuar desbloqueio de bootloader, root, formatação não autorizada ou vincular contas pessoais/Google que bloqueiem o aparelho (FRP); (III) instalar aplicativos pessoais ou não relacionados à operação da portaria.

7A.4. COBRANÇA PELO VALOR ATUAL DE MERCADO EM CASO DE MAU USO, QUEBRA OU SINISTRO: Caso o Equipamento em Comodato sofra qualquer dano decorrente de mau uso, negligência, imprudência, queda, quebra ou trinca de tela, quebra de carcaça ou câmera, contato com líquidos, umidade ou oxidação, sobrecarga elétrica, violação física/técnica, ou ainda em caso de extravio, perda, furto ou roubo nas dependências da CONTRATANTE ou sob sua guarda, a CONTRATANTE obriga-se a indenizar a CONTRATADA pelo VALOR ATUAL DE MERCADO DO APARELHO NOVO vigente na data do evento ou da cobrança, correspondente à mesma marca e modelo fornecido (ou modelo equivalente/sucessor de especificações técnicas semelhantes disponível no varejo nacional, caso o modelo original tenha sido descontinuado), apurado mediante nota fiscal de reposição ou média de até 3 (três) cotações em revendedores oficiais.

7A.5. REPARO PARCIAL E PRAZO DE PAGAMENTO: A critério exclusivo da CONTRATADA, quando o dano por mau uso for tecnicamente reparável sem perda da integridade do aparelho, poderá ser cobrado o valor integral do orçamento de reparo em assistência técnica autorizada em vez do valor de um aparelho novo. O valor devido (reposição pelo valor atual de mercado ou reparo autorizado) será cobrado via link de pagamento (Asaas – PIX, boleto ou cartão) com vencimento em até 10 (dez) dias corridos, incidindo, em caso de atraso, multa moratória de 2%, juros de 1% ao mês pro rata die e correção pelo IPCA. O fornecimento de aparelho substituto pela CONTRATADA fica condicionado à quitação integral da cobrança.

7A.6. DEFEITO DE FABRICAÇÃO E DESGASTE NATURAL: Eventuais vícios ocultos, defeitos exclusivamente de fabricação ou desgaste natural da bateria/componentes não decorrentes de queda, impacto, mau uso, umidade ou violação técnica serão reparados ou substituídos pela CONTRATADA sem cobrança do valor do aparelho, mediante devolução prévia do equipamento defeituoso para laudo técnico.

7A.7. DEVOLUÇÃO OBRIGATÓRIA NA RESCISÃO, CANCELAMENTO OU INADIMPLÊNCIA: Em caso de cancelamento ou rescisão contratual por qualquer motivo (inclusive durante o Período de Teste Gratuito, caso o aparelho já tenha sido entregue) ou inadimplência superior a 30 (trinta) dias, a CONTRATANTE deverá devolver o Equipamento em Comodato e todos os acessórios fornecidos em perfeito estado de funcionamento, livre de senhas/contas bloqueadas e sem avarias de mau uso, no prazo máximo de 10 (dez) dias corridos a contar do encerramento ou da notificação de devolução. Os custos de envio/postagem segura com rastreamento correm por conta da CONTRATANTE, salvo se a rescisão decorrer de culpa exclusiva da CONTRATADA.

7A.8. PENALIDADES POR NÃO DEVOLUÇÃO E BLOQUEIO REMOTO: Decorrido o prazo da Cláusula 7A.7 sem a devolução integral do aparelho — ou sendo devolvido com quebra, dano por mau uso ou bloqueado com senha/conta pessoal —, fica a CONTRATADA expressamente autorizada a: (I) executar o bloqueio remoto do equipamento via sistema MDM/Kiosk; (II) emitir cobrança imediata do valor atual de mercado do aparelho novo (Cláusula 7A.4) acrescido de multa contratual de 10% (dez por cento), constituindo dívida líquida, certa e exigível nos termos da Cláusula 21.2 (Título Executivo Extrajudicial); e (III) adotar todas as medidas judiciais cíveis e criminais cabíveis, inclusive lavratura de boletim de ocorrência por apropriação indébita (art. 168 do Código Penal).

7A.9. CONECTIVIDADE E EQUIPAMENTOS ADICIONAIS: O fornecimento de rede Wi-Fi, chip de telefonia (SIM card), pacote de dados móveis e eventuais celulares ou tablets adicionais para portarias secundárias é de responsabilidade exclusiva da CONTRATANTE.

## CLÁUSULA 8ª – LICENÇA DE USO E PROPRIEDADE INTELECTUAL

8.1. A licença de uso é concedida exclusivamente para a operação interna do condomínio identificado no preâmbulo e no Anexo I, sendo expressamente vedado à CONTRATANTE: (I) sublicenciar, ceder, alugar ou compartilhar o acesso com outros condomínios ou empresas; (II) copiar, modificar, criar obras derivadas ou explorar comercialmente a Plataforma; (III) realizar engenharia reversa, descompilação, scraping ou testes de intrusão não autorizados.

8.2. Todos os direitos autorais, marcas, layout, banco de dados estrutural, fluxos operacionais e código-fonte do Portaria Prime pertencem única e exclusivamente à CONTRATADA (Lei nº 9.609/1998).

## CLÁUSULA 9ª – DISPONIBILIDADE, MENSAGERIA DE TERCEIROS E MANUTENÇÃO

9.1. A Plataforma buscará atingir índice médio de disponibilidade mensal (SLA) de 99,0% (noventa e nove por cento), desconsideradas as janelas de manutenção e fatores externos.

9.2. EXCLUDENTES DE INDISPONIBILIDADE: Não configuram falha ou indisponibilidade imputável à CONTRATADA: (I) manutenções programadas ou emergenciais de segurança; (II) falhas de conexão de internet, Wi-Fi, rede móvel ou energia elétrica da CONTRATANTE ou dos moradores; (III) instabilidades em provedores externos de nuvem, DNS (Cloudflare), hospedagem (Vercel), banco de dados (Supabase) ou inteligência artificial; (IV) caso fortuito, força maior ou ataques DDoS.

9.3. ISENÇÃO SOBRE WHATSAPP, E-MAIL E WEB PUSH: O envio e recebimento de mensagens via WhatsApp, E-mail e notificações Push dependem de serviços de terceiros (Meta Platforms/WhatsApp, operadoras telefônicas, provedores de e-mail, Google FCM e Apple APNs) e de configurações nos celulares dos destinatários. A CONTRATADA NÃO garante entrega instantânea de mensagens externas e NÃO se responsabiliza por atrasos, filtros de caixa de spam, desativação de notificações pelo morador, mudanças de política da Meta ou bloqueio/banimento de números de WhatsApp utilizados para envios em massa ou convites de planilhas.

## CLÁUSULA 10ª – SUPORTE TÉCNICO

10.1. O suporte técnico será prestado remotamente por e-mail (avisos@portariaprime.com.br) e WhatsApp comercial oficial, de segunda a sexta-feira, das 09h00 às 18h00 (horário de Brasília), exceto feriados nacionais.

10.2. Os prazos estimados para primeira resposta em horário comercial são: (I) Incidente Crítico (sistema totalmente inacessível): até 4 horas úteis; (II) Incidente Alto: até 1 dia útil; (III) Dúvidas e Solicitações Comuns: até 3 dias úteis.

## CLÁUSULA 11ª – PREÇOS POR FAIXA DE UNIDADES, SERVIÇOS ADICIONAIS, FATURAMENTO E PAGAMENTO

11.1. Após o término do Período de Teste Gratuito previsto na Cláusula 4.2, pela licença de uso e pelos serviços objeto deste contrato, a CONTRATANTE pagará à CONTRATADA a mensalidade da faixa de unidades contratada, especificada no Quadro Resumo do Anexo I.

11.2. FAIXAS DE UNIDADES: o preço é definido pelo número de unidades ativas cadastradas na Plataforma, conforme a tabela de referência do Anexo I (PLANO 100 a PLANO 1000). Todas as faixas incluem o sistema completo descrito na Cláusula 3ª e o comodato de 01 (um) aparelho celular nos termos da Cláusula 7ª-A; as franquias mensais de leitura de etiquetas (OCR) e de avisos por WhatsApp e o número de portarias são proporcionais à faixa. Condomínios com mais de 1.000 (mil) unidades são atendidos sob orçamento, mediante proposta comercial específica.

11.3. O custo por unidade indicado no Anexo I é apenas referência, calculado no limite superior da faixa. A mensalidade é o valor fixo da faixa, independentemente do número exato de unidades dentro dela.

11.4. REENQUADRAMENTO: se o número de unidades ativas ultrapassar o limite superior da faixa contratada, a Plataforma continuará permitindo o cadastro e a CONTRATANTE será notificada por e-mail e pelo painel. A faixa correspondente passará a valer a partir do ciclo de cobrança seguinte, sem cobrança retroativa e sem alteração de cobranças já emitidas. Durante o Período de Teste Gratuito, o reenquadramento é imediato e sem cobrança. A redução de faixa pode ser solicitada pela CONTRATANTE no painel de assinatura e vale a partir do ciclo seguinte, desde que as unidades ativas caibam na nova faixa.

11.5. CICLOS: a mensalidade pode ser paga por ciclo mensal, trimestral (desconto de 5% sobre três mensalidades) ou anual (desconto de 15% sobre doze mensalidades), sempre de uma vez no início do ciclo, por link de pagamento, sem débito automático.

11.6. SERVIÇOS ADICIONAIS OPCIONAIS: (I) Implantação inicial assistida — R$ 250,00 (duzentos e cinquenta reais), pagamento único; (II) Treinamento presencial — R$ 250,00 (duzentos e cinquenta reais), pagamento único. Esses serviços são contratados apenas por escolha expressa da CONTRATANTE, cobrados em pedido separado, não recorrente e independente da mensalidade e do Período de Teste Gratuito, e constam como contratados ou não contratados no Anexo I. (III) Personalização do sistema, integrações externas e migração de dados são prestados sob orçamento, mediante proposta específica aceita por escrito.

11.7. Os pagamentos serão processados por plataforma parceira de pagamento indicada no painel financeiro do condomínio (atualmente Asaas, por PIX ou cartão de crédito), ou outro meio oficial disponibilizado pela CONTRATADA.

11.8. A mensalidade é devida pela disponibilização da Plataforma no ciclo contratado, independentemente do volume efetivo de encomendas registradas pela CONTRATANTE no período.

11.9. O atraso no pagamento sujeitará o valor devido à incidência automática de multa moratória de 2% (dois por cento), juros de mora de 1% (um por cento) ao mês calculados pro rata die e atualização monetária pelo IPCA.

11.10. Os valores das faixas serão reajustados anualmente, ou na menor periodicidade permitida em lei, pela variação positiva do IPCA (IBGE) acumulada no período, ou outro índice oficial que venha a substituí-lo.

11.11. Todos os planos incluem o comodato gratuito de 01 (um) aparelho celular corporativo da CONTRATADA, sujeito integralmente à Cláusula 7ª-A (incluindo cobrança pelo valor atual de mercado em caso de quebra, mau uso, sinistro ou não devolução). Equipamentos adicionais, tablets, chips de telefonia e internet são de responsabilidade da CONTRATANTE. O Modo Portaria Exclusiva (Kiosk Android) é opcional e fornecido em acesso piloto.

## CLÁUSULA 12ª – INADIMPLEMENTO E SUSPENSÃO DE ACESSO

12.1. Verificado o atraso no pagamento após o vencimento, a CONTRATADA enviará aviso eletrônico de cobrança à CONTRATANTE.

12.2. Persistindo a inadimplência por prazo superior a 15 (quinze) dias corridos após o vencimento, a CONTRATADA poderá suspender preventivamente o registro de novas encomendas e o acesso operacional à Plataforma, mantendo preservados os dados históricos e a possibilidade de exportação pelo prazo contratual. Ultrapassados 30 (trinta) dias de inadimplência, a CONTRATADA poderá rescindir o contrato e exigir a imediata devolução do Equipamento em Comodato na forma das Cláusulas 7A.7 e 7A.8.

12.3. A reativação do acesso ocorrerá em até 24 (vinte e quatro) horas úteis após a confirmação da quitação integral dos valores em aberto.

## CLÁUSULA 13ª – VIGÊNCIA, RENOVAÇÃO E RESCISÃO

13.1. O presente contrato entra em vigor na data de sua assinatura/aceite eletrônico e vigorará pelo prazo inicial de 12 (doze) meses (computado o período inicial de teste), renovando-se automaticamente por períodos sucessivos ou por prazo indeterminado, salvo manifestação contrária de qualquer das Partes com antecedência mínima de 30 (trinta) dias.

13.2. RESCISÃO SEM ÔNUS NO PERÍODO DE TESTE: Durante os primeiros 30 (trinta) dias de teste gratuito, qualquer das Partes poderá rescindir o contrato imediatamente e sem qualquer multa ou encargo de mensalidade, permanecendo obrigatória a devolução do Equipamento em Comodato caso já tenha sido entregue (Cláusula 7A.7).

13.3. RESCISÃO APÓS O PERÍODO DE TESTE: Após a confirmação do plano pago, qualquer das Partes poderá rescindir o presente contrato mediante aviso prévio escrito com antecedência mínima de 30 (trinta) dias, quitando-se proporcionalmente os serviços disponibilizados até a data do encerramento e devolvendo-se o Equipamento em Comodato no prazo da Cláusula 7A.7.

13.4. O contrato poderá ser rescindido de pleno direito e imediatamente, independentemente de aviso prévio, em caso de: (I) inadimplemento superior a 30 (trinta) dias; (II) uso ilícito, fraudulento, violação de propriedade intelectual da Plataforma ou violação grave das regras de uso do Equipamento em Comodato; (III) insolvência, falência ou encerramento das atividades de qualquer das Partes.

## CLÁUSULA 14ª – EXPORTAÇÃO DE DADOS E ENCERRAMENTO DA CONTA

14.1. Encerrado o contrato por qualquer motivo, a CONTRATANTE disporá do prazo de 30 (trinta) dias corridos para baixar e exportar diretamente pelo painel (ou solicitar ao suporte) seus relatórios de unidades, moradores e histórico de encomendas em formato CSV ou PDF.

14.2. Decorrido o prazo de 30 (trinta) dias do encerramento sem obrigação legal de retenção, a CONTRATADA fica autorizada a excluir definitivamente de seus servidores de produção os dados, imagens e registros operacionais da CONTRATANTE, ressalvada a guarda dos registros de aceite contratual, termos de comodato, logs de auditoria jurídica e notas fiscais para exercício regular de direitos em processos judiciais ou administrativos (art. 16, I da LGPD).

## CLÁUSULA 15ª – PROTEÇÃO DE DADOS PESSOAIS (LGPD – LEI Nº 13.709/2018)

15.1. PAPÉIS DAS PARTES: No âmbito do tratamento de Dados Pessoais de moradores, condôminos, porteiros, funcionários, prestadores e entregadores inseridos na Plataforma, a CONTRATANTE figura como CONTROLADORA DE DADOS (art. 5º, VI da LGPD), a quem compete as decisões referentes ao tratamento e a relação direta com os titulares no condomínio, e a CONTRATADA figura estritamente como OPERADORA DE DADOS (art. 5º, VII da LGPD), realizando o processamento técnico segundo as configurações e comandos da CONTRATANTE.

15.2. AUTORIZAÇÃO EXPRESSA PARA DADOS OPERACIONAIS, DOCUMENTOS E BIOMETRIA: A CONTRATANTE autoriza e instrui expressamente a CONTRATADA a tratar, em nome do condomínio, as categorias de dados detalhadas no Anexo II, incluindo: (a) dados cadastrais de unidades e moradores; (b) fotografias de encomendas, etiquetas e assinaturas de retirada; (c) dados e imagens de CNH/documentos de entregadores coletados na portaria; e (d) dados biométricos faciais e documentos de funcionários da portaria para autenticação de turno e prevenção à fraude (art. 11, II, 'a' e 'g' da LGPD).

15.3. RESPONSABILIDADE DO CONTROLADOR E DIREITO DE REGRESSO: Compete exclusivamente à CONTRATANTE garantir a transparência perante os titulares em seu condomínio, atender requerimentos de moradores/entregadores/funcionários na condição de Controladora e abster-se de inserir dados ilícitos. Caso a CONTRATADA venha a ser demandada judicial ou administrativamente (inclusive perante a ANPD, Procon ou Justiça Comum/Trabalhista) por ato atribuível à coleta, importação de planilhas, ausência de aviso local na portaria ou instrução da CONTRATANTE, esta obriga-se a requerer a imediata exclusão da CONTRATADA da lide e a ressarcir integralmente, em sede de regresso, todas as condenações, multas, custas e honorários advocatícios despendidos pela CONTRATADA.

15.4. DEVERES DA OPERADORA: A CONTRATADA compromete-se a tratar os Dados Pessoais exclusivamente para as finalidades contratuais do Portaria Prime, não comercializar dados de moradores ou entregadores com terceiros, manter controles lógicos de isolamento entre condomínios (Row-Level Security) e notificar a CONTRATANTE em até 48 (quarenta e oito) horas úteis após a confirmação de qualquer incidente de segurança relevante ocorrido em sua própria infraestrutura.

## CLÁUSULA 16ª – SUBOPERADORES E INFRAESTRUTURA EM NUVEM

16.1. A CONTRATANTE autoriza a utilização, pela CONTRATADA, de suboperadores de tecnologia de primeira linha necessários à execução do SaaS, incluindo provedores de banco de dados e storage em nuvem (Supabase/AWS), rede de entrega e segurança (Cloudflare/Vercel), processamento de OCR por Inteligência Artificial (Google Gemini API), envio de e-mails transacionais (Resend), assinatura digital (Autentique) e processamento de pagamentos (Asaas e InfinitePay), inclusive quando envolverem servidores situados no exterior sob padrões internacionais de segurança (art. 33 da LGPD).

## CLÁUSULA 17ª – SEGURANÇA DA INFORMAÇÃO E AUDITORIA

17.1. A Plataforma registra trilhas de auditoria contendo identificadores de sessão, data/hora (timestamps), endereço IP e ações críticas realizadas pelos usuários.

17.2. A guarda e o sigilo das senhas de acesso, códigos de recuperação do Modo Kiosk e links de convite gerados pelo síndico são de responsabilidade exclusiva da CONTRATANTE.

## CLÁUSULA 18ª – CONFIDENCIALIDADE

18.1. As Partes obrigam-se a manter em absoluto sigilo todas as informações confidenciais, listas de moradores, dados operacionais e condições comerciais a que tiverem acesso em virtude deste contrato, durante sua vigência e pelo prazo de 5 (cinco) anos após a sua extinção.

## CLÁUSULA 19ª – LIMITAÇÃO DE RESPONSABILIDADE CIVIL E ISENÇÕES

19.1. ISENÇÃO DE DANOS INDIRETOS E OPERACIONAIS: A CONTRATADA NÃO responderá, em nenhuma hipótese, por: (I) lucros cessantes, danos indiretos, danos emergentes reflexos ou danos morais entre moradores, entregadores e condomínio; (II) furto, roubo, extravio, avaria, deterioração de perecíveis ou troca de encomendas físicas na portaria; (III) entregas realizadas mediante fraude de terceiros, uso indevido de Palavra-Chave/PIN ou falha de conferência humana do porteiro sobre dados lidos por OCR; (IV) perda de dados locais decorrente de formatação/provisionamento de aparelhos próprios da CONTRATANTE no Modo Portaria Exclusiva (Kiosk Android); (V) bloqueios ou atrasos de mensagens no WhatsApp/Meta ou provedores externos.

19.2. TETO GLOBAL DE INDENIZAÇÃO (CAP DE RESPONSABILIDADE): Em qualquer hipótese de responsabilidade civil ou contratual comprovadamente imputável por culpa exclusiva e direta da CONTRATADA, o valor total e acumulado de eventual indenização devida à CONTRATANTE ficará estritamente limitado ao montante total efetivamente pago pela CONTRATANTE à CONTRATADA a título de mensalidades nos 6 (seis) meses imediatamente anteriores ao evento danoso (ou ao limite máximo global de R$ 500,00 caso o evento ocorra durante o Período de Teste Gratuito ou no primeiro mês de vigência).

19.3. As Partes reconhecem que os preços acessíveis das mensalidades do software foram calculados com base na alocação de riscos e no limite de responsabilidade estabelecidos nesta Cláusula, nos termos do art. 421-A do Código Civil (Lei da Liberdade Econômica).

## CLÁUSULA 20ª – COMUNICAÇÕES E NOTIFICAÇÕES JURÍDICAS

20.1. Todas as comunicações, avisos técnicos, faturas, cobranças de reposição de equipamento e notificações entre as Partes serão considerados plenamente válidos quando encaminhados aos endereços de e-mail e números de WhatsApp cadastrados no preâmbulo deste contrato e no Anexo I.

## CLÁUSULA 21ª – ASSINATURA ELETRÔNICA VIA AUTENTIQUE, TÍTULO EXECUTIVO E RESPONSABILIDADE SOLIDÁRIA

21.1. VALIDADE DA ASSINATURA ELETRÔNICA (AUTENTIQUE E CLICKWRAP): As Partes celebram o presente contrato por meio eletrônico, mediante assinatura digital/eletrônica processada pela plataforma Autentique (https://autentique.com.br) e/ou aceite eletrônico autenticado na Plataforma Portaria Prime, reconhecendo sua plena validade jurídica, autoria, integridade e eficácia probatória, nos termos do art. 10, § 2º da Medida Provisória nº 2.200-2/2001 e da Lei nº 14.063/2020.

21.2. TÍTULO EXECUTIVO EXTRAJUDICIAL SEM TESTEMUNHAS (ART. 784, § 4º DO CPC): Nos termos do art. 784, § 4º do Código de Processo Civil (incluído pela Lei nº 14.620/2023), o presente contrato assinado eletronicamente constitui Título Executivo Extrajudicial líquido, certo e exigível — abrangendo mensalidades, serviços adicionais e indenizações por danos ou não devolução do Equipamento em Comodato —, sendo expressamente dispensada a assinatura de testemunhas quando sua integridade for atestada pelo provedor de assinatura eletrônica (Autentique / Hash SHA-256).

21.3. DECLARAÇÃO DE PODERES E RESPONSABILIDADE PESSOAL SOLIDÁRIA: A pessoa física que preenche o cadastro e assina eletronicamente este instrumento em nome da CONTRATANTE declara, sob as penas da lei civil e criminal, ser o síndico eleito, administrador legal ou procurador com poderes bastantes para obrigar o Condomínio. Caso se verifique posteriormente que o signatário atuou sem poderes regulares de representação ou sem aprovação interna exigida pela convenção condominial, o signatário pessoa física responderá pessoal e solidariamente por todas as obrigações financeiras, contratuais e de comodato assumidas neste instrumento.

## CLÁUSULA 22ª – CASO FORTUITO E FORÇA MAIOR

22.1. Nenhuma das Partes será responsabilizada pelo descumprimento de obrigações decorrente de caso fortuito ou força maior (art. 393 do Código Civil), tais como panes gerais da rede mundial de computadores, cortes de cabos submarinos, apagões elétricos, pandemias ou determinações estatais.

## CLÁUSULA 23ª – DISPOSIÇÕES GERAIS

23.1. Este contrato não estabelece qualquer vínculo societário, associativo, de franquia ou trabalhista/empregatício entre a CONTRATADA e os empregados, porteiros ou prestadores da CONTRATANTE.

23.2. A tolerância de uma Parte quanto a eventual atraso ou descumprimento da outra não importará em novação ou renúncia de direitos.

23.3. Se qualquer disposição deste contrato for considerada nula ou inexequível, as demais cláusulas permanecerão em pleno vigor.

23.4. Integram este contrato, como partes indissociáveis, o Anexo I (Quadro Comercial, Plano, Comodato e SLA) e o Anexo II (Acordo de Tratamento de Dados Pessoais – DPA).

## CLÁUSULA 24ª – FORO DE ELEIÇÃO

24.1. Fica eleito o Foro Central da Comarca da Capital do Estado de São Paulo/SP para dirimir quaisquer dúvidas ou litígios oriundos deste contrato, com renúncia expressa a qualquer outro, por mais privilegiado que seja.

E, por estarem assim justas e contratadas, as Partes firmam eletronicamente o presente instrumento em via digital certificada pela plataforma Autentique, com registro de IP, carimbo de tempo (timestamp) e hash criptográfico SHA-256.

São Paulo/SP, {{DATA_EXTENSO_CONTRATO}}.

**CONTRATADA:**

59.760.458 MARCO ANTONIO BOGGIAN

CNPJ: 59.760.458/0001-91

Representante: Marco Antonio Boggian

E-mail: avisos@portariaprime.com.br

[Assinado Eletronicamente via Autentique]

**CONTRATANTE:**

{{CONDOMINIO_NOME}}

CNPJ/CPF: {{CONDOMINIO_CNPJ}}

Representante Legal: {{SINDICO_NOME}}

CPF: {{SINDICO_CPF}} | E-mail: {{SINDICO_EMAIL}}

[Assinado Eletronicamente via Autentique]

Dispensa legal de testemunhas conforme Art. 784, § 4º do Código de Processo Civil (Lei nº 14.620/2023) — Integridade e autoria certificadas eletronicamente via Autentique (ID do Documento: {{AUTENTIQUE_DOCUMENT_ID}} | Hash SHA-256: {{CONTRACT_SHA256_HASH}}).

## ANEXO I – QUADRO RESUMO COMERCIAL, ESCOPO DO PLANO, COMODATO E SLA

- Plataforma Licenciada: Portaria Prime (https://portariaprime.com.br)

- Condomínio Contratante: {{CONDOMINIO_NOME}} (CNPJ/CPF: {{CONDOMINIO_CNPJ}})

- Endereço do Empreendimento: {{CONDOMINIO_ENDERECO}}

- Responsável / Síndico(a): {{SINDICO_NOME}} (CPF: {{SINDICO_CPF}} | E-mail: {{SINDICO_EMAIL}} | WhatsApp: {{SINDICO_TELEFONE}})

- Plano Escolhido: {{PLANO_NOME}}

- Faixa de Unidades: {{PLANO_FAIXA_UNIDADES}}

- Limite do Plano: {{PLANO_LIMITE_DESCRICAO}} (e teto técnico de até 20 dispositivos ativos no módulo Kiosk)

- Valor da Mensalidade: R$ {{PLANO_VALOR_MENSAL}} ({{PLANO_VALOR_EXTENSO}})

- Custo de Referência por Unidade: {{PLANO_CUSTO_UNIDADE_DESCRICAO}} (calculado no limite superior da faixa)

- Equipamento Incluso (Comodato Gratuito): 01 (um) aparelho celular (smartphone) de propriedade da CONTRATADA (Portaria Prime), cedido em regime de comodato para uso exclusivo na portaria durante a vigência do plano (Cláusula 7ª-A). Em caso de mau uso, queda, quebra, dano por líquido, extravio, furto, roubo ou não devolução, será cobrado o valor atual de mercado de um aparelho novo igual ou equivalente.

- Identificação do Aparelho (preenchida na entrega / Termo de Comodato): Marca/Modelo: {{EQUIPAMENTO_MODELO}} | IMEI / Série: {{EQUIPAMENTO_IMEI}} | Acessórios: {{EQUIPAMENTO_ACESSORIOS}}

- Implantação Inicial (serviço adicional opcional): {{TAXA_IMPLANTACAO_DESCRICAO}}

- Treinamento Presencial (serviço adicional opcional): {{TREINAMENTO_PRESENCIAL_DESCRICAO}}

- Período de Teste Gratuito (Free Trial): 30 (trinta) dias corridos gratuitos — Início em {{DATA_INICIO_TRIAL}} e término em {{DATA_FIM_TRIAL}}

- Vencimento das Mensalidades (pós-teste): Dia {{DIA_VENCIMENTO}} de cada mês do ciclo contratado, por link de pagamento (PIX ou cartão)

- Módulos Incluídos no Plano: Cadastro vertical/horizontal de unidades e moradores; importação de planilhas CSV/XLSX; recebimento de encomendas com OCR de etiquetas por IA e pop-up de confirmação; cadastro de entregadores com OCR de CNH; login de porteiros com verificação facial (turno de 12h); notificações a moradores; baixa por QR Code com assinatura digital, foto e comprovante PDF; palavra-chave de entrega; recusa pelo morador; gestão de morador não identificado; comodato de 01 (um) smartphone corporativo Portaria Prime (Cláusula 7ª-A); e acesso opcional ao Modo Portaria Exclusiva (Kiosk Android em acesso piloto).

- Canais e Horário de Suporte: E-mail (avisos@portariaprime.com.br) e WhatsApp comercial oficial, de segunda a sexta-feira, das 09h às 18h (exceto feriados nacionais).

- SLA de Primeira Resposta: Incidente crítico: até 4h úteis | Incidente alto: até 1 dia útil | Solicitação comum: até 3 dias úteis.

- Disponibilidade-Alvo: 99,0% ao mês, observadas as exclusões da Cláusula 9ª.

- Serviços Adicionais (opcionais): Implantação inicial — R$ 250,00 (pagamento único); Treinamento presencial — R$ 250,00 (pagamento único); Personalização do sistema, Integrações externas e Migração de dados — sob orçamento.

| Plano | Faixa de unidades | Mensalidade | Custo ref. unidade/mês |
| --- | --- | --- | --- |
| PLANO 100 | 1 a 100 | R$ 149,90 | R$ 1,50 |
| PLANO 200 | 101 a 200 | R$ 199,90 | R$ 1,00 |
| PLANO 300 | 201 a 300 | R$ 249,90 | R$ 0,83 |
| PLANO 400 | 301 a 400 | R$ 299,90 | R$ 0,75 |
| PLANO 500 | 401 a 500 | R$ 349,90 | R$ 0,70 |
| PLANO 600 | 501 a 600 | R$ 399,90 | R$ 0,67 |
| PLANO 700 | 601 a 700 | R$ 449,90 | R$ 0,64 |
| PLANO 800 | 701 a 800 | R$ 499,90 | R$ 0,62 |
| PLANO 900 | 801 a 900 | R$ 549,90 | R$ 0,61 |
| PLANO 1000 | 901 a 1.000 | R$ 599,90 | R$ 0,60 |
| Acima de 1.000 unidades | — | Sob orçamento | — |

## ANEXO II – ACORDO DE TRATAMENTO DE DADOS PESSOAIS (DPA – LGPD)

- Controladora dos Dados: CONTRATANTE ({{CONDOMINIO_NOME}}), quanto aos dados de moradores, unidades, porteiros, funcionários, prestadores e entregadores vinculados ao condomínio.

- Operadora dos Dados: CONTRATADA (59.760.458 MARCO ANTONIO BOGGIAN – Portaria Prime), quanto ao processamento tecnológico realizado em nome da CONTRATANTE.

- Categorias de Titulares: Moradores, condôminos, síndicos, administradores, porteiros, funcionários da portaria e entregadores de encomendas.

- Categorias de Dados Tratados (Autorizados pela Controladora): (1) Dados cadastrais: nome completo, bloco/quadra/rua, apartamento/lote/casa, telefone/WhatsApp e e-mail; (2) Dados de encomendas: fotos da embalagem e etiqueta, transportadora, código de rastreio, palavra-chave de recebimento, assinatura digital em tela e comprovante de retirada; (3) Dados de entregadores: nome, CPF, número e foto da CNH/documento lidos por OCR na portaria e histórico de entregas no condomínio; (4) Dados de porteiros/funcionários: nome, documento, foto e biometria facial para autenticação de turno de 12h e logs de auditoria.

- Bases Legais Aplicáveis (definidas pela Controladora): Execução de contrato e procedimentos preliminares (art. 7º, V da LGPD), legítimo interesse do condomínio e dos moradores na recepção segura de encomendas (art. 7º, IX da LGPD), cumprimento de obrigação legal/auditoria e, quanto à biometria facial de porteiros e documentos de acesso, prevenção à fraude e segurança do titular e do condomínio (art. 11, II, 'a' e 'g' da LGPD).

- Prazo de Retenção e Descarte: Durante a vigência contratual e por até 30 (trinta) dias após o encerramento para exportação pela CONTRATANTE, sendo eliminados após esse prazo, salvo dever legal de guarda ou exercício regular de direitos (art. 16 da LGPD).

- Suboperadores Autorizados: Supabase Inc. / AWS (Banco de dados e Storage criptografado), Vercel Inc. e Cloudflare Inc. (Hospedagem e segurança de borda), Google LLC (API Gemini Vision para OCR estrito sem treinamento público), Resend Inc. (E-mails transacionais), Autentique LTDA (Assinatura eletrônica de contratos), Asaas Gestão Financeira e InfinitePay / CloudWalk (Processamento de pagamentos).

- Canais de Privacidade (Encarregado / DPO): Pela CONTRATADA: avisos@portariaprime.com.br | Pela CONTRATANTE: {{SINDICO_EMAIL}}.
$ctr$, '',
    'Contrato oficial do Portaria Prime (versão 1.2). Todos os planos (PLANO 100 a PLANO 1000) incluem 01 (um) aparelho celular da Portaria Prime em comodato para uso exclusivo na portaria (Cláusula 7ª-A), com devolução no encerramento e cobrança pelo valor atual de mercado em caso de mau uso, quebra, sinistro ou não devolução. Mantém os preços por faixa de unidades, o reenquadramento no ciclo seguinte e os serviços adicionais opcionais da versão 1.1. Contratos assinados em versões anteriores mantêm as condições pactuadas.',
    'Nova Cláusula 7ª-A (comodato de 01 smartphone em todas as faixas, cobrança pelo valor atual de mercado em mau uso, sinistro ou não devolução), coerência nas cláusulas 1ª a 21ª e Anexo I. Sem efeito sobre contratos já assinados.',
    false, app.now(), app.now(), app.now());
  perform app.audit(null, 'legal.document_published', 'legal_document', (select id::text from public.legal_documents where kind = 'contrato_saas' and version = '1.2'),
    jsonb_build_object('kind', 'contrato_saas', 'version', '1.2', 'via', 'migration 20261216000300'));
end $mig$;
