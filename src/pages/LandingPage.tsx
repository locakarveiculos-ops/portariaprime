import React, { useEffect, useRef, useState } from 'react';
import { BarChart3, Bell, BellRing, Bot, Building2, Camera, Check, CheckCheck, ChevronDown, ClipboardCheck, ClipboardList, MessagesSquare, FileCheck2, FileSignature, FileSpreadsheet, Fingerprint, History, IdCard, KeyRound, LayoutDashboard, Layers, ListChecks, MailCheck, MapPin, Menu, Moon, PackageCheck, PackageSearch, PackageX, PanelsTopLeft, QrCode, ScanFace, ScanLine, ScanText, ShieldCheck, Smartphone, Sun, Target, Timer, UserSearch, Warehouse, X } from 'lucide-react';
import { ContactForm } from '../components/ContactForm';
import { KioskPilotForm, KioskPlanNote } from '../components/KioskPilotForm';
import { COMODATO, KIOSK } from '../lib/kiosk-offer';
import { QuoteForm, QUOTE_POLICY_SUMMARY } from '../components/QuoteForm';
import { Button, Card } from '../components/ui';
import { AddonService, loadAddons, loadCatalog, loadQuotePolicy, PlanRow } from '../lib/catalog';
import { tierPlans } from '../lib/tiers';
import { TierPricing } from '../components/TierPricing';
import { brl, CYCLE_LABEL, CYCLE_MONTHS } from '../lib/format';
import { track } from '../lib/funnel';
import { navigate, onLink } from '../lib/router';
import { useSession } from '../lib/session';
import { Screen, ScreenKey, SCREENS, srcSet } from '../lib/screens';
import { PROFILES, TUTORIALS } from '../lib/tutorials';
import { ChatExample, demoHref, LandingBrand, NEW_TAB, plansHref, useLandingTheme, WhatsIcon, Zoom } from './landing/parts';
import './landing/landing.css';

type Cycle = 'monthly' | 'quarterly' | 'yearly';
type Policy = Awaited<ReturnType<typeof loadQuotePolicy>>;

/** Seis momentos da encomenda: o que acontece e quem é afetado em seguida. */
const FLOW: { icon: React.ElementType; title: string; text: string; next: string; screen: ScreenKey }[] = [
  { icon: ScanLine, title: 'Ler e conferir', text: 'A leitura da etiqueta sugere destinatário, unidade e rastreio. A portaria confere antes de salvar.', next: 'Portaria: dados corretos antes do registro.', screen: 'recebimento' },
  { icon: Warehouse, title: 'Guardar', text: 'O sistema sugere o local com espaço e registra onde a encomenda ficou. Local lotado não é escolhido sozinho.', next: 'Síndico: ocupação visível no painel.', screen: 'armazenamento' },
  { icon: Bell, title: 'Avisar', text: 'O aviso sai de uma fila no servidor para todos os moradores autorizados da unidade, com novas tentativas em caso de falha.', next: 'Morador: encomenda aparece no Início.', screen: 'morador' },
  { icon: PackageSearch, title: 'Localizar', text: 'Na retirada, o QR do morador localiza a encomenda e mostra onde ela está guardada.', next: 'Portaria: busca por unidade, rastreio ou nome.', screen: 'portariaMobile' },
  { icon: ClipboardCheck, title: 'Entregar', text: 'Assinatura e foto do item. A confirmação é única: a mesma encomenda não é entregue duas vezes.', next: 'Morador: retirada registrada no histórico.', screen: 'portariaMobile' },
  { icon: FileCheck2, title: 'Comprovar', text: 'Comprovante em PDF com a identidade do condomínio, protocolo e quem retirou, enviado à unidade.', next: 'Todos: prova consultável depois.', screen: 'comprovante' },
];

const DEMO: Record<'sindico' | 'portaria' | 'morador', { benefit: string; screen: ScreenKey; tasks: string[] }> = {
  sindico: { benefit: 'Visão da operação com números calculados no servidor.', screen: 'painel', tasks: ['Aprovar moradores pelo portal do condomínio', 'Ver o que aguarda retirada e o que passou do prazo', 'Configurar marca, locais e canais de aviso'] },
  portaria: { benefit: 'Receber e entregar com menos digitação e prova registrada.', screen: 'recebimento', tasks: ['Fotografar a etiqueta e conferir a leitura', 'Guardar no local sugerido', 'Entregar com QR, assinatura e foto'] },
  morador: { benefit: 'Saber o que chegou e retirar sem fila de conferência.', screen: 'morador', tasks: ['Ver encomendas aguardando no Início', 'Mostrar o QR de retirada', 'Consultar quem retirou e o comprovante'] },
};

/** Recursos de segurança da operação (todos em produção). Texto descreve o que o sistema faz, sem promessa de resultado. */
const SECURITY: [React.ElementType, string, string][] = [
  [ScanFace, 'Porteiro identificado por rosto e senha', 'Cadastro pelo link do síndico com foto de referência fixa. No início de cada turno, senha e verificação facial comparadas no servidor com o cadastro.'],
  [Timer, 'Turno de 12 horas', 'A sessão do porteiro expira sozinha a cada 12 horas. Quem assume o turno entra com a própria conta, e o síndico vê quem estava na portaria em cada horário.'],
  [IdCard, 'Entregador identificado pela CNH', 'A portaria fotografa a CNH e o sistema preenche nome e documento para conferência. O síndico consulta o histórico de entregas de cada entregador.'],
  [KeyRound, 'Palavra-chave de entrega', 'O morador cadastra no app a palavra-chave ou o código pedido pela transportadora, e a portaria vê na hora de receber.'],
  [PackageX, 'Recusa pelo morador', 'Compra cancelada ou pacote de outra unidade: o morador recusa pelo app e a portaria é avisada para devolver, sem entregar por engano.'],
  [UserSearch, 'Destinatário não identificado', 'Etiqueta sem nome completo ou de quem ainda não tem cadastro fica separada até o síndico indicar a unidade certa.'],
];

/** Gestão do síndico (todos em produção). */
const MANAGEMENT: [React.ElementType, string, string][] = [
  [FileSpreadsheet, 'Importação de planilhas', 'Traga a lista de unidades e moradores de outro sistema em CSV ou Excel, com prévia antes de confirmar. Cadastros existentes não são alterados.'],
  [MailCheck, 'Histórico de mensagens enviadas', 'Para cada aviso de WhatsApp e e-mail: data, destino e situação. Quando um morador disser que não recebeu, você confere o envio por unidade ou morador e exporta em PDF.'],
  [Layers, 'Endereçamento vertical ou horizontal', 'Bloco e apartamento, torre e unidade ou quadra e lote: os nomes seguem o seu condomínio em todas as telas e avisos.'],
  [ShieldCheck, 'Auditoria da portaria', 'Tentativas de acesso, turnos, fotos de verificação e ações sensíveis ficam registradas para consulta do síndico.'],
];

