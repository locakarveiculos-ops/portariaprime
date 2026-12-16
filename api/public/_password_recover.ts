/**
 * POST /api/password-recover { email, portal? } — "Esqueci minha senha" (sem sessão).
 * Resposta sempre igual exista ou não a conta (não revela cadastro). Limite por e-mail e IP no banco.
 */
import { handler, json, readJson, HttpError } from '../_lib/http.js';
import { serviceClient } from '../_lib/supabase.js';
import { appUrl } from '../_lib/env.js';
import { sendPasswordRecovery } from '../_lib/password-recovery.js';

const OK = { ok: true, message: 'Se houver uma conta com esse e-mail, enviamos o link para criar uma nova senha. Confira a caixa de entrada e o spam.' };

export const POST = handler(async (request) => {
  const b = await readJson(request, 2048);
  if (b?.website) return json(OK); // honeypot
  const email = typeof b?.email === 'string' ? b.email.trim() : '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new HttpError(400, 'Informe um e-mail válido.');
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || null;
  const r = await sendPasswordRecovery(serviceClient(), email, { redirectTo: `${appUrl()}/nova-senha`, source: 'self', ip });
  if (r.outcome === 'limited') throw new HttpError(429, 'Muitas solicitações. Aguarde alguns minutos antes de tentar novamente.');
  if (r.outcome === 'failed') {
    console.error('[password-recover] envio', r.error);
    throw new HttpError(502, 'Não foi possível enviar o e-mail agora. Tente novamente em alguns minutos.');
  }
  return json(OK);
});
