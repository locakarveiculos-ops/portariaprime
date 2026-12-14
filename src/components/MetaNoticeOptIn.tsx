import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { DEMO } from '../demo/mode';

export function MetaNoticeOptIn({ slug }: { slug: string }) {
  const [phone, setPhone] = useState('');
  useEffect(() => {
    let current = true;
    setPhone('');
    if (!DEMO) void supabase.rpc('meta_notice_number', { p_slug: slug }).then(({ data }: {data: unknown}) => {
      if (current && typeof data === 'string' && /^55\d{10,11}$/.test(data)) setPhone(data);
    }, () => {});
    return () => { current = false; };
  }, [slug]);
  if (!phone) return null;
  return <div className="space-y-2 text-sm">
    <p>Para receber avisos de cadastro e encomendas, envie a mensagem de autorização pelo WhatsApp do seu cadastro. Para cancelar, responda SAIR.</p>
    <a className="inline-block font-medium underline text-secondary" href={`https://wa.me/${phone}?text=${encodeURIComponent('AUTORIZO AVISOS DE CADASTRO E ENCOMENDAS')}`} target="_blank" rel="noopener noreferrer">Autorizar avisos no WhatsApp</a>
  </div>;
}