/** Portaria Prime IA no WhatsApp: os 5 passos (api/_lib/assistant*.ts). Toda alteração passa por resumo + ✅ Confirmar. */
const ASSISTANT: [React.ElementType, string, string][] = [
  [MessagesSquare, 'Fale por texto ou áudio', 'Escreva ou mande um áudio como falaria com alguém da portaria. A IA entende o pedido e escolhe a consulta ou a ação certa.'],
  [ListChecks, 'Pendências na hora', 'Aguardando retirada, atrasadas há mais de 7 dias, recusadas, sem identificação, cadastros para aprovar e palavras-chave do dia.'],
  [Camera, 'Foto da etiqueta ou da CNH', 'Fotografe a etiqueta e o assistente lê unidade, destinatário, transportadora e rastreio, confere com os moradores e prepara o registro.'],
  [BarChart3, 'Relatórios por período', 'Hoje, último mês, 3 meses, 6 meses ou ano: recebidas, entregues, tempo médio de retirada, ocupação, transportadoras e porteiros.'],
  [ShieldCheck, '3 níveis, sempre com sua confirmação', 'Básico só consulta. Intermediário faz ações. Avançado também lê áudio e foto. Nada é alterado sem você tocar em ✅ Confirmar.'],
];

/** Comportamento real do app Android gerenciado (docs/KIOSK_ANDROID.md e KIOSK_QA.md). */
const KIOSK_FAQ: [string, string][] = [
  ['O que é o Modo Portaria Exclusiva?', `${KIOSK.description} O aparelho abre direto na portaria do condomínio e cada porteiro entra com a própria conta.`],
  ['Em qual plano está incluído?', `Em todos os planos. ${KIOSK.pilot}`],
  ['É obrigatório?', 'Não. O uso é opcional; o sistema continua funcionando no navegador e no app instalado.'],
  ['Preciso comprar aparelho?', `Não para começar: todos os planos incluem 1 celular da Portaria Prime em comodato, que pode ser usado no Modo Portaria Exclusiva. Para aparelhos adicionais, use um Android compatível do condomínio e solicite a ativação piloto para conferirmos o modelo. ${COMODATO.note}`],
  ['Funciona em qualquer Android?', 'Não. O app exige Android 8.0 ou superior e o comportamento varia por fabricante. A liberação depende da validação de compatibilidade do modelo.'],
  ['Funciona em iPhone ou iPad?', 'Não. O Modo Portaria Exclusiva é só para Android compatível. No iPhone e no iPad, use o sistema pelo navegador ou pelo app instalado.'],
  ['Qual a diferença para o app instalado (PWA)?', KIOSK.pwa],
  ['Como solicito?', 'Preencha o formulário desta seção com o condomínio, a marca, o modelo e a versão do Android. Você recebe um protocolo e a resposta da equipe por e-mail.'],
  ['O síndico pode liberar o aparelho para manutenção?', 'Sim. Pelo painel, abre uma manutenção com prazo, que termina sozinha. Sem internet no aparelho, usa um código de recuperação de uso único gerado pelo síndico; tentativas erradas seguidas bloqueiam por alguns minutos.'],
  ['E depois de reiniciar?', 'O aparelho volta sozinho ao Portaria Prime. Isso foi validado em emulador; a homologação em aparelho físico ainda está pendente.'],
  ['O que funciona sem internet?', 'O aparelho continua travado com a última configuração recebida. Recebimentos, entregas e comprovantes só são confirmados com conexão com o servidor.'],
  ['Pode exigir formatação?', 'Pode. O método oficial de configuração (QR na tela inicial do Android) exige restauração de fábrica, que apaga os dados do aparelho. Em alguns aparelhos sem contas é possível uma configuração técnica por cabo sem restauração, mas isso depende do fabricante e é avaliado caso a caso.'],
  ['Como retiro o gerenciamento?', 'Pelo painel do síndico, em “Desativar gerenciamento”. O aparelho precisa estar on-line para confirmar. Em alguns modelos, voltar ao uso comum pode exigir restauração de fábrica.'],
];

function Shot({ s, onZoom, eager, sizes = '(min-width: 1024px) 560px, 100vw', className = '' }: { s: Screen; onZoom: (s: Screen) => void; eager?: boolean; sizes?: string; className?: string }) {
  return (
    <button type="button" className={`block w-full text-left group ${className}`} onClick={() => onZoom(s)}>
      <img src={s.file} srcSet={srcSet(s)} sizes={sizes} alt={`${s.title}: ${s.caption}`} width={s.width} height={s.height}
        loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : undefined}
        className={`w-full rounded-xl border border-line bg-surface ${s.width < 600 ? 'max-h-[560px] object-contain' : 'h-auto'} group-hover:opacity-95`} />
      <span className="sr-only">Ampliar {s.title}</span>
    </button>
  );
}

