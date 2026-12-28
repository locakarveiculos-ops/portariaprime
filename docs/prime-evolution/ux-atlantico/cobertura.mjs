// Monta COBERTURA_UX.csv a partir da matriz dos 51 itens, do inventário antes/depois e do resultado de cada teste desta revisão.
//   node docs/prime-evolution/ux-atlantico/cobertura.mjs <resultados.json>
// resultados.json: { "tests/e2e/x.mjs": "aprovado" | "falhou" | "não executado" | "bloqueado", ... } — só o que rodou nesta revisão.
import { readFileSync, writeFileSync } from 'node:fs';

const AQUI = new URL('.', import.meta.url), RAIZ = new URL('../../../', import.meta.url);
const ler = (u) => JSON.parse(readFileSync(u, 'utf8')), res = ler(process.argv[2] ? new URL(`file:///${process.argv[2].replaceAll('\\', '/')}`) : new URL('evidencias/resultados.json', AQUI));
const matriz = ler(new URL('../entrega-51/MATRIZ_51.json', AQUI)), catalogo = readFileSync(new URL('src/ops/menu.ts', RAIZ), 'utf8');
const grupos = Object.fromEntries([...catalogo.matchAll(/\['(\w+)', '([^']+)'\]/g)].map((m) => [m[1], m[2]]));
const AREA = Object.fromEntries([...catalogo.matchAll(/key: '([^']+)', module: '([^']+)', who: '([^']+)'.*?title: '([^']+)', group: '([^']+)'(, main: true)?/g)].map((m) => [m[1], { modulo: m[2], who: m[3], titulo: m[4], grupo: grupos[m[5]], main: !!m[6] }]));
const PERFIL = { a: 'síndico', p: 'porteiro', m: 'morador' }, perfis = (w) => [...w].map((x) => PERFIL[x]).join(' + ');
const UX = 'tests/e2e/ux-atlantico.mjs', AREAS = 'tests/e2e/ops-areas.mjs', MODULOS = 'tests/e2e/prime-operations.mjs';
/** Tela do catálogo: endereço preservado; o caminho novo sai do próprio menu. */
const area = (k, acao, secao, arquivo) => { const a = AREA[k]; if (!a) throw new Error(k); return { modulo: a.modulo, perfil: perfis(a.who), rota: `areas?a=${k}`, novo: `${a.grupo} › ${a.main ? '' : `Mais em ${a.grupo} › `}${a.titulo}${secao ? ` › ${secao}` : ''}`, acao, arquivo, testes: [UX, AREAS] }; };
const tela = (modulo, perfil, rota, novo, acao, arquivo, testes = [UX]) => ({ modulo, perfil, rota, novo, acao, arquivo, testes });
const EQ = 'síndico + porteiro', P = 'src/pages/tenant/portaria/', O = 'src/pages/tenant/operations/';

const ITENS = {
  'PP-01': [tela('base', 'síndico', 'configuracoes?m=recursos', 'Configuração e apoio › Configurações › Recursos e acessos', 'consultar contrato, pausa, permissão e aptidão; pausar e negar por pessoa', 'src/ops/access.tsx', [UX, 'tests/ops-frontend.test.mjs'])],
  'PP-02': [area('importacao', 'pré-visualizar e gravar planilha', '', 'src/ops/implantacao.tsx')],
  'PP-03': [area('setores', 'cadastrar setor, guarita e regra de destino', '', 'src/ops/implantacao.tsx'), tela('sites', EQ, 'visitantes', 'Atendimento › Visitantes (posto atual sob o título)', 'escolher o posto de atendimento', 'src/ops/PostPicker.tsx')],
  'PP-04': [area('ocupantes', 'trocar ocupante, delegar e encerrar', 'Pessoas / Delegações', 'src/ops/usos.tsx')],
  'PP-05': [tela('base', 'síndico + porteiro + morador', 'todas', 'Menu por perfil, contrato e permissão; endereço direto sem acesso não consulta o servidor', 'papéis, reautenticação e isolamento', 'src/pages/tenant/nav.tsx', [UX, 'tests/ops-frontend.test.mjs', 'tests/e2e/ops-admin.test.mjs'])],
  'PP-06': [area('implantacao', 'definir perfil, conferir pendências e registrar aceite', 'Perfil e recursos / Diagnóstico / Jornada de teste / Treinamento / Versões', 'src/ops/implantacao.tsx')],
  'PP-07': [area('balcao', 'atender sem celular, com conferência e comprovante', '', 'src/ops/operacao.tsx')],
  'PP-08': [tela('encomendas', EQ, 'portaria', 'Atendimento › Encomendas', 'receber, entregar, mover, registrar exceção, resolver recusa, corrigir, avisar e reabrir', `${P}PortariaPage.tsx`, [UX, 'tests/e2e/portaria-morador-prime.mjs', 'tests/e2e/sindico-encomendas-demo.mjs', 'tests/e2e/package-corrections.mjs']), area('contestacoes', 'contestar, conferir e responder', 'Contestações / Sem localização', 'src/ops/operacao.tsx')],
  'PP-09': [tela('encomendas', EQ, 'portaria?aba=receber', 'Atendimento › Encomendas › Receber encomenda', 'ler etiqueta, revisar e registrar', `${P}ReceiveForm.tsx`, ['tests/e2e/portaria-ocr-review.mjs', 'tests/e2e/portaria-steps-mobile.mjs', 'tests/e2e/portaria-suggestions.mjs']), tela('encomendas', EQ, 'portaria?aba=lote', 'Atendimento › Encomendas › Receber várias de uma vez', 'fotografar, revisar e concluir lote', `${P}BatchReceive.tsx`, ['tests/e2e/batch-receive.mjs', 'tests/e2e/batch-forty.mjs'])],
  'PP-10': [area('avisos-falhos', 'ver fila, envio, confirmação e falha; tentar de novo quando permitido', '', 'src/ops/operacao.tsx'), tela('encomendas', 'síndico', 'portaria', 'Atendimento › Encomendas › Há mais de 72 h', 'enviar aviso permitido', 'src/pages/tenant/PackageNotice.tsx', ['tests/e2e/sindico-encomendas-demo.mjs'])],
  'PP-11': [area('inventario', 'contar às cegas, conferir divergência, etiqueta e armário', 'Contagem / Resultados / Etiquetas / Armários / Compartimentos', 'src/ops/operacao.tsx')],
  'PP-12': [tela('visitors', EQ, 'visitantes', 'Atendimento › Visitantes', 'ler convite, registrar entrada sem convite ou de entregador, vincular volumes e registrar saída', `${P}VisitorDesk.tsx`, [UX, 'tests/e2e/modules-demo.mjs', 'tests/e2e/concierge-p1-demo.mjs', 'tests/e2e/portaria-v3-demo.mjs']), tela('visitors', EQ, 'visitantes (aba Convites)', 'Atendimento › Convites', 'criar e cancelar convite', `${P}VisitorDesk.tsx`, [UX, 'tests/e2e/portaria-v3-demo.mjs']), area('entradas', 'pedir aprovação e acompanhar resposta', 'Pedidos', 'src/ops/operacao.tsx'), area('autorizar-visitas', 'aprovar ou recusar pela unidade', '', 'src/ops/operacao.tsx')],
  'PP-13': [area('entradas', 'cadastrar prestador, agenda e feriado; registrar saída', 'Dentro agora / Prestadores / Feriados', 'src/ops/operacao.tsx')],
  'PP-14': [area('plantao', 'passar turno, dar ciência, criar e concluir tarefa', '', 'src/ops/operacao.tsx'), tela('concierge', EQ, 'central', 'Atendimento › Central da portaria', 'assumir e encerrar turno, buscar e agir', 'src/pages/tenant/CentralPage.tsx', [UX, 'tests/e2e/portaria-v3-demo.mjs'])],
  'PP-15': [area('ocorrencias', 'assumir, responder, anotar, transferir e encerrar', '', 'src/ops/operacao.tsx'), tela('incident', EQ, 'visitantes (aba Ocorrências)', 'Plantão › Ocorrências', 'registrar e encerrar ocorrência', `${P}ConciergeParts.tsx`, [UX, 'tests/e2e/concierge-p1-demo.mjs']), area('meus-pedidos', 'abrir e complementar pedido', '', 'src/ops/operacao.tsx')],
  'PP-16': [area('chaves', 'emprestar, receber de volta, registrar perda e achado', 'Itens / Histórico', 'src/ops/operacao.tsx')],
  'PP-17': [area('rondas', 'verificar ponto, concluir ronda, abrir procedimento e acionar equipe', 'Rotas / Procedimentos / Rondas feitas', 'src/ops/operacao.tsx')],
  'PP-18': [area('mapa', 'consultar modelo, canal, firmware e função', 'Equipamentos', 'src/ops/equipamentos.tsx'), tela('concierge', EQ, 'visitantes (aba Portões e câmeras)', 'Segurança › Portões e câmeras', 'consultar e cadastrar ponto de acesso', `${P}ConciergeParts.tsx`, [UX, 'tests/e2e/concierge-p1-demo.mjs'])],
  'PP-19': [tela('cctv', EQ, 'cameras', 'Segurança › Câmeras', 'escolher canal e abrir mosaico', `${O}Video.tsx`, [UX, MODULOS])],
  'PP-20': [area('mapa', 'buscar gravação por data e canal, ver lacunas e exportar com permissão', 'Mapa / Permissões de imagem', 'src/ops/equipamentos.tsx')],
  'PP-21': [area('mapa', 'abrir o ponto do evento e tratar alerta', 'Mapa / Alertas e eventos', 'src/ops/equipamentos.tsx')],
  'PP-22': [tela('cctv', EQ, 'cameras', 'Segurança › Câmeras › Mosaico', 'escolher grade, ampliar e mover câmera homologada', `src/ops/wall.tsx, ${O}Video.tsx`, [UX, MODULOS])],
  'PP-23': [tela('access_control', EQ, 'controle-acesso', 'Segurança › Controle de acesso', 'solicitar, autorizar, negar, revogar e registrar passagem', `${O}Operations.tsx`, [UX, MODULOS]), area('passagens', 'autorizar, revogar e consultar uso', 'Autorizações', 'src/ops/equipamentos.tsx')],
  'PP-24': [area('passagens', 'consultar posição do sensor, regras do leitor e registros', 'Posição / Regras do leitor / Registros', 'src/ops/equipamentos.tsx')],
  'PP-25': [tela('intercom', 'síndico + porteiro + morador', 'interfonia', 'Segurança › Interfonia (morador: Interfone)', 'ligar, atender, recusar e encerrar', `${O}Intercom.tsx`, [UX, MODULOS]), area('interfone-contingencia', 'usar telefone e ramal alternativos', 'Sem resposta / Ramais', 'src/ops/equipamentos.tsx'), area('teste-interfone', 'testar aviso e microfone do aparelho', '', 'src/ops/equipamentos.tsx')],
  'PP-26': [tela('remote_operations', EQ, 'central-remota', 'Segurança › Central remota', 'assumir, concluir e devolver atendimento', `${O}Operations.tsx`, [UX, MODULOS]), area('central-atendimento', 'transferir com aceite e supervisionar prazo', '', 'src/ops/equipamentos.tsx')],
  'PP-27': [area('sem-porteiro', 'abrir chamado, registrar atendimento e avançar etapa', '', 'src/ops/operacao.tsx')],
  'PP-28': [area('garagem', 'ocupar, liberar, ceder e registrar credencial', 'Vagas / Credenciais / Acerto por condição', 'src/ops/usos.tsx')],
  'PP-29': [area('garagem', 'conferir e confirmar placa lida', 'Leitura de placas', 'src/ops/usos.tsx')],
  'PP-30': [area('agenda', 'reservar elevador, obra e mudança; enviar documento e vistoria', 'Reservas / Ocupação / Recursos', 'src/ops/usos.tsx')],
  'PP-31': [area('implantacao', 'definir tipo do empreendimento e nomes do destino', 'Perfil e recursos', 'src/ops/implantacao.tsx'), tela('visitors', EQ, 'visitantes', 'Atendimento › Visitantes', 'escolher destino por rua, quadra, lote ou bloco', `${P}ConciergeParts.tsx`)],
  'PP-32': [area('empresas', 'agendar visitante, entregar e devolver crachá', 'Visitas / Entradas / Crachás / Empresas', 'src/ops/usos.tsx')],
  'PP-33': [area('setores', 'separar setor comercial e residencial por guarita', '', 'src/ops/implantacao.tsx')],
  'PP-34': [area('temporada', 'aprovar estadia, gerar convites e alterar datas', '', 'src/ops/usos.tsx')],
  'PP-35': [area('agenda', 'agendar doca, atualizar carga e trocar local', 'Reservas / Ocupação', 'src/ops/usos.tsx')],
  'PP-36': [area('documentos', 'publicar, versionar, ler e aceitar', '', 'src/ops/gestao.tsx'), tela('base', 'síndico', 'comunicados', 'Comunidade e agenda › Comunicados', 'publicar comunicado com anexo', 'src/pages/tenant/ComunicadosPage.tsx', [UX, 'tests/e2e/announcements-demo.mjs', 'tests/e2e/announcement-files-demo.mjs'])],
  'PP-37': [area('agenda', 'reservar espaço, convidar, vistoriar e acompanhar taxa', 'Reservas / Recursos', 'src/ops/usos.tsx')],
  'PP-38': [area('manutencao', 'abrir ordem, cotar, aprovar e concluir', 'Ordens / Equipamentos / Preventivas', 'src/ops/gestao.tsx')],
  'PP-39': [area('financeiro', 'consultar cobrança e consumo, abrir segunda via e contestar', 'Cobranças / Consumos / Contestações', 'src/ops/gestao.tsx')],
  'PP-40': [area('financeiro', 'revisar e publicar prestação de contas', 'Prestação de contas', 'src/ops/gestao.tsx')],
  'PP-41': [area('assembleias', 'convocar, votar, registrar procuração e ata', '', 'src/ops/gestao.tsx')],
  'PP-42': [area('convivencia', 'anunciar, relatar com restrição, moderar e recorrer', 'Classificados / Relatos restritos / Comunicados formais / Pets e bicicletas / Achados', 'src/ops/gestao.tsx')],
  'PP-43': [area('contingencia', 'anotar sem rede, conferir e conciliar', 'Anotar / Procedimentos / Conferir / Quedas e ensaios', 'src/ops/continuidade.tsx')],
  'PP-44': [{ ...tela('base', 'técnico', 'sem tela própria', 'Sem tela própria: rotina técnica documentada', 'ensaio de restauração', 'scripts/restore-drill.mjs', ['scripts/restore-drill.mjs']), indireta: true }],
  'PP-45': [area('privacidade', 'abrir e responder pedido, consultar prazo e descarte', 'Pedidos / Prazos de guarda / Descartes / Quem consultou imagens', 'src/ops/continuidade.tsx')],
  'PP-46': [area('alertas', 'aceitar alerta e definir escala', 'Alertas / Escala', 'src/ops/continuidade.tsx'), area('saude', 'consultar medição e recuperação', '', 'src/ops/continuidade.tsx')],
  'PP-47': [{ ...tela('base', 'administradora + suporte', 'painel da administradora e Super Admin', 'Mesma rota, sem mudança visual: identidade própria', 'acompanhar condomínio delegado e atender com prazo', 'src/ops/portfolio.tsx, src/ops/platform.tsx', ['tests/e2e/ops-admin.test.mjs', 'tests/e2e/super-admin-grafite.mjs']), preservado: true }, tela('base', EQ, 'suporte', 'Configuração e apoio › Suporte', 'abrir e acompanhar chamado', 'src/pages/tenant/SupportPage.tsx')],
  'PP-48': [area('integracoes', 'criar conexão, consultar evento e revogar', 'Conexões / Eventos / Formatos aceitos', 'src/ops/continuidade.tsx')],
  'PP-49': [area('indicadores', 'consultar indicador, custo e capacidade', '', 'src/ops/continuidade.tsx'), tela('analytics_ai', 'síndico', 'inteligencia', 'Gestão › Inteligência', 'consultar movimento e alertas', `${O}Operations.tsx`, [UX, MODULOS])],
  'PP-50': [area('biometria', 'registrar finalidade e consultar alternativa', '', 'src/ops/continuidade.tsx')],
  'PP-51': [{ ...tela('base', 'Super Admin', 'Super Admin › condomínio', 'Mesma rota, sem mudança visual', 'pré-visualizar dependências, exportar e transferir (execução bloqueada)', 'src/ops/platform.tsx', ['tests/e2e/ops-admin.test.mjs']), preservado: true }],
};
/** Telas alcançáveis que não pertencem a um item da matriz. */
const EXTRAS = [
  tela('base', 'síndico', 'painel', 'Visão geral', 'consultar pendências, indicadores e abrir o atendimento', 'src/pages/tenant/PainelPage.tsx', [UX, 'tests/e2e/sindico-atlantico.mjs']),
  tela('concierge', EQ, 'visitantes (aba Histórico)', 'Porteiro: Plantão › Histórico de acessos; síndico: Gestão › Histórico de acessos', 'filtrar e exportar CSV', `${P}ConciergeParts.tsx`, [UX, 'tests/e2e/concierge-p1-demo.mjs']),
  tela('visitors', 'síndico', 'visitantes (aba Bloqueios)', 'Segurança › Pessoas bloqueadas', 'bloquear e liberar com motivo', `${P}ConciergeParts.tsx`, [UX, 'tests/e2e/portaria-v3-demo.mjs']),
  tela('encomendas', EQ, 'totem-equipe', 'Atendimento › Encomendas › Abrir totem', 'receber e entregar no balcão', `${P}PortariaPage.tsx`, [UX, 'tests/e2e/totem-flow.mjs']),
  tela('base', 'síndico', 'pessoas', 'Comunidade e agenda › Unidades e moradores', 'cadastrar unidade, convidar, aprovar e revogar', 'src/pages/tenant/PessoasPage.tsx', [UX, 'tests/e2e/sindico-atlantico.mjs']),
  tela('base', 'síndico', 'relatorios', 'Gestão › Relatórios', 'filtrar, exportar, corrigir e avisar', 'src/pages/tenant/RelatoriosPage.tsx', [UX, 'tests/e2e/sindico-encomendas-demo.mjs']),
  tela('base', 'síndico', 'conversas', 'Comunidade e agenda › Conversas do WhatsApp', 'ler e responder', 'src/pages/tenant/ConversasPage.tsx', [UX, 'tests/e2e/whatsapp-chat-demo.mjs']),
  tela('base', 'síndico', 'entregadores', 'Gestão › Entregadores', 'ver entregas e revelar documento com motivo', 'src/pages/tenant/EntregadoresPage.tsx'),
  tela('base', 'síndico', 'auditoria-portaria', 'Gestão › Auditoria da portaria', 'consultar acessos, exportar e autorizar recadastro', 'src/pages/tenant/PorterAuditPage.tsx'),
  tela('base', 'síndico', 'configuracoes', 'Configuração e apoio › Configurações', 'ajustar cada módulo', 'src/pages/tenant/ConfigPage.tsx', [UX, 'tests/e2e/sindico-atlantico.mjs']),
  { ...tela('base', 'síndico + porteiro + morador', 'ajuda, avisos, aplicativo', 'Configuração e apoio › Ajuda; sino; conta', 'consultar ajuda, notificações e aparência', 'src/lib/help.ts', [UX, 'tests/e2e/themes-demo.mjs']), preservado: true },
  { ...tela('base', 'morador', 'inicio, historico, visitantes, notificacoes, conta', 'Mesmo menu e mesma tela', 'QR, recusa, convite e preferências', 'src/pages/resident/ResidentPages.tsx', [UX, 'tests/e2e/portaria-morador-prime.mjs']), preservado: true },
  tela('base', 'morador', 'areas', 'Serviços (mesmo menu; peças novas nas áreas)', 'abrir cada serviço permitido', 'src/ops/index.tsx', [AREAS]),
  { ...tela('base', 'público', '/, /entrar, /planos, /termos, vídeos', 'Sem mudança', 'páginas públicas', 'fora do escopo', [UX, 'tests/e2e/landing-prime.mjs', 'tests/e2e/public-pages.mjs']), preservado: true },
  { ...tela('base', 'Super Admin', '/admin', 'Sem mudança', 'administração da plataforma', 'fora do escopo', ['tests/e2e/super-admin-grafite.mjs']), preservado: true },
];

const COL = ['ID', 'Módulo', 'Perfil', 'Rota anterior', 'Novo caminho na interface', 'Ação preservada', 'Arquivo', 'Teste', 'Evidência', 'Estado', 'Pendência', 'Homologação externa'];
const EXT = { NAO_APLICAVEL: 'não se aplica', PENDENTE: 'pendente', FALHOU: 'falhou' }, linhas = [];
const estado = (l) => { const r = l.testes.map((t) => res[t] || 'não executado'); if (r.includes('falhou')) return 'falhou'; if (!r.includes('aprovado')) return r.includes('bloqueado') ? 'bloqueado' : 'não executado'; return l.indireta ? 'cobertura indireta' : l.preservado ? 'preservado e testado' : 'alterado e testado'; };
const add = (id, l, m) => { const testes = [...new Set([...l.testes, ...(m?.testes || [])])], faltam = testes.filter((t) => res[t] !== 'aprovado');
  linhas.push([id, l.modulo, l.perfil, l.rota, l.novo, l.acao, l.arquivo, testes.map((t) => `${t} (${res[t] || 'não executado'})`).join('; '), l.indireta ? 'evidencias/resultados.json' : 'evidencias/resultados.json; evidencias/capturas', estado(l), [faltam.length ? `sem aprovação nesta revisão: ${faltam.join(', ')}` : '', m?.externo === 'PENDENTE' ? `fora da bancada: ${m.proximo_teste}` : ''].filter(Boolean).join(' | '), m ? EXT[m.externo] : 'não se aplica']); };
for (const m of matriz) { if (!ITENS[m.id]) throw new Error(`sem linha: ${m.id}`); for (const l of ITENS[m.id]) add(m.id, l, m); }
EXTRAS.forEach((l, i) => add(`EXTRA-${String(i + 1).padStart(2, '0')}`, l));
const q = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
writeFileSync(new URL('COBERTURA_UX.csv', AQUI), `\ufeff${[COL, ...linhas].map((l) => l.map(q).join(';')).join('\r\n')}\r\n`);
const usadas = new Set(Object.values(ITENS).flat().concat(EXTRAS).map((l) => l.rota.match(/^areas\?a=(.+)$/)?.[1]).filter(Boolean)), sem = Object.keys(AREA).filter((k) => !usadas.has(k));
console.log(`${linhas.length} linhas, ${matriz.length} itens`, Object.entries(linhas.reduce((n, l) => ({ ...n, [l[9]]: (n[l[9]] || 0) + 1 }), {})), sem.length ? `áreas sem linha: ${sem}` : 'todas as áreas do catálogo têm linha');
