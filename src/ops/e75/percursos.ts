/**
 * X6 · três percursos guiados por segmento, um por papel. Só parametriza telas que já existem na demonstração,
 * com os mesmos dados fictícios. Nenhum percurso grava, contrata ou promete função.
 */
export type Role = 'admin' | 'porteiro' | 'morador';
export interface Step { to: string; do: string; see: string }
export interface Tour { role: Role; who: string; title: string; steps: Step[] }
export interface Segment { key: string; name: string; tours: Tour[] }

const a = (key: string, act: string, see: string): Step => ({ to: `areas?a=${key}`, do: act, see });
const p = (page: string, act: string, see: string): Step => ({ to: page, do: act, see });

export const SEGMENTS: Segment[] = [
  { key: 'residencial_vertical', name: 'Residencial vertical', tours: [
    { role: 'admin', who: 'Síndico', title: 'Do indicador à pendência', steps: [p('painel', 'Abra o painel.', 'Volumes do dia e o que está parado.'), a('agenda', 'Veja as reservas.', 'Salão disputado: um confirmado, outro na fila.'), a('contestacoes', 'Abra as contestações.', 'Encomenda contestada com situação e resposta.')] },
    { role: 'porteiro', who: 'Porteiro', title: 'Receber, atender e passar o turno', steps: [p('portaria', 'Abra o atendimento.', 'Receber e entregar em destaque, com a fila abaixo.'), a('entradas', 'Atenda uma visita.', 'Pedido aguardando a resposta do morador.'), a('plantao', 'Passe o plantão.', 'Pendências com responsável e prazo.')] },
    { role: 'morador', who: 'Morador', title: 'Autorizar, retirar e contestar', steps: [p('inicio', 'Abra o início.', 'Encomendas liberadas com o QR de retirada.'), a('autorizar-visitas', 'Responda a visita.', 'Aprovar ou recusar, com prazo.'), a('contestacoes', 'Conteste uma encomenda.', 'Pedido com protocolo e resposta da portaria.')] }] },
  { key: 'casas_loteamentos', name: 'Casas e loteamentos', tours: [
    { role: 'admin', who: 'Síndico', title: 'Guaritas, ruas e rondas', steps: [a('setores', 'Escolha uma casa e um posto.', 'A guarita certa para aquele destino.'), a('rondas', 'Veja a ronda.', 'Pontos, janela e responsável.'), a('manutencao', 'Abra a manutenção.', 'Portão com chamado e orçamentos.')] },
    { role: 'porteiro', who: 'Porteiro da guarita', title: 'Entrada por uma guarita, saída por outra', steps: [a('setores', 'Confira o encaminhamento.', 'Exceção de trajeto com motivo e prazo.'), a('entradas', 'Registre a entrada.', 'Prestador recorrente com dias e horário.'), a('rondas', 'Continue a ronda.', 'Pontos que faltam conferir.')] },
    { role: 'morador', who: 'Morador da casa', title: 'Obra e prestadores da minha casa', steps: [a('autorizar-visitas', 'Cadastre o prestador.', 'Dias, horário e validade.'), a('agenda', 'Reserve a obra.', 'Horário permitido e recurso ocupado.'), a('meus-pedidos', 'Acompanhe um pedido.', 'Resposta pública e situação.')] }] },
  { key: 'comercial', name: 'Comercial', tours: [
    { role: 'admin', who: 'Administração do prédio', title: 'Empresas, crachás e fornecedores', steps: [a('empresas', 'Abra as empresas.', 'Salas, responsáveis e crachás ativos.'), a('manutencao', 'Veja os fornecedores.', 'Ordem de serviço com dois orçamentos.'), a('documentos', 'Publique uma regra.', 'Versão, leitura e aceite separados.')] },
    { role: 'porteiro', who: 'Recepção do prédio', title: 'Visita à empresa e crachá devolvido', steps: [a('empresas', 'Confira a visita prevista.', 'Quem espera, em qual empresa e até quando.'), a('entradas', 'Registre a entrada.', 'Entrada com destino e saída.'), a('chaves', 'Controle um empréstimo.', 'Item com prazo e devolução.')] },
    { role: 'morador', who: 'Ocupante da sala', title: 'Minha sala, minhas visitas', steps: [a('empresas', 'Abra a sua empresa.', 'Só o que pertence à sua recepção.'), a('garagem', 'Consulte a vaga.', 'Vaga da unidade e credencial.'), a('documentos', 'Leia o regulamento.', 'Aceite registrado por versão.')] }] },
  { key: 'uso_misto', name: 'Uso misto', tours: [
    { role: 'admin', who: 'Síndico', title: 'Torre e comércio sem misturar acesso', steps: [a('setores', 'Compare dois destinos.', 'Setor comum separado da torre.'), a('empresas', 'Abra o comércio.', 'Visitas da empresa, sem acesso à torre.'), a('agenda', 'Veja o elevador.', 'Mudança e bloqueio no mesmo recurso.')] },
    { role: 'porteiro', who: 'Porteiro', title: 'Encaminhar para o lugar certo', steps: [a('setores', 'Escolha o destino.', 'Aviso quando o posto não atende o setor.'), a('entradas', 'Atenda a visita.', 'Autorização ligada à unidade.'), a('ocorrencias', 'Registre uma ocorrência.', 'Responsável, prazo e histórico.')] },
    { role: 'morador', who: 'Morador', title: 'Festa, vaga e convivência', steps: [a('agenda', 'Reserve o salão.', 'Conflito vira fila de espera.'), a('garagem', 'Veja a vaga de visitante.', 'Ocupação e regra de uso.'), a('convivencia', 'Abra a convivência.', 'Classificados e relatos restritos.')] }] },
  { key: 'temporada', name: 'Temporada', tours: [
    { role: 'admin', who: 'Administração', title: 'Regras de hospedagem', steps: [a('temporada', 'Abra as estadias.', 'Regra, limite de pessoas e datas.'), a('ocupantes', 'Confira quem responde.', 'Anfitrião com vigência.'), a('documentos', 'Mostre o regulamento.', 'Documento vigente e aceite.')] },
    { role: 'porteiro', who: 'Porteiro', title: 'Chegada do hóspede', steps: [a('temporada', 'Confira a estadia.', 'Datas e hóspedes, sem virar morador.'), a('sem-porteiro', 'Atenda quem não tem celular.', 'Sequência até uma pessoa, sem liberar sozinho.'), a('balcao', 'Confirme no balcão.', 'Conferência assistida registrada.')] },
    { role: 'morador', who: 'Anfitrião', title: 'Estadia com data alterada', steps: [a('temporada', 'Abra a sua estadia.', 'Prorrogar ou encerrar derruba o convite antigo.'), a('autorizar-visitas', 'Autorize a limpeza.', 'Prestador com horário próprio.'), a('meus-pedidos', 'Peça ajuda.', 'Protocolo e resposta de uma pessoa.')] }] },
  { key: 'industrial_logistico', name: 'Industrial e logístico', tours: [
    { role: 'admin', who: 'Gestor do local', title: 'Docas, inspeção e chamado único', steps: [a('agenda', 'Veja as docas.', 'Janela, transportadora e recebedor.'), a('manutencao', 'Abra o portão.', 'Um chamado só, com plano preventivo.'), a('saude', 'Confira a operação.', 'Sinal, imagem e energia com horário.')] },
    { role: 'porteiro', who: 'Portaria de carga', title: 'Motorista na portaria', steps: [a('agenda', 'Confira o agendamento.', 'Doca, horário e documentos pedidos.'), a('garagem', 'Leia a placa.', 'A leitura sugere; a pessoa decide.'), a('contingencia', 'Simule uma queda.', 'Anotação para conferir depois.')] },
    { role: 'morador', who: 'Responsável da unidade', title: 'Minha empresa no local', steps: [a('empresas', 'Abra a sua empresa.', 'Visitantes e crachás da unidade.'), a('agenda', 'Reserve um recurso.', 'Horário livre ou fila.'), a('meus-pedidos', 'Abra um pedido.', 'Acompanhamento até o encerramento.')] }] },
];
/** Sempre a demonstração, com o perfil certo. Abre em outra aba: a sessão de quem está vendendo não muda. */
export const tourHref = (s: Step, role: Role) => `/c/demonstracao/${s.to}${s.to.includes('?') ? '&' : '?'}perfil=${role}`;
