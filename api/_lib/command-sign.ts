/**
 * Assinatura dos comandos para o gateway (Ed25519). A chave privada fica só no servidor (GATEWAY_COMMAND_SIGNING_KEY,
 * PKCS#8 DER em base64); o agente fixa a chave pública no pareamento (ou por configuração) e RECUSA comando sem
 * assinatura válida, de outro gateway, vencido, com nonce repetido ou sequência antiga.
 * Sem a chave configurada, os comandos saem sem assinatura e o agente os recusa (falha fechada).
 */
import { createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';

export interface SignableCommand { id: string; device_id: string; action: string; seq: number; nonce: string; expires_at: string }

/** Texto canônico assinado (mesma ordem no agente Go). */
export const canonical = (gatewayId: string, c: SignableCommand) =>
  ['pp-cmd-v1', gatewayId, c.id, c.device_id, c.action, String(c.seq), c.nonce, new Date(c.expires_at).toISOString()].join('\n');

let cached: { raw: string; key: KeyObject } | null = null;
function privateKey(): KeyObject | null {
  const raw = process.env.GATEWAY_COMMAND_SIGNING_KEY || '';
  if (!raw) return null;
  if (cached?.raw !== raw) cached = { raw, key: createPrivateKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'pkcs8' }) };
  return cached.key;
}

/** Chave pública (32 bytes, base64) para o agente fixar. null = assinatura não configurada. */
export function commandPublicKey(): string | null {
  const k = privateKey();
  if (!k) return null;
  const spki = createPublicKey(k).export({ format: 'der', type: 'spki' }) as Buffer;
  return spki.subarray(spki.length - 32).toString('base64');
}

export function signCommands<T extends SignableCommand>(gatewayId: string, cmds: T[]): (T & { signature: string | null; expires_at: string })[] {
  const k = privateKey();
  return cmds.map((c) => {
    const expires = new Date(c.expires_at).toISOString();
    return { ...c, expires_at: expires, signature: k ? sign(null, Buffer.from(canonical(gatewayId, { ...c, expires_at: expires })), k).toString('base64') : null };
  });
}

/** Chamada para ramal interno (central SIP local): mesma chave, texto próprio. Um pedido nunca serve como comando de acesso. */
export interface SignableDial { id: string; target: string; nonce: string; expires_at: string }
export const canonicalDial = (gatewayId: string, d: SignableDial) => ['pp-dial-v1', gatewayId, d.id, d.target, d.nonce, new Date(d.expires_at).toISOString()].join('\n');
export function signDials<T extends SignableDial>(gatewayId: string, dials: T[]): (T & { signature: string | null; expires_at: string })[] {
  const k = privateKey();
  return dials.map((d) => {
    const expires = new Date(d.expires_at).toISOString();
    return { ...d, expires_at: expires, signature: k ? sign(null, Buffer.from(canonicalDial(gatewayId, { ...d, expires_at: expires })), k).toString('base64') : null };
  });
}
