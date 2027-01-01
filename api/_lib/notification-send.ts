/**
 * Envio com intenção gravada antes e confirmação gravada depois (banco: notification_send_begin / notification_send_finish).
 * Nada aqui repete um envio. O que se repete é só a gravação da confirmação, que usa sempre o mesmo identificador.
 */
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SendResult } from './channels.js';

const WAITS = [200, 800, 2000];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Reply = { data?: any; error?: any };

/** Repete uma gravação repetível até o banco confirmar. null = sem confirmação. */
export async function confirmed(call: () => PromiseLike<Reply>, waits = WAITS): Promise<{ data: any } | null> {
  for (let i = 0; ; i++) {
    const r = await Promise.resolve(call()).then((x) => x, () => ({ error: true } as Reply));
    if (r && !r.error) return { data: r.data };
    if (i >= waits.length) return null;
    await pause(waits[i]);
  }
}

/** Consulta que não trouxe resposta confiável: nem autoriza o envio, nem desliga o aviso. Volta para a fila com espera. */
export class Inconclusive extends Error {}

/** Consulta ao banco antes do envio: erro, exceção ou resposta vazia são inconclusivos. */
export async function consult<T>(what: string, call: () => PromiseLike<Reply>, valid: (d: any) => boolean = (d) => d != null): Promise<T> {
  const r = await Promise.resolve(call()).then((x) => x, () => ({ error: true } as Reply));
  if (!r || r.error || !valid(r.data)) throw new Inconclusive(`consulta indisponível: ${what}`);
  return r.data as T;
}

export interface Pending { token: string; result: SendResult }
export type Outcome = { state: 'gravado' } | { state: 'perdido' } | { state: 'nao_autorizado' } | { state: 'pendente' };

/**
 * Um envio. `send` só é chamado com a intenção gravada. Se a confirmação não gravar, entra em `pending` para outra tentativa
 * no fim da rodada; enquanto isso o banco segura o aviso e ninguém o reenvia.
 */
export async function dispatchOnce(svc: SupabaseClient, job: { id: string; attempts: number }, send: () => Promise<SendResult>, pending: Pending[]): Promise<Outcome & { result?: SendResult }> {
  const token = randomUUID();
  const begin = await confirmed(() => svc.rpc('notification_send_begin', { p_job: job.id, p_attempt: job.attempts, p_token: token }), [200]);
  if (!begin) {
    // Sem resposta do banco: nada foi enviado. Se a intenção chegou a ser gravada, é desfeita com o mesmo identificador.
    pending.push({ token, result: { status: 'failed', error: 'consulta indisponível: intenção de envio' } });
    return { state: 'pendente' };
  }
  if (begin.data !== 'pronto') return { state: begin.data === 'nao_autorizado' ? 'nao_autorizado' : 'perdido' };
  let result: SendResult;
  try { result = await send(); } catch (e: any) { result = { status: 'failed', error: `ambiguous: ${String(e?.message || e)}` }; }
  const saved = await finishSend(svc, { token, result });
  if (!saved) { pending.push({ token, result }); return { state: 'pendente', result }; }
  return { state: 'gravado', result };
}

/** Grava (ou regrava) o resultado de um envio. true = o banco confirmou que não há mais nada a fazer por este envio. */
export async function finishSend(svc: SupabaseClient, p: Pending, waits = WAITS) {
  const r = await confirmed(() => svc.rpc('notification_send_finish', { p_token: p.token, p_status: p.result.status, p_ref: p.result.ref || null, p_error: p.result.error || null, p_final: !!p.result.permanent }), waits);
  return !!r && r.data !== 'pendente';
}
