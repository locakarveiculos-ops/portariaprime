type AuthErrorInfo = { status?: number; code?: string };
type RequestReset = (email: string, options: { redirectTo: string }) => Promise<{ error: AuthErrorInfo | null }>;

/** Nunca exibe a resposta do SMTP nem confirma a existência da conta. */
export async function requestPasswordReset(email: string, origin: string, reset: RequestReset): Promise<string | null> {
  try {
    const { error } = await reset(email.trim().toLowerCase(), { redirectTo: `${origin}/nova-senha` });
    if (!error || error.code === 'user_not_found') return null;
    if (error.status === 429) return 'Muitas solicitações. Aguarde alguns minutos antes de tentar novamente.';
    return 'Não foi possível confirmar o envio do link. Tente mais tarde. Se o problema continuar, avise a administração.';
  } catch {
    return 'Não foi possível confirmar a solicitação. Confira sua conexão antes de tentar novamente.';
  }
}
