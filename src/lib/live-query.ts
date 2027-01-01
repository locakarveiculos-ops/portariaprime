import { useEffect, useMemo, useSyncExternalStore } from 'react';

/**
 * Consulta que se recupera sozinha. Uma por recurso: guarda o último resultado com a hora, avisa a falha, tenta de novo com
 * espera crescente e volta na hora em que a conexão, o foco ou a aba retornam. Resposta atrasada de outro contexto é descartada.
 * Só para LEITURA: gravações não passam por aqui.
 */
export interface LiveState<T> { data: T | null; at: number; error: string; busy: boolean; fatal: boolean }
export interface LiveOpts<T> {
  load: () => Promise<T>;
  /** Intervalo enquanto há o que acompanhar. Sem intervalo, consulta uma vez. */
  every?: number;
  /** Verdadeiro quando o resultado não muda mais: para de consultar. */
  settled?: (d: T) => boolean;
  timeoutMs?: number;
  /** Primeira e maior espera entre tentativas depois de falha. */
  base?: number; max?: number;
  /** Ambiente (relógio, sorteio e sinais do navegador); trocado nos testes. */
  env?: Env;
}
export interface Env {
  now: () => number; random: () => number; later: (f: () => void, ms: number) => unknown; cancel: (h: any) => void;
  hidden: () => boolean; listen: (f: () => void) => () => void;
}
const browser: Env = {
  now: () => Date.now(), random: () => Math.random(), later: (f, ms) => setTimeout(f, ms), cancel: (h) => clearTimeout(h),
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  listen: (f) => { document.addEventListener('visibilitychange', f); window.addEventListener('focus', f); window.addEventListener('online', f);
    return () => { document.removeEventListener('visibilitychange', f); window.removeEventListener('focus', f); window.removeEventListener('online', f); }; },
};
/** Recusa definitiva (sem permissão, não existe): repetir sozinho não resolve. */
const FATAL = /não encontrad|permiss|não autorizad|acesso restrito|faça login|sessão expirada/i;

export function createLive<T>({ load, every, settled = () => false, timeoutMs = 12_000, base = 1000, max = 7000, env = browser }: LiveOpts<T>) {
  let state: LiveState<T> = { data: null, at: 0, error: '', busy: false, fatal: false };
  const subs = new Set<() => void>();
  let gen = 0, fails = 0, timer: unknown = null, running: Promise<void> | null = null, stopListening: (() => void) | null = null, lastStart = -Infinity;
  const set = (p: Partial<LiveState<T>>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };
  const clear = () => { if (timer !== null) env.cancel(timer); timer = null; };
  const plan = (ms: number) => { clear(); if (stopListening && !env.hidden()) timer = env.later(() => { timer = null; void refresh(); }, ms); };
  const next = () => {
    if (state.fatal) return;
    if (state.error) plan(Math.min(max, base * 2 ** Math.min(fails - 1, 10)) * (0.8 + env.random() * 0.4));
    else if (every && !(state.data !== null && settled(state.data))) plan(every);
  };
  /** Consulta agora. Chamadas ao mesmo tempo compartilham a mesma consulta. */
  const refresh = (): Promise<void> => {
    if (running) return running;
    clear(); const g = gen; lastStart = env.now(); set({ busy: true });
    let limit: unknown;
    const late = new Promise<never>((_, bad) => { limit = env.later(() => bad(new Error('O servidor demorou a responder.')), timeoutMs); });
    running = Promise.race([Promise.resolve().then(load), late]).then(
      (data) => { if (g !== gen) return; fails = 0; set({ data, at: env.now(), error: '', busy: false, fatal: false }); },
      (e) => { if (g !== gen) return; fails++; const error = String(e?.message || 'Não foi possível consultar.'); set({ error, busy: false, fatal: FATAL.test(error) }); },
    ).then(() => { env.cancel(limit); if (g !== gen) return; running = null; next(); });
    return running;
  };
  const wake = () => {
    if (env.hidden()) return clear();
    if (state.fatal || running || (!state.error && state.data !== null && settled(state.data))) return;
    // Vários sinais chegam juntos (foco, aba, rede): um segundo entre consultas basta.
    if (env.now() - lastStart >= 1000 && (state.error || !state.at || env.now() - state.at >= (every || Infinity) / 2)) void refresh(); else next();
  };
  return {
    get: () => state,
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    refresh: () => { set({ fatal: false }); return refresh(); },
    /** Resultado que acabou de chegar por outro caminho (ex.: resposta da gravação): vale como a consulta mais nova. */
    accept: (data: T) => { gen++; running = null; fails = 0; set({ data, at: env.now(), error: '', busy: false, fatal: false }); next(); },
    start: () => { if (stopListening) return; stopListening = env.listen(wake); if (env.hidden()) return; void refresh(); },
    stop: () => { gen++; running = null; clear(); stopListening?.(); stopListening = null; },
  };
}
export type Live<T> = ReturnType<typeof createLive<T>>;

/** key muda = outro recurso (condomínio, pessoa, lote): começa do zero. key nula = nada a consultar. */
export function useLive<T>(key: string | null, opts: LiveOpts<T>): LiveState<T> & Pick<Live<T>, 'refresh' | 'accept'> {
  const live = useMemo(() => createLive<T>(opts), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (key === null) return; live.start(); return live.stop; }, [live, key]);
  const s = useSyncExternalStore(live.subscribe, live.get, live.get);
  return { ...s, refresh: live.refresh, accept: live.accept };
}

/** "às 14:02", para dizer de quando é o que está na tela. */
export const clock = (at: number) => (at ? new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');