/** Página pública. Preços, limites e política de proposta vêm do servidor. Sem depoimentos, contagens ou métricas não medidas. */
export default function LandingPage() {
  const { session } = useSession();
  const [plans, setPlans] = useState<PlanRow[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [units, setUnits] = useState(120);
  const [addons, setAddons] = useState<AddonService[]>([]);
  const [contact, setContact] = useState({ msg: '', key: 0 });
  const [menu, setMenu] = useState(false);
  const [more, setMore] = useState(false);
  const [theme, toggleTheme] = useLandingTheme();
  const menuBtn = useRef<HTMLButtonElement>(null), moreRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<Screen | null>(null);
  const [step, setStep] = useState(0);
  // Vídeo demonstrativo no formato da tela: vertical (9:16) no celular, horizontal (16:9) no resto.
  const [demo, setDemo] = useState<'16x9' | '9x16'>(() => (typeof matchMedia !== 'undefined' && matchMedia('(max-width: 639px)').matches ? '9x16' : '16x9'));
  useEffect(() => {
    const mq = matchMedia('(max-width: 639px)');
    const on = () => setDemo(mq.matches ? '9x16' : '16x9');
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  const [profile, setProfile] = useState<keyof typeof DEMO>('sindico');
  const pricingRef = useRef<HTMLElement>(null);

  useEffect(() => {
    track('landing_view');
    loadCatalog().then(setPlans).catch(() => setCatalogError(true));
    loadAddons().then(setAddons);
    loadQuotePolicy().then(setPolicy).catch(() => setPolicy(null));
  }, []);
  useEffect(() => {
    const el = pricingRef.current;
    if (!el || !('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { track('pricing_view'); io.disconnect(); } }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // O fundo provisório do carregamento (index.html) sai assim que a página está montada: não alcança as outras rotas.
  useEffect(() => { document.getElementById('pp-landing-boot')?.remove(); }, []);
  useEffect(() => {
    if (!menu && !more) return;
    const close = (e: KeyboardEvent | MouseEvent) => {
      if (e instanceof KeyboardEvent) { if (e.key !== 'Escape') return; if (menu) menuBtn.current?.focus(); else moreRef.current?.querySelector('button')?.focus(); setMenu(false); setMore(false); }
      else if (!moreRef.current?.contains(e.target as Node)) setMore(false);
    };
    addEventListener('keydown', close); addEventListener('mousedown', close);
    return () => { removeEventListener('keydown', close); removeEventListener('mousedown', close); };
  }, [menu, more]);

  const trial = (plan?: string) => {
    track('cta_trial_click', plan);
    const q = plan ? `?plano=${plan}&ciclo=${cycle}` : '';
    navigate(session ? `/onboarding${q}` : `/cadastro?next=${encodeURIComponent(`/onboarding${q}`)}`);
  };
  const tiers = tierPlans(plans || []);
  const askQuote = (msg: string) => {
    setContact({ msg, key: Date.now() });
    requestAnimationFrame(() => document.getElementById('contato')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  /** Destaques e avisos da abertura levam ao passo correspondente de “Como funciona”. */
  const goStep = (i: number) => { setStep(i); document.getElementById('como-funciona')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); };
  const demoUrl = demoHref(), plansUrl = plansHref();
  const nav: [string, string][] = [['#video', 'Vídeo'], ['#como-funciona', 'Como funciona'], ['#recursos', 'Recursos'], [demoUrl, 'Demonstração'], [plansUrl, 'Planos e contrato'], ['#duvidas', 'Dúvidas']];
  const extra: [string, string][] = [['#seguranca', 'Segurança'], ['#assistente', 'IA no WhatsApp'], ['#portaria-exclusiva', 'Portaria Exclusiva'], ['/tutoriais', 'Tutoriais']];
  // Demonstração e planos abrem em nova aba; a página inicial continua como estava. Tutoriais segue a navegação interna de sempre.
  const navLink = ([h, l]: [string, string]) => h === demoUrl || h === plansUrl ? <a key={l} href={h} {...NEW_TAB} onClick={() => setMenu(false)}>{l}</a>
    : <a key={l} href={h} onClick={(e) => { if (h.startsWith('/')) onLink(e); setMenu(false); setMore(false); }}>{l}</a>;
  const f = FLOW[step];
  const d = DEMO[profile];

  return (
    <div data-pp-landing data-theme={theme} className="min-h-dvh bg-bg text-text">
      <a href="#conteudo" className="lp-skip">Pular para o conteúdo</a>
      <header className="lp-top">
        <div className="lp-wrap lp-bar">
          <LandingBrand />
          <nav aria-label="Seções" className="lp-nav">
            {nav.map(navLink)}
            <div ref={moreRef} className="lp-more">
              <button type="button" aria-expanded={more} aria-controls="lp-mais" onClick={() => setMore(!more)}>Mais<ChevronDown aria-hidden /></button>
              {more && <div id="lp-mais" className="lp-pop">{extra.map(navLink)}</div>}
            </div>
          </nav>
          <div className="lp-tools">
            <button type="button" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'} title={theme === 'dark' ? 'Tema claro' : 'Tema escuro'} className="lp-icon">{theme === 'dark' ? <Sun aria-hidden /> : <Moon aria-hidden />}</button>
            {session ? <button type="button" onClick={() => navigate('/app')} className="lp-login">Acessar meu condomínio</button> : <a href="/entrar" onClick={onLink} className="lp-login">Entrar</a>}
            <button type="button" onClick={() => trial()} className="lp-btn lp-btn-main lp-top-cta">Testar grátis<span> por 1 mês</span></button>
            <button ref={menuBtn} type="button" className="lp-icon lp-menu" aria-label={menu ? 'Fechar menu' : 'Abrir menu'} aria-expanded={menu} aria-controls="lp-menu" onClick={() => setMenu(!menu)}>{menu ? <X aria-hidden /> : <Menu aria-hidden />}</button>
          </div>
        </div>
        {menu && <nav id="lp-menu" aria-label="Seções" className="lp-sheet">
          <div>{nav.map(navLink)}</div>
          <p aria-hidden>Mais no Portaria Prime</p>
          <div>{extra.map(navLink)}</div>
          <div className="lp-sheet-foot">
            {session ? <a href="/app" onClick={onLink} className="lp-btn">Acessar meu condomínio</a> : <a href="/entrar" onClick={onLink} className="lp-btn">Entrar</a>}
            <button type="button" className="lp-btn lp-btn-main" onClick={() => trial()}>Testar grátis por 1 mês</button>
          </div>
        </nav>}
      </header>

      <main id="conteudo">
        {/* Abertura */}
        <section className="lp-hero" aria-labelledby="lp-h1">
          <div className="lp-wrap lp-hero-grid">
            <div className="lp-copy">
              <p className="lp-tag"><Building2 aria-hidden />Gestão para condomínios</p>
              <h1 id="lp-h1">Encomendas <span>sob controle.</span></h1>
              <p>Registre pela foto da etiqueta, avise o morador pelo WhatsApp e documente a retirada com QR Code e assinatura.</p>
              <div className="lp-actions">
                <button type="button" onClick={() => trial()} className="lp-btn lp-btn-main">Testar grátis por 1 mês</button>
                <a href={demoUrl} {...NEW_TAB} className="lp-btn"><PanelsTopLeft aria-hidden />Ver demonstração</a>
              </div>
              <ul className="lp-trust">{['Sem cartão', 'Sem débito automático', 'Funciona no navegador; instale se quiser'].map((t) => <li key={t}><Check aria-hidden />{t}</li>)}</ul>
            </div>
            <div className="lp-art">
              <span className="lp-dots" aria-hidden />
              {/* Só a arte do tema em uso é baixada; a proporção fica reservada. */}
              <div className="lp-float"><img src={`/landing/encomendas-${theme === 'dark' ? 'escuro' : 'claro'}-768.webp`} srcSet={[768, 1344].map((w) => `/landing/encomendas-${theme === 'dark' ? 'escuro' : 'claro'}-${w}.webp ${w}w`).join(', ')}
                sizes="(min-width: 1216px) 730px, (min-width: 821px) 58vw, 105vw" width={1536} height={1024} alt="" fetchPriority="high" decoding="async" draggable={false} /></div>
              <button type="button" className="lp-toast lp-toast-a" onClick={() => goStep(1)} aria-label="Encomenda recebida. Ver o registro da portaria"><span className="lp-tile"><PackageCheck aria-hidden /></span><span><strong>Encomenda recebida</strong><small>Bloco A · Apto 101</small></span></button>
              <button type="button" className="lp-toast lp-toast-b" onClick={() => goStep(2)} aria-label="Morador avisado. Ver o aviso"><span className="lp-tile lp-whats"><WhatsIcon /></span><span><strong>Morador avisado</strong><small>WhatsApp · Agora</small></span><CheckCheck aria-hidden /></button>
            </div>
          </div>
        </section>

        <section aria-label="Principais recursos" className="lp-wrap lp-highlights">
          {([[ScanText, 'Leitura com IA', 'Foto da etiqueta', 0], [BellRing, 'Avisos automáticos', 'WhatsApp, app e e-mail', 2], [QrCode, 'Retirada com QR', 'Código de uso único', 3], [FileCheck2, 'Comprovante digital', 'Foto e assinatura', 5]] as [React.ElementType, string, string, number][])
            .map(([I, t, x, i]) => <button key={t} type="button" onClick={() => goStep(i)}><I aria-hidden /><span>{t}<small>{x}</small></span></button>)}
        </section>

        {/* Faixa de confiança: fatos verificáveis, sem números de clientes. */}
        <section aria-label="Garantias da plataforma" className="lp-wrap">
          <ul className="lp-facts">
            {([
              [ShieldCheck, 'Dados isolados por condomínio', 'Cada condomínio vê só os próprios dados'],
              [FileSignature, 'Contrato assinado na Autentique', 'Assinatura eletrônica das duas partes'],
              [ScanFace, 'Portaria com identificação', 'Porteiro com rosto, senha e turno'],
              [MailCheck, 'Avisos com histórico', 'Cada envio registrado e consultável'],
            ] as [React.ElementType, string, string][]).map(([I, t, x]) => (
              <li key={t}><I aria-hidden /><span><strong>{t}</strong><span>{x}</span></span></li>
            ))}
          </ul>
        </section>

        {/* Vídeo demonstrativo: horizontal no computador, vertical no celular. Só carrega ao tocar (preload="none").
            Ao trocar os arquivos, aumente o ?v=: /video fica 7 dias em cache no navegador. */}
        <section id="video" className="lp-wrap lp-video" aria-labelledby="video-h">
          <h2 id="video-h">Veja o Portaria Prime em 40 segundos</h2>
          <p>Da chegada da encomenda ao comprovante de retirada, com as telas reais do sistema.</p>
          <div className="lp-video-box">
            <video key={demo} className="block w-full h-auto" controls playsInline preload="none"
              poster={`/video/demonstracao-${demo}.webp?v=2`} aria-label="Vídeo demonstrativo do Portaria Prime"
              style={{ aspectRatio: demo === '16x9' ? '16 / 9' : '9 / 16' }}>
              <source src={`/video/demonstracao-${demo}.mp4?v=2`} type="video/mp4" />
            </video>
          </div>
          <div className="lp-links"><a href="/tutoriais" onClick={onLink}><ClipboardList aria-hidden />Tutoriais por perfil</a><a href={plansUrl} {...NEW_TAB}><FileCheck2 aria-hidden />Consultar planos vigentes</a></div>
        </section>

        {/* Seis momentos */}
        <section id="como-funciona" className="lp-wrap lp-section" aria-labelledby="como-h">
          <div className="lp-title">
            <p className="lp-eyebrow">Da chegada à retirada, sua portaria no controle</p>
            <h2 id="como-h">Como funciona</h2>
            <p>Seis momentos de uma encomenda. Escolha um para ver a tela e o efeito para o próximo perfil.</p>
          </div>
          <div className="lp-walk">
            <ol role="tablist" aria-label="Momentos da encomenda" className="lp-steps">
              {FLOW.map((x, i) => (
                <li key={x.title} role="presentation">
                  <button role="tab" aria-selected={step === i} aria-controls="fluxo-painel" id={`fluxo-${i}`} onClick={() => setStep(i)}>
                    <span className="lp-tile"><x.icon aria-hidden /></span>
                    <span><strong><i>{i + 1}.</i> {x.title}</strong><span className="lp-step-text">{x.text}</span></span>
                  </button>
                </li>
              ))}
            </ol>
            <div id="fluxo-painel" role="tabpanel" aria-labelledby={`fluxo-${step}`} className="lp-stage">
              <p className="lp-stage-text">{f.text}</p>
              <Shot s={SCREENS[f.screen]} onZoom={setZoom} sizes="(min-width: 1024px) 640px, 100vw" />
              <p className="lp-effect"><f.icon aria-hidden /><span><strong>Efeito:</strong> {f.next}</span></p>
            </div>
          </div>
          <p className="lp-note">Telas reais com dados de demonstração. Toque para ampliar.</p>
        </section>

        <div id="recursos" className="lp-anchor">
        {/* Segurança da portaria */}
        <section id="seguranca" className="lp-band scroll-mt-16" aria-labelledby="seg-h">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <p className="inline-flex items-center gap-2 lp-chip"><Fingerprint className="w-4 h-4" aria-hidden />Segurança da portaria</p>
            <h2 id="seg-h" className="mt-4 text-3xl sm:text-4xl font-semibold leading-tight max-w-3xl">Saiba quem recebeu, quem entregou e quem estava no turno.</h2>
            <p className="mt-3 text-lg text-muted max-w-3xl">Porteiro identificado, entregador registrado e morador no controle do que é dele. Cada passo fica documentado para o síndico consultar quando precisar.</p>
            <ul className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {SECURITY.map(([I, t, x]) => (
                <li key={t} className="rounded-2xl border border-line bg-surface p-5">
                  <span className="h-10 w-10 rounded-xl bg-secondary/10 grid place-items-center"><I className="w-5 h-5 text-secondary" aria-hidden /></span>
                  <h3 className="mt-4 font-semibold text-lg">{t}</h3>
                  <p className="mt-1 text-sm text-muted leading-relaxed">{x}</p>
                </li>
              ))}
            </ul>
            <p className="mt-6 text-xs text-muted">A verificação facial roda no navegador com câmera comum e é sempre somada à senha: não é identificação biométrica certificada. A leitura da CNH sugere os dados e a portaria confere antes de salvar.</p>
          </div>
        </section>

        {/* Gestão do síndico */}
        <section id="gestao" className="max-w-6xl mx-auto px-4 py-16 scroll-mt-16" aria-labelledby="gestao-h">
          <h2 id="gestao-h" className="text-3xl font-semibold">Gestão completa para o síndico</h2>
          <p className="text-muted mt-2 max-w-3xl">Da implantação ao dia a dia: traga os dados que você já tem, acompanhe cada aviso enviado e tenha resposta pronta quando um morador perguntar.</p>
          <div className="mt-8 grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-6 items-start">
            <div className="grid gap-4">
              {MANAGEMENT.map(([I, t, x]) => (
                <Card key={t} className="flex gap-4">
                  <span className="h-11 w-11 shrink-0 rounded-xl bg-secondary/10 grid place-items-center"><I className="w-5 h-5 text-secondary" aria-hidden /></span>
                  <span><h3 className="font-semibold">{t}</h3><p className="text-sm text-muted mt-1">{x}</p></span>
                </Card>
              ))}
            </div>
            <figure className="lg:sticky lg:top-24">
              <Shot s={SCREENS.envios} onZoom={setZoom} sizes="(min-width: 1024px) 640px, 100vw" />
              <figcaption className="mt-2 text-sm"><strong>{SCREENS.envios.title}.</strong> <span className="text-muted">{SCREENS.envios.caption} Tela real com dados de demonstração.</span></figcaption>
            </figure>
          </div>
        </section>

        {/* Portaria Prime IA no WhatsApp */}
        <section id="assistente" className="lp-band scroll-mt-16" aria-labelledby="ia-h">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <div className="lp-twin">
            <div>
            <p className="inline-flex items-center gap-2 lp-chip"><Bot className="w-4 h-4" aria-hidden />Novidade · Portaria Prime IA</p>
            <h2 id="ia-h" className="mt-4 text-3xl sm:text-4xl font-semibold leading-tight max-w-3xl">Seu assistente direto no WhatsApp.</h2>
            <p className="mt-3 text-lg text-muted max-w-3xl">Síndico, zelador e porteiro consultam e operam o condomínio pelo próprio WhatsApp, com botões, texto, áudio e foto. Sem abrir o sistema, e sempre com a sua confirmação antes de qualquer alteração.</p>
            </div>
            <ChatExample />
            </div>
            <ol className="mt-10 grid sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {ASSISTANT.map(([I, t, x], i) => (
                <li key={t} className="rounded-2xl border border-line bg-surface p-5">
                  <span className="flex items-center gap-2"><span className="h-8 w-8 rounded-full bg-primary text-primary-fg grid place-items-center text-sm font-semibold">{i + 1}</span><I className="w-5 h-5 text-secondary" aria-hidden /></span>
                  <h3 className="mt-4 font-semibold">{t}</h3>
                  <p className="mt-1 text-sm text-muted leading-relaxed">{x}</p>
                </li>
              ))}
            </ol>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <a href="/c/demonstracao/configuracoes?perfil=admin&m=assistente" className="min-h-12 px-6 rounded-xl bg-primary text-primary-fg font-semibold inline-flex items-center hover:opacity-90">Testar o assistente na demonstração</a>
              <p className="text-xs text-muted max-w-xl">Disponível nos planos com WhatsApp. Responde só aos números autorizados pelo síndico, com as permissões de cada pessoa. A leitura de foto e áudio sugere os dados para você conferir.</p>
            </div>
          </div>
        </section>

        </div>

        {/* Demonstração por perfil + encomenda de ponta a ponta */}
        <section id="demonstracao" className="lp-band" aria-labelledby="demo-h">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <h2 id="demo-h" className="text-3xl font-semibold">Demonstração por perfil</h2>
            <div role="tablist" aria-label="Perfil" className="mt-6 inline-flex rounded-xl bg-surface-2 p-1">
              {(Object.keys(DEMO) as (keyof typeof DEMO)[]).map((p) => (
                <button key={p} role="tab" aria-selected={profile === p} onClick={() => setProfile(p)}
                  className={`min-h-11 px-4 rounded-lg text-sm font-medium ${profile === p ? 'bg-surface shadow text-text' : 'text-muted'}`}>{PROFILES[p].title.split(' ')[0]}</button>
              ))}
            </div>
            <div role="tabpanel" className="mt-6 grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-6 items-start">
              <div>
                <p className="text-lg font-semibold">{d.benefit}</p>
                <ol className="mt-4 space-y-2">{d.tasks.map((t, i) => <li key={t} className="flex gap-2"><span className="text-secondary font-semibold">{i + 1}.</span>{t}</li>)}</ol>
                <a href={`/tutoriais/${profile}`} onClick={onLink} className="mt-6 inline-flex min-h-11 items-center font-semibold underline">Tutorial completo para {PROFILES[profile].title.toLowerCase()}</a>
              </div>
              <Shot s={SCREENS[d.screen]} onZoom={setZoom} sizes="(min-width: 1024px) 640px, 100vw" />
            </div>

            <div className="mt-14">
              <h3 className="text-2xl font-semibold">Uma encomenda de ponta a ponta</h3>
              <p className="text-muted mt-1">Mesmo protocolo fictício, PP-DEMO-0001, do recebimento ao comprovante. Telas reais de um ambiente de demonstração isolado, sem envios externos.</p>
              <ol className="mt-6 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {([['recebimento', 'Portaria registra e confere a etiqueta'], ['morador', 'Morador vê a encomenda no app'], ['portariaMobile', 'Portaria localiza e entrega'], ['comprovante', 'Comprovante com assinatura e foto']] as [ScreenKey, string][]).map(([k, t], i) => (
                  <li key={k + i} className="space-y-2"><Shot s={SCREENS[k]} onZoom={setZoom} sizes="(min-width: 1024px) 280px, 50vw" /><p className="text-sm"><strong>{i + 1}.</strong> {t}</p></li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* Modo Portaria Exclusiva (acesso piloto) */}
        <section id="portaria-exclusiva" className="lp-band" aria-labelledby="kiosk-h">
          <div className="max-w-6xl mx-auto px-4 py-16 grid lg:grid-cols-[1fr_1.15fr] gap-10 items-start">
            <div>
              <p className="inline-flex items-center gap-2 lp-chip"><Smartphone className="w-4 h-4" aria-hidden />{KIOSK.name} · acesso piloto</p>
              <h2 id="kiosk-h" className="mt-4 text-3xl sm:text-4xl font-semibold leading-tight">Um dispositivo dedicado à portaria. Mais foco na operação.</h2>
              <p className="mt-3 text-lg text-muted">Organize a rotina de encomendas em um Android preparado para o Portaria Prime, com gerenciamento pelo condomínio e acesso controlado.</p>
              <ul className="mt-6 grid sm:grid-cols-2 gap-3 text-sm">
                {([
                  [Target, 'Foco da equipe', 'O aparelho abre direto na portaria do condomínio, sem outros apps no caminho.'],
                  [ListChecks, 'Terminal padronizado', 'Mesma tela de receber, entregar e buscar em todos os turnos.'],
                  [ShieldCheck, 'Dispositivos autorizados', 'Só aparelhos vinculados pelo síndico entram; cada porteiro usa a própria conta.'],
                  [PackageSearch, 'Fluxo completo', 'Leitura de etiqueta, QR, assinatura, foto do item e comprovante dentro do terminal.'],
                  [LayoutDashboard, 'Administração centralizada', 'Situação, manutenção com prazo e retirada do gerenciamento pelo painel.'],
                ] as [React.ElementType, string, string][]).map(([I, t, x]) => <li key={t} className="flex gap-3"><I className="w-5 h-5 mt-0.5 text-secondary shrink-0" aria-hidden /><span><strong className="block">{t}</strong><span className="text-muted">{x}</span></span></li>)}
              </ul>
              <ol className="mt-8 grid sm:grid-cols-3 gap-3 text-sm" aria-label="Como ativar">
                {['Verificar compatibilidade e preparar o equipamento', 'Vincular o aparelho ao condomínio', 'Ativar e gerenciar pelo painel'].map((t, i) =>
                  <li key={t} className="rounded-xl border border-line p-3"><span className="h-7 w-7 rounded-full bg-primary text-primary-fg grid place-items-center font-semibold">{i + 1}</span><span className="block mt-2">{t}</span></li>)}
              </ol>
              <div className="mt-8 flex flex-wrap gap-3">
                <button onClick={() => trial()} className="min-h-12 px-6 rounded-xl bg-primary text-primary-fg font-semibold hover:opacity-90">Começar meu mês grátis</button>
                <a href="/tutoriais/sindico#quiosque-preparar-inscrever" onClick={onLink} className="min-h-12 px-6 rounded-xl border border-line inline-flex items-center font-semibold hover:bg-surface-2">Ver como funciona</a>
                <a href="#ativacao-piloto" className="min-h-12 px-6 rounded-xl border border-secondary inline-flex items-center font-semibold text-secondary hover:bg-surface-2">{KIOSK.cta}</a>
              </div>
              <p className="mt-6 inline-flex rounded-xl border-2 border-secondary px-3 py-2 text-sm font-semibold">{COMODATO.badge}</p>
              <p className="mt-3 text-sm text-muted">{KIOSK.included} {KIOSK.pilot}</p>
              <p className="mt-2 text-sm text-muted">{COMODATO.note}</p>
              <p className="mt-2 text-sm text-muted"><strong>{KIOSK.requirement}</strong> A configuração inicial pode exigir restauração de fábrica, conforme o dispositivo e o método. Não funciona em iPhone ou iPad.</p>
              <p className="mt-2 text-xs text-muted">{KIOSK.pwa}</p>
            </div>
            <figure>
              <div className="rounded-[1.75rem] bg-surface-2 p-3 ring-1 ring-line shadow-2xl"><Shot s={SCREENS.quiosqueRecebimento} onZoom={setZoom} sizes="(min-width: 1024px) 600px, 100vw" /></div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                {(['quiosqueComprovante', 'quiosqueManutencao'] as const).map((k) => <div key={k} className="rounded-2xl bg-surface-2 p-2 ring-1 ring-line"><Shot s={SCREENS[k]} onZoom={setZoom} sizes="(min-width: 1024px) 300px, 50vw" /></div>)}
              </div>
              <figcaption className="mt-3 text-xs text-muted">Demonstração em emulador Android 14 com dados fictícios. Ainda sem homologação em aparelho físico; por isso o recurso está em acesso piloto. Toque para ampliar.</figcaption>
            </figure>
          </div>
        </section>

        {/* Personalização */}
        <section className="max-w-6xl mx-auto px-4 py-16" aria-labelledby="marca-h">
          <h2 id="marca-h" className="text-3xl font-semibold">A identidade do seu condomínio</h2>
          <p className="text-muted mt-2">Logo e cores próprias no portal, no app instalado e no PDF de entrega. Cada condomínio vê só os próprios dados.</p>
          <div className="mt-8 grid sm:grid-cols-2 gap-5">
            {(['marcaA', 'marcaB'] as const).map((k) => <figure key={k}><Shot s={SCREENS[k]} onZoom={setZoom} sizes="(min-width: 640px) 50vw, 100vw" />
              <figcaption className="mt-2 text-sm"><strong>{SCREENS[k].title}.</strong> <span className="text-muted">{SCREENS[k].caption}</span></figcaption></figure>)}
          </div>
        </section>

        {/* Benefícios verificáveis */}
        <section className="lp-band" aria-labelledby="ben-h">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <h2 id="ben-h" className="text-3xl font-semibold">O que dá para conferir</h2>
            <div className="mt-8 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {([
                [MapPin, 'Localização física', 'Cada encomenda tem local de guarda, capacidade por local e histórico de movimentações.'],
                [Bell, 'Comunicação acompanhada', 'Cada aviso tem estado: pendente, aceito pelo provedor, falha ou canal não configurado. Falhas voltam à fila e a administração é alertada.'],
                [ShieldCheck, 'Retirada documentada', 'QR de uso único validado no servidor, assinatura, foto do item e comprovante com protocolo.'],
                [History, 'Análise de pendências', 'Aguardando agora, acima do prazo, tempo até a retirada (mediana e P90) e horários de pico.'],
              ] as [React.ElementType, string, string][]).map(([I, t, x]) => <Card key={t}><I className="w-6 h-6 text-secondary" aria-hidden /><h3 className="font-semibold mt-3">{t}</h3><p className="text-sm text-muted mt-1">{x}</p></Card>)}
            </div>
            <p className="mt-4 text-xs text-muted">Assinatura desenhada na tela é registro operacional, não certificado digital. Entrega de e-mail, WhatsApp e notificação depende do aparelho e do provedor.</p>
          </div>
        </section>

        {/* Tutoriais */}
        <section className="max-w-6xl mx-auto px-4 py-16" aria-labelledby="tut-h">
          <h2 id="tut-h" className="text-3xl font-semibold">Tutoriais por perfil</h2>
          <p className="text-muted mt-2">Passo a passo completo, com telas reais, antes mesmo de criar a conta.</p>
          <div className="mt-8 grid md:grid-cols-3 gap-4">
            {(Object.keys(PROFILES) as (keyof typeof PROFILES)[]).map((p) => (
              <Card key={p} className="flex flex-col">
                <h3 className="text-lg font-semibold">{PROFILES[p].title}</h3>
                <ul className="mt-3 space-y-1 text-sm flex-1">{TUTORIALS.filter((t) => t.profile === p).slice(0, 4).map((t) =>
                  <li key={t.slug}><a href={`/tutoriais/${p}#${t.slug}`} onClick={onLink} className="underline-offset-2 hover:underline">{t.title}</a></li>)}</ul>
                <a href={`/tutoriais/${p}`} onClick={onLink} className="mt-4 font-semibold underline min-h-11 inline-flex items-center">Ver todos</a>
              </Card>
            ))}
          </div>
        </section>

        {/* Planos */}
        <section id="planos" ref={pricingRef} className="lp-band" aria-labelledby="planos-h">
          <div className="max-w-6xl mx-auto px-4 py-16">
            <h2 id="planos-h" className="text-3xl font-semibold">Planos por número de unidades</h2>
            <p className="text-muted mt-2">Sistema completo em todas as faixas; você paga conforme o tamanho do condomínio. Todo condomínio novo começa com um mês de calendário grátis, sem cartão. Depois, o pagamento é por link a cada ciclo (Pix ou cartão), sem débito automático.</p>
            <div className="mt-6 inline-grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Ciclo de pagamento">
              {(['monthly', 'quarterly', 'yearly'] as const).map((c) => <button key={c} role="radio" aria-checked={cycle === c} onClick={() => setCycle(c)} className={`min-h-11 px-4 rounded-lg text-sm font-medium ${cycle === c ? 'bg-surface shadow text-text' : 'text-muted'}`}>{CYCLE_LABEL[c]}{(() => { const ref = tiers[0]; const m = ref?.prices.find((x) => x.cycle === 'monthly')?.amount_cents; const t = ref?.prices.find((x) => x.cycle === c)?.amount_cents;
                const pct = c !== 'monthly' && m && t ? Math.round((1 - t / (m * CYCLE_MONTHS[c])) * 100) : 0; return pct > 0 && <span className="ml-1 text-success text-xs font-semibold">−{pct}%</span>; })()}</button>)}
            </div>
            {catalogError ? <p className="mt-6 text-sm">Não foi possível carregar os planos agora. Recarregue a página ou fale com a gente pelo formulário abaixo.</p>
              : !plans ? <p className="mt-6 text-sm text-muted" role="status">Carregando planos…</p>
              : tiers.length === 0 ? <p className="mt-6 text-sm">Os planos estão em revisão e serão publicados em breve. Deixe seu contato abaixo para receber os valores.</p>
              : (
              <div className="mt-8">
                <TierPricing tiers={tiers} addons={addons} cycle={cycle} units={units} onUnits={setUnits}
                  cta={(p) => <div className="flex flex-col sm:flex-row gap-2">
                    <Button className="w-full sm:w-auto" onClick={() => trial(p.code)}>Contratar {p.name} (Começar 1 Mês Grátis)</Button>
                    <a href={`/planos?plano=${p.code}&ciclo=${cycle}&unidades=${units}`} onClick={onLink} className="min-h-11 px-4 rounded-xl border border-line inline-flex items-center justify-center font-semibold hover:bg-surface-2">Ver contrato</a>
                  </div>}
                  quoteCta={<Button onClick={() => askQuote(`Orçamento para condomínio com ${units} unidades.`)}>Solicitar orçamento</Button>}
                  addonAction={(a) => a.pricing === 'quote'
                    ? <button type="button" onClick={() => askQuote(`Orçamento de serviço adicional: ${a.name}.`)} className="min-h-11 px-3 rounded-xl border border-line text-sm font-semibold hover:bg-surface-2">Solicitar orçamento</button>
                    : <p className="text-xs text-muted">Contratação opcional no cadastro ou em Plano e assinatura.</p>} />
              </div>
            )}
            <p className="mt-6"><a href={plansUrl} {...NEW_TAB} className="lp-btn"><FileCheck2 aria-hidden />Ver planos e contrato</a></p>
            <p className="mt-6 text-sm">Quer ver antes de contratar? <a href="/demonstracao" className="font-semibold underline">Ver demonstração</a> com dados fictícios, sem cadastro.</p>
            <p className="mt-2 text-sm"><strong>{KIOSK.name}:</strong> {KIOSK.included} Funciona no celular em comodato incluso no plano. {KIOSK.pilot} <a href="#ativacao-piloto" className="underline">{KIOSK.cta}</a>.</p>
            <p className="mt-2 text-sm"><strong>Administradoras:</strong> carteira de condomínios com acesso consolidado e vínculo aprovado por cada síndico. Valor sob proposta, conforme número de condomínios, unidades e consumo. <a href="#proposta" className="underline">Pedir proposta</a>.</p>
            <p className="mt-4 text-xs text-muted">Franquias de leitura de etiqueta e WhatsApp são mensais e contam mensagens aceitas pelo provedor por destinatário; falhas e repetições não contam. Ao esgotar, a digitação manual e os avisos no app continuam; nada é cobrado a mais sem contratação. Contrato, termos e privacidade: <a href="/contrato" onClick={onLink} className="underline">contrato</a>, <a href="/termos" onClick={onLink} className="underline">termos</a>, <a href="/privacidade" onClick={onLink} className="underline">privacidade</a>.</p>
          </div>
        </section>

        {/* Contrato com assinatura eletrônica */}
        <section id="contrato" className="max-w-6xl mx-auto px-4 pt-16 scroll-mt-16" aria-labelledby="contrato-h">
          <div className="rounded-3xl border border-line bg-surface p-6 sm:p-10 grid lg:grid-cols-[1.2fr_1fr] gap-8 items-center">
            <div>
              <p className="inline-flex items-center gap-2 lp-chip"><FileSignature className="w-4 h-4" aria-hidden />Contratação transparente</p>
              <h2 id="contrato-h" className="mt-4 text-3xl font-semibold">Contrato oficial, preenchido para você e assinado na Autentique</h2>
              <p className="text-muted mt-3">Escolha o plano e o contrato já vem com os dados do condomínio, do síndico e do plano. As duas partes assinam eletronicamente na Autentique, e o PDF assinado fica disponível no painel.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <a href="/contrato" onClick={onLink} className="min-h-11 px-5 rounded-xl border border-line inline-flex items-center font-semibold hover:bg-surface-2">Ler o contrato completo</a>
                <a href="/planos" onClick={onLink} className="min-h-11 px-5 rounded-xl bg-primary text-primary-fg inline-flex items-center font-semibold hover:opacity-90">Ver planos e contrato</a>
              </div>
            </div>
            <ol className="space-y-3 text-sm">
              {['Escolha o plano e comece o mês grátis', 'O contrato é preenchido com os dados informados', 'Síndico e Portaria Prime assinam na Autentique', 'O PDF assinado fica no painel e chega por e-mail'].map((t, i) => (
                <li key={t} className="flex gap-3 items-start rounded-xl bg-bg p-3"><span className="h-7 w-7 shrink-0 rounded-full bg-primary text-primary-fg grid place-items-center font-semibold">{i + 1}</span><span className="pt-1">{t}</span></li>
              ))}
            </ol>
          </div>
        </section>

        {/* Migração */}
        <section className="max-w-6xl mx-auto px-4 py-16" aria-labelledby="mig-h">
          <h2 id="mig-h" className="text-3xl font-semibold">Vindo de outro sistema ou da planilha</h2>
          <div className="mt-6 grid md:grid-cols-3 gap-4">
            <Card><h3 className="font-semibold">Unidades e moradores por planilha</h3><p className="text-sm text-muted mt-1">Importação CSV ou Excel com prévia antes de confirmar; repetidas são ignoradas e cadastros existentes não são alterados.</p></Card>
            <Card><h3 className="font-semibold">Convite para quem falta</h3><p className="text-sm text-muted mt-1">Unidades sem cadastro recebem convite por WhatsApp ou e-mail, disparado pelo síndico. Cada morador pede acesso e a administração aprova; ninguém recebe senha por mensagem.</p></Card>
            <Card><h3 className="font-semibold">Ajuda na importação</h3><p className="text-sm text-muted mt-1">Orientamos o formato da planilha. Não pedimos senhas de outros sistemas.</p></Card>
          </div>
        </section>

        {/* Proposta competitiva */}
        <section id="proposta" className="lp-band" aria-labelledby="prop-h">
          <div className="max-w-6xl mx-auto px-4 py-16 grid lg:grid-cols-[1fr_1.2fr] gap-10">
            <div>
              <h2 id="prop-h" className="text-3xl font-semibold">Receba uma proposta competitiva</h2>
              <p className="text-muted mt-3">{QUOTE_POLICY_SUMMARY}</p>
              {policy?.campaign_active && policy.criteria_text
                ? <div className="mt-4 rounded-xl bg-surface-2 p-4 text-sm"><p className="font-semibold">Condições da campanha</p><p className="mt-1 whitespace-pre-line">{policy.criteria_text}</p></div>
                : <p className="mt-4 text-sm">Cada caso é analisado por uma pessoa: comparamos escopo equivalente (unidades, portarias, canais e franquias), custo total e validade. Proposta em análise não é desconto aprovado.</p>}
              <ol className="mt-6 space-y-2 text-sm">
                {['Envie o orçamento que você recebeu (anexo opcional, sem dados pessoais desnecessários).', 'Recebemos com protocolo e analisamos.', 'Se houver condição viável, enviamos uma proposta formal com validade, limites e condições.', 'Aceitando, você segue para o contrato com os mesmos valores.'].map((t, i) =>
                  <li key={t} className="flex gap-2"><span className="font-semibold text-secondary">{i + 1}.</span>{t}</li>)}
              </ol>
            </div>
            <Card><h3 className="font-semibold mb-3">Tenho um orçamento para comparar</h3><QuoteForm policyHref="/privacidade" /></Card>
          </div>
        </section>

        {/* FAQ */}
        <section id="duvidas" className="lp-wrap lp-section lp-faq" aria-labelledby="faq-h">
          <div className="lp-title">
            <p className="lp-eyebrow">Antes de começar</p>
            <h2 id="faq-h">Dúvidas frequentes</h2>
            <p>Ainda tem alguma pergunta?</p>
            <a href="#contato" className="lp-btn"><MessagesSquare aria-hidden />Falar com a equipe</a>
          </div>
          <div className="lp-answers">
            {[
              ['Como funciona o mês grátis?', 'O teste começa ao cadastrar o condomínio e vai até o mesmo dia do mês seguinte (ou o último dia do mês, quando esse dia não existir). Não pedimos cartão. É um teste por condomínio.'],
              ['Quanto custa?', 'O preço depende do número de unidades: do PLANO 100 (até 100 unidades, R$ 149,90/mês) ao PLANO 1000 (901 a 1.000 unidades, R$ 599,90/mês). Todas as faixas têm o sistema completo. Acima de 1.000 unidades, sob orçamento. Implantação inicial e treinamento presencial são opcionais, de R$ 250,00 cada, pagos uma única vez.'],
              ['E se o condomínio passar do limite da faixa?', 'O cadastro de unidades continua liberado. O síndico recebe um aviso e o plano passa para a faixa correta a partir do próximo ciclo, sem cobrança retroativa. No mês grátis, a troca é imediata e sem custo.'],
              ['Como é a cobrança depois? Posso cancelar?', 'No fim do teste é gerado um link de pagamento (Pix ou cartão, pelo Asaas) para o ciclo escolhido. Não há débito automático. Cancelar interrompe as próximas cobranças e mantém o acesso até o fim do período pago; os comprovantes não são apagados.'],
              ['Preciso comprar equipamento?', 'Não. Todos os planos incluem 1 celular da Portaria Prime em comodato para a portaria, e o sistema também funciona no navegador de celular, tablet ou computador do condomínio. Leitor de código de barras USB e câmera são opcionais. Aparelhos adicionais, tablets, chip SIM e Wi-Fi ficam por conta do condomínio.'],
              ['Como funciona o celular incluso no plano?', COMODATO.howItWorks],
              ['E se o celular quebrar ou sofrer mau uso na portaria?', COMODATO.damage],
              ['É aplicativo de loja?', 'Não está na App Store nem na Play Store. É um aplicativo web que pode ser instalado na tela inicial, com a marca do condomínio, conforme o navegador. O app Android do Modo Portaria Exclusiva é instalado na configuração inicial do aparelho, pelo QR gerado no painel.'],
              ['O aviso é automático mesmo?', 'Sim. Ao registrar a encomenda, os avisos entram em uma fila no servidor e são enviados sem depender da tela da portaria, com novas tentativas em caso de falha. WhatsApp está em todas as faixas e depende da conexão do número do condomínio.'],
              ['O que acontece quando a franquia acaba?', 'A leitura de etiqueta volta à digitação manual e o WhatsApp deixa de ser enviado até o mês seguinte; o aviso no app e o e-mail continuam. Nada é cobrado a mais sem contratação.'],
              ['Quantos moradores por unidade?', 'Vários. Todos os moradores autorizados da unidade são avisados; o limite por unidade é configurado pela administração.'],
              ['Como contrato?', 'Em Configurações › Plano e assinatura: escolha o plano e informe os dados do condomínio e do síndico. O contrato oficial é preenchido com esses dados e assinado eletronicamente pelas duas partes na Autentique; o PDF assinado fica no painel. Assinar não é pagar: o pagamento segue por link.'],
              ['Como o porteiro entra no sistema?', 'O síndico gera um link ou QR de cadastro. O porteiro informa os dados, aceita o termo e registra a foto de referência. Em cada turno, entra com documento, senha e verificação facial; a sessão expira em 12 horas. O síndico aprova, edita, troca a senha ou exclui pelo painel.'],
              ['Um morador disse que não recebeu o aviso. Como confiro?', 'Em Relatórios › Mensagens enviadas aparece cada WhatsApp e e-mail: data, destino e situação. Dá para filtrar por unidade ou morador e exportar em PDF ou Excel.'],
              ['Já tenho a lista de moradores em planilha. Preciso digitar tudo?', 'Não. O importador aceita CSV ou Excel, reconhece as colunas, mostra uma prévia e não altera cadastros que já existem. Depois, o síndico pode convidar as unidades que ainda não têm cadastro.'],
              ['Posso exportar meus dados?', 'Relatórios exportam em CSV. Pedidos de exportação ou encerramento seguem o contrato e a política de privacidade.'],
              ['E se algo falhar?', 'Nada é considerado registrado sem confirmação do servidor. Falhas de aviso aparecem para a administração e são tentadas de novo.'],
              ['Como funciona o suporte?', 'A equipe do condomínio abre chamados com protocolo dentro do sistema e acompanha as respostas. O horário de atendimento é informado no próprio chamado.'],
            ].map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
        </section>

        {/* Modo Portaria Exclusiva: perguntas + solicitação piloto */}
        <section id="ativacao-piloto" className="lp-band" aria-labelledby="piloto-h">
          <div className="max-w-6xl mx-auto px-4 py-16 grid lg:grid-cols-[1fr_1.1fr] gap-10">
            <div>
              <h2 id="piloto-h" className="text-3xl font-semibold">{KIOSK.name}: perguntas e ativação piloto</h2>
              <p className="text-muted mt-2">{KIOSK.description}</p>
              <p className="mt-3 text-sm rounded-xl border border-line bg-bg p-3"><strong>{COMODATO.badge}.</strong> {COMODATO.note}</p>
              <div className="mt-6 lp-answers">
                {KIOSK_FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
              </div>
            </div>
            <Card><h3 className="font-semibold">{KIOSK.cta}</h3><p className="text-sm text-muted mt-1 mb-4">Conte qual aparelho pretende usar. A equipe confere a compatibilidade antes de liberar. Sem cobrança de ativação.</p><KioskPilotForm /></Card>
          </div>
        </section>

        <section id="contato" className="lp-band lp-last" aria-labelledby="cta-h">
          <div className="max-w-6xl mx-auto px-4 py-16 grid lg:grid-cols-2 gap-10">
            <div>
              <p className="lp-eyebrow">Cada encomenda. Tudo sob controle.</p>
              <h2 id="cta-h" className="text-3xl font-semibold">Comece pelo mês grátis</h2>
              <p className="text-muted mt-2">Registre o que chegou, avise todos os moradores da unidade automaticamente e documente cada retirada com assinatura, foto e comprovante.</p>
              <p className="text-muted mt-2">Cadastre o condomínio, configure a marca e registre a primeira encomenda hoje.</p>
              <Button className="mt-6" onClick={() => trial()}>Testar grátis por 1 mês</Button>
            </div>
            <Card><h3 className="font-semibold mb-3">Prefere falar com a gente?</h3><ContactForm key={contact.key} context={contact.msg ? 'landing:orcamento' : 'landing'} initialMessage={contact.msg} /></Card>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap">
          <LandingBrand />
          <nav aria-label="Rodapé">
            <a href={demoUrl} {...NEW_TAB}>Demonstração</a>
            <a href="/tutoriais" onClick={onLink}>Tutoriais</a>
            <a href="#video">Vídeo</a>
            <a href={plansUrl} {...NEW_TAB}>Planos e contrato</a>
            <a href="/entrar" onClick={onLink}>Entrar</a>
            <a href="#contato">Contato</a>
            <a href="/contrato" onClick={onLink}>Contrato</a>
            <a href="/termos" onClick={onLink}>Termos de uso</a>
            <a href="/privacidade" onClick={onLink}>Privacidade</a>
          </nav>
          <p>© Portaria Prime · Pagamentos por Asaas. Dados legais da contratada constam no contrato publicado.</p>
          <p className="lp-credits">
            <span>Desenvolvido por <a href="https://www.codigobase.com.br/" target="_blank" rel="noopener noreferrer">Código Base</a></span>
            <a href="https://wa.me/5511986262240" target="_blank" rel="noopener noreferrer">+55 11 98626-2240</a>
            <a href="https://instagram.com/codigo.base" target="_blank" rel="noopener noreferrer">@codigo.base</a>
          </p>
        </div>
      </footer>

      {zoom && <Zoom screen={zoom} demo={zoom.file === SCREENS.painel.file} onClose={() => setZoom(null)} />}
    </div>
  );
}
