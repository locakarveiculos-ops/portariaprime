/**
 * Fila de envio das fotos do lote (pura, sem React; testada em tests/upload-queue.test.mjs).
 *
 * Por que existe: na portaria, com 3G/4G instável, cada toque disparava um envio paralelo e sem limite de tempo.
 * Um envio pendurado (rede que não responde) ficava "Enviando" para sempre e travava o "Concluir lote".
 * Aqui: poucos envios ao mesmo tempo, tempo máximo por tentativa, novas tentativas automáticas com espera e,
 * no fim, erro claro para o porteiro tocar em "Reenviar" ou remover. O lote nunca fica preso.
 */
export type UploadState = 'queued' | 'sending' | 'sent' | 'error';

export interface UploadQueueOpts {
  /** Envia um item. Recebe um AbortSignal que dispara no tempo máximo. */
  run: (key: string, signal: AbortSignal) => Promise<unknown>;
  onState: (key: string, state: UploadState, error?: string) => void;
  concurrency?: number;
  timeoutMs?: number;
  /** Tentativas automáticas além da primeira. */
  retries?: number;
  backoffMs?: number;
}

export function createUploadQueue({ run, onState, concurrency = 2, timeoutMs = 30_000, retries = 2, backoffMs = 1500 }: UploadQueueOpts) {
  const waiting: string[] = [];
  const removed = new Set<string>();
  let active = 0;
  let idleWaiters: (() => void)[] = [];

  const settleIdle = () => {
    if (active === 0 && waiting.length === 0) { const w = idleWaiters; idleWaiters = []; w.forEach((f) => f()); }
  };

  const attempt = (key: string) => new Promise<void>((ok, bad) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => { ctl.abort(); bad(new Error('O envio demorou demais. Verifique a internet e toque em Reenviar.')); }, timeoutMs);
    Promise.resolve().then(() => run(key, ctl.signal)).then(() => { clearTimeout(timer); ok(); }, (e) => { clearTimeout(timer); bad(e); });
  });

  const work = async (key: string) => {
    active++;
    onState(key, 'sending');
    let last: unknown = null;
    for (let i = 0; i <= retries && !removed.has(key); i++) {
      try { await attempt(key); last = null; break; }
      catch (e) { last = e; if (i < retries) await new Promise((r) => setTimeout(r, backoffMs * (i + 1))); }
    }
    if (!removed.has(key)) {
      if (last) onState(key, 'error', (last as Error)?.message || 'Falha ao enviar a foto.');
      else onState(key, 'sent');
    }
    active--;
    pump();
  };

  const pump = () => {
    while (active < concurrency && waiting.length) {
      const key = waiting.shift()!;
      if (!removed.has(key)) void work(key);
    }
    settleIdle();
  };

  return {
    add(key: string) { removed.delete(key); waiting.push(key); onState(key, 'queued'); pump(); },
    retry(key: string) { if (!waiting.includes(key)) { removed.delete(key); waiting.push(key); onState(key, 'queued'); pump(); } },
    remove(key: string) { removed.add(key); const i = waiting.indexOf(key); if (i >= 0) waiting.splice(i, 1); settleIdle(); },
    idle: () => new Promise<void>((ok) => { idleWaiters.push(ok); settleIdle(); }),
  };
}
