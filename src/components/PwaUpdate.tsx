import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { answerTabs, askTabs, currentWorks, useWorks, watchForms, type Work } from '../lib/capture';

const btn = 'min-h-11 rounded-lg px-4 disabled:opacity-50';

/**
 * Atualização sempre pedida pela pessoa. Com trabalho aberto: o que dá para guardar é guardado antes; foto, assinatura e envio sem
 * confirmação seguram; formulário digitado só se perde com confirmação. Outra aba ocupada também segura, porque a versão é a mesma para todas.
 */
export function PwaUpdate() {
  const [late, setLate] = useState(false);
  const { needRefresh: [waiting], updateServiceWorker } = useRegisterSW({ immediate: true,
    // A troca foi pedida em outra aba: com trabalho aberto aqui, recarrega só quando a pessoa quiser.
    onNeedReload: () => { if (!leaving.current && currentWorks().length) setLate(true); else window.location.reload(); } });
  const leaving = useRef(false), held = useWorks(), [busy, setBusy] = useState(false), [note, setNote] = useState(''), [ask, setAsk] = useState<Work[] | null>(null);
  useEffect(() => { const a = watchForms(), b = answerTabs(); return () => { a(); b(); }; }, []);
  useEffect(() => { setNote(''); setAsk(null); }, [held]);
  if (!waiting && !late) return null;

  const hard = held.filter((w) => w.hard), go = () => { leaving.current = true; if (late) window.location.reload(); else void updateServiceWorker(true); };
  const update = async (force = false) => {
    setBusy(true); setNote('');
    try {
      const open = currentWorks(), stuck = open.filter((w) => w.hard);
      if (stuck.length) { setNote(`${stuck[0].label}. Conclua antes de atualizar.`); return; }
      const loose = open.filter((w) => !w.save);
      if (loose.length && !force) { setAsk(loose); return; }
      for (const w of open) await w.save?.();
      if (!late) { const others = await askTabs(); if (others) { setNote(others === 1 ? 'Há trabalho em andamento em outra aba do Portaria Prime. Conclua ou feche a aba antes de atualizar.' : `Há trabalho em andamento em ${others} outras abas do Portaria Prime. Conclua ou feche-as antes de atualizar.`); return; } }
      go();
    } catch { setNote('Não foi possível guardar o que está aberto. Nada foi perdido: tente de novo quando a conexão voltar.'); } finally { setBusy(false); }
  };
  const canSave = held.length > 0 && !hard.length && held.every((w) => w.save);
  return (
    <aside role="status" aria-label="Atualização disponível" className="fixed inset-x-4 bottom-4 z-[70] mx-auto max-w-lg rounded-xl border border-line bg-surface p-4 shadow-lg">
      <p className="font-semibold">{late ? 'Versão nova pronta' : 'Nova versão disponível'}</p>
      <p className="mt-1 text-sm text-muted">
        {hard.length ? `${hard[0].label}. Conclua para atualizar.` : canSave ? `${held[0].label}. O que já foi feito fica salvo e volta depois da atualização.` : 'Conclua o que estiver preenchendo antes de atualizar. A página será recarregada.'}
      </p>
      {note && <p role="alert" className="mt-2 text-sm text-danger">{note}</p>}
      {ask ? <div className="mt-3 space-y-2"><p className="text-sm">{ask[0].label}. Atualizar agora apaga o que foi digitado e não enviado.</p>
        <div className="flex flex-wrap gap-2"><button type="button" className={`${btn} bg-primary text-primary-fg`} onClick={() => setAsk(null)}>Voltar e terminar</button><button type="button" disabled={busy} className={`${btn} border border-line`} onClick={() => void update(true)}>Atualizar e descartar</button></div></div>
        : <button type="button" disabled={hard.length > 0 || busy} className={`mt-3 ${btn} bg-primary text-primary-fg`} onClick={() => void update()}>{canSave ? 'Salvar e atualizar' : 'Atualizar aplicativo'}</button>}
    </aside>
  );
}
