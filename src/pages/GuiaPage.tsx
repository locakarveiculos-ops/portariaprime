import React, { useCallback, useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { Alert, Button, Card, Spinner } from '../components/ui';
import { GuideText } from '../ops/e75/guide-text';

/**
 * /c/{slug}/guia#<token>: guia de chegada da visita (S2). O token fica no fragmento e segue só no corpo da consulta.
 * Sem localização, sem nome de visitante, unidade ou morador. Qualquer impedimento mostra o mesmo aviso.
 */
export default function GuiaPage({ slug }: { slug: string }) {
  const [g, setG] = useState<any>(undefined), [off, setOff] = useState(false);
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('arrival_guide_open', { p_slug: slug, p_token: location.hash.slice(1) });
    setOff(!!error); if (!error) setG(data?.ok ? data : null);
  }, [slug]);
  // Voltar à página confere de novo: convite cancelado ou guarita trocada some da tela.
  useEffect(() => { void load(); const again = () => { if (document.visibilityState === 'visible') void load(); }; document.addEventListener('visibilitychange', again); window.addEventListener('hashchange', again); return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('hashchange', again); }; }, [load]);
  const when = (s: string) => new Date(s).toLocaleString('pt-BR', { timeZone: g?.timezone, dateStyle: 'short', timeStyle: 'short' });
  if (off) return <main className="min-h-dvh bg-bg text-text grid place-items-center px-4"><div className="max-w-sm space-y-4 text-center"><h1 className="text-xl font-semibold">Sem conexão</h1><p>Não foi possível conferir o guia agora.</p><Button onClick={() => void load()}>Tentar novamente</Button></div></main>;
  if (g === undefined) return <Spinner />;
  if (!g) return <main className="min-h-dvh bg-bg text-text grid place-items-center px-4"><div className="max-w-sm space-y-2 text-center"><h1 className="text-xl font-semibold">Guia indisponível</h1><p>Fale com a portaria.</p></div></main>;
  return <main className="min-h-dvh bg-bg text-text px-4 py-8"><div className="max-w-xl mx-auto space-y-5 print-area">
    <header><p className="text-sm text-muted">{g.condo}</p><h1 className="text-2xl font-semibold">Guia de chegada</h1><p className="mt-1">Vale de {when(g.from)} a {when(g.until)}{g.window ? ` · ${g.window}` : ''}.</p></header>
    <Card><GuideText g={g} /></Card>
    {g.phone && <p>Precisa de ajuda? Telefone da portaria: <a className="underline font-semibold inline-flex min-h-11 items-center" href={`tel:${g.phone}`}>{g.phone}</a></p>}
    <Alert>Este guia não libera a entrada. Mostre o seu convite na portaria.</Alert>
    <Button className="print:hidden" variant="secondary" onClick={() => window.print()}><Printer className="w-4 h-4" aria-hidden /> Imprimir</Button>
  </div></main>;
}
