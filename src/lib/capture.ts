import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * Trabalho em andamento nesta aba (foto, assinatura, lote, formulário). Enquanto houver, a atualização do aplicativo não recarrega
 * a página. Quem sabe guardar o que falta informa `save`; quem não sabe, segura. Só contagem e rótulo: nenhum dado do cliente.
 */
export interface Work { label: string; /** foto ou assinatura em coleta, envio sem confirmação: não pode ser descartado nem guardado. */ hard?: boolean; save?: () => Promise<void> | void }
const works = new Map<symbol, Work>();
const subs = new Set<() => void>();
let list: Work[] = [], captures = 0;
const emit = () => { list = [...(captures ? [{ label: 'Assinatura ou foto em andamento', hard: true }] : []), ...works.values()]; subs.forEach((f) => f()); };

/** Contador de capturas abertas (assinatura, foto). */
export function setCaptureBusy(on: boolean) { captures = Math.max(0, captures + (on ? 1 : -1)); emit(); }
export function holdWork(w: Work) { const k = Symbol(); works.set(k, w); emit(); return () => { works.delete(k); emit(); }; }
/** Segura enquanto `active`. O rótulo e o `save` podem mudar sem soltar. */
export function useWork(active: boolean, label: string, opts: Omit<Work, 'label'> = {}) {
  const save = useRef(opts.save); save.current = opts.save; const can = !!opts.save, hard = !!opts.hard;
  useEffect(() => (active ? holdWork({ label, hard, ...(can ? { save: () => save.current?.() } : {}) }) : undefined), [active, label, hard, can]);
}
export const useWorks = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => list, () => list);
export const currentWorks = () => [...list, ...dirtyForms()];

/* Formulários com digitação não enviada, em qualquer tela: vale o que a pessoa digitou, não o que o programa preencheu. */
const typed = new Set<Element>();
/** Janela que já guarda o que se digita leva data-guardado: quem responde por ela é o `save` do trabalho. */
const dirtyForms = (): Work[] => { for (const e of typed) if (!e.isConnected) typed.delete(e); const n = [...typed].filter((e) => !e.querySelector('[data-guardado]')).length; return n ? [{ label: n === 1 ? 'Formulário com dados não salvos' : `${n} formulários com dados não salvos` }] : []; };
export function watchForms(doc: Document = document) {
  const box = (e: Event) => { const t = e.target as Element | null; return t?.matches?.('input:not([type=search]):not([type=password]):not([type=hidden]), textarea, select') && !t.closest('[data-busca]') ? t.closest('form, [role=dialog]') : null; };
  const input = (e: Event) => { const b = e.isTrusted ? box(e) : null; if (b) typed.add(b); };
  const done = (e: Event) => { const t = e.target as Element; typed.delete(t); const d = t.closest?.('[role=dialog]'); if (d) typed.delete(d); };
  doc.addEventListener('input', input, true); doc.addEventListener('submit', done, true); doc.addEventListener('reset', done, true);
  return () => { doc.removeEventListener('input', input, true); doc.removeEventListener('submit', done, true); doc.removeEventListener('reset', done, true); };
}

/* Outras abas do mesmo navegador: a troca de versão vale para todas, então todas respondem antes. */
const CHANNEL = 'pp-trabalho', me = Math.random().toString(36).slice(2);
const open = () => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null);
/** Responde às outras abas se esta tem trabalho em andamento. */
export function answerTabs() {
  const c = open(); if (!c) return () => {};
  c.onmessage = (e) => { if (e.data?.type === 'pergunta' && e.data.from !== me) c.postMessage({ type: 'resposta', to: e.data.from, busy: currentWorks().length }); };
  return () => c.close();
}
/** Quantas outras abas têm trabalho. Sem resposta no prazo = nenhuma outra aba ativa. */
export function askTabs(ms = 400): Promise<number> {
  const c = open(); if (!c) return Promise.resolve(0);
  return new Promise((ok) => { let n = 0; c.onmessage = (e) => { if (e.data?.type === 'resposta' && e.data.to === me && e.data.busy > 0) n++; }; c.postMessage({ type: 'pergunta', from: me }); setTimeout(() => { c.close(); ok(n); }, ms); });
}
