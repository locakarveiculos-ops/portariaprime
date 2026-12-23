/** Peças visuais exclusivas da página inicial pública. Nada aqui consulta servidor, envia dados ou muda regras. */
import React, { useEffect, useRef, useState } from 'react';
import { Bot, CheckCheck, ExternalLink, X } from 'lucide-react';
import type { Screen } from '../../lib/screens';

/* Tema da página (só dela, só neste navegador) ------------------------------ */
export type LandingTheme = 'dark' | 'light';
const KEY = 'pp.landing.theme';
export function useLandingTheme(): [LandingTheme, () => void] {
  const [theme, setTheme] = useState<LandingTheme>(() => { try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; } });
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { localStorage.setItem(KEY, next); } catch { /* sem armazenamento: vale enquanto a página estiver aberta */ }
  };
  return [theme, toggle];
}

/* Destinos oficiais abertos em nova aba -------------------------------------- */
/** Origem da campanha já reconhecida pelo funil (src/lib/funnel.ts). Aba nova não herda a sessão: segue no endereço. */
function withCampaign(path: string) {
  try {
    const q = new URLSearchParams(location.search), saved = JSON.parse(sessionStorage.getItem('pp_utm') || '{}'), url = new URL(path, location.origin);
    for (const k of ['utm_source', 'utm_campaign']) { const v = q.get(k) || saved[k]; if (v) url.searchParams.set(k, v); }
    return url.pathname + url.search;
  } catch { return path; }
}
/** Único destino dos quatro acessos à demonstração oficial. */
export const demoHref = () => withCampaign('/c/demonstracao/painel?perfil=admin');
export const plansHref = () => withCampaign('/planos');
export const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** Assinatura da página (não substitui os logotipos institucionais de components/Brand). */
export const LandingBrand = () => (
  <a href="/" aria-label="Portaria Prime, início" className="lp-brand">
    <svg width="36" height="41" viewBox="0 0 36 41" aria-hidden><path d="M3 38V10Q3 3 10 3H26Q33 3 33 10V38M12 38V12h6c9 0 9 13 0 13h-6" stroke="currentColor" strokeWidth="3.7" fill="none" strokeLinecap="round" /></svg>
    <span><small>PORTARIA</small>prime</span>
  </a>
);

/** Símbolo do WhatsApp nos exemplos visuais. */
export const WhatsIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15L2 22l5.1-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.5.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.4-2.9c-.2-.4.2-.4.7-1.2v-.5l-.8-1.8c-.2-.5-.4-.4-.5-.4h-.5a.9.9 0 0 0-.7.3 2.8 2.8 0 0 0-.9 2.1 4.8 4.8 0 0 0 1 2.6 11.100 11.100 0 0 0 4.300 3.800c1.600.700 2.200.700 3 .6a2.500 2.500 0 0 0 1.700-1.200 2 2 0 0 0 .1-1.200c0-.1-.2-.2-.5-.3Z" /></svg>
);

/* Conversa ilustrativa -------------------------------------------------------- */
const CHAT: { label: string; ask: string; title: string; lines: string[] }[] = [
  { label: 'Apto 101', ask: 'Tem encomenda para o 101?', title: 'Sim, há uma encomenda na estante A1.', lines: ['Bloco A · apto 101', 'Correios · recebida hoje às 09:42'] },
  { label: 'Pendências', ask: 'O que está aguardando retirada?', title: 'Há 3 encomendas na portaria.', lines: ['A · 101 · Correios, estante A1', 'B · 202 · Magalu, estante B1', 'A · 201 · Amazon, estante A2'] },
  { label: 'Atrasos', ask: 'Alguma encomenda passou de 7 dias?', title: 'Uma encomenda aguarda há 8 dias.', lines: ['Bloco B · apto 202 · estante B1'] },
  { label: 'Resumo do dia', ask: 'Como foi o movimento de hoje?', title: 'A portaria recebeu 5 encomendas e entregou 4.', lines: ['Agora 3 aguardam retirada.'] },
];
/** Exemplo fixo em tela: não chama o assistente nem envia nada. O acesso verdadeiro fica ao lado, na demonstração. */
export function ChatExample() {
  const [i, setI] = useState(0);
  const c = CHAT[i];
  return (
    <figure className="lp-chat" aria-labelledby="lp-chat-t">
      <div className="lp-chat-bar"><span className="lp-tile"><Bot aria-hidden /></span><span><strong id="lp-chat-t">Exemplo de conversa</strong><small>WhatsApp · dados fictícios</small></span><span className="lp-chat-app"><WhatsIcon /></span></div>
      <div className="lp-chat-body" aria-live="polite">
        <p className="lp-sent" key={`q${i}`}>{c.ask} <CheckCheck aria-hidden /></p>
        <div className="lp-reply" key={`a${i}`}><strong>{c.title}</strong>{c.lines.map((l) => <span key={l}>{l}</span>)}</div>
      </div>
      <figcaption>Veja outros exemplos
        <span role="group" aria-label="Exemplos de pergunta">{CHAT.map((x, k) => <button key={x.label} type="button" aria-pressed={k === i} onClick={() => setI(k)}>{x.label}</button>)}</span>
      </figcaption>
    </figure>
  );
}

/* Ampliação das telas ---------------------------------------------------------- */
export function Zoom({ screen, demo, onClose }: { screen: Screen; demo: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab') return;
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('button, a[href]') || [])], first = items[0], last = items[items.length - 1];
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
    };
    addEventListener('keydown', key);
    return () => { removeEventListener('keydown', key); before?.focus({ preventScroll: true }); };
  }, []);
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-label={screen.title} className="lp-zoom" onClick={onClose}>
      <button type="button" className="lp-zoom-close" aria-label="Fechar"><X aria-hidden /></button>
      <img src={screen.file} alt={`${screen.title}: ${screen.caption}`} />
      <div className="lp-zoom-foot">
        <p>{screen.title} — {screen.caption}</p>
        {demo && <a href={demoHref()} {...NEW_TAB} onClick={(e) => e.stopPropagation()} className="lp-btn lp-btn-main"><ExternalLink aria-hidden />Abrir demonstração completa</a>}
      </div>
    </div>
  );
}
