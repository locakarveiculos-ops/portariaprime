/**
 * Pontos de encaixe do visual Atlântico (painel do síndico). Fora dele o contexto é nulo e cada componente
 * abaixo devolve exatamente a marcação de sempre — morador e portaria usam as mesmas telas sem mudança.
 */
import React, { createContext, useContext, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, Moon, Sun } from 'lucide-react';
import { setSindicoTheme, SindicoTheme } from '../../../lib/sindico-theme';

export interface Sindico { theme: SindicoTheme; head: HTMLElement | null; push: { node: HTMLElement; home: React.RefObject<HTMLDivElement | null> } }
export const SindicoContext = createContext<Sindico | null>(null);
export const useSindico = () => useContext(SindicoContext);

/** Conteúdo que, no Atlântico, aparece no cabeçalho (título e abas). */
export function HeadSlot({ children }: { children: React.ReactNode }) {
  const s = useSindico();
  if (!s) return <>{children}</>;
  return s.head ? createPortal(children, s.head) : null;
}

/** Título principal da tela: um só, no cabeçalho do Atlântico ou no lugar de sempre. */
export const PageTitle = ({ className = 'text-2xl font-semibold', children }: { className?: string; children: React.ReactNode }) => <HeadSlot><h1 className={className}>{children}</h1></HeadSlot>;

/** Recebe o convite de notificações sem remontá-lo: só o recipiente muda de lugar. */
export function PushSlot() {
  const push = useSindico()?.push, ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!push) return;
    ref.current!.append(push.node);
    return () => { push.home.current?.append(push.node); };
  }, [push]);
  return <div ref={ref} className="at-push-slot" />;
}

const OPTIONS: [SindicoTheme, string, React.ElementType][] = [['light', 'Claro', Sun], ['dark', 'Escuro', Moon]];
/** Claro/Escuro só do painel do síndico; as opções gerais de Aparência continuam abaixo, como eram. */
export function SindicoThemePicker() {
  const s = useSindico();
  if (!s) return null;
  return (
    <section aria-labelledby="ap-sindico" className="space-y-2">
      <h3 id="ap-sindico" className="text-sm font-semibold">Tema do painel do síndico</h3>
      <div role="group" aria-labelledby="ap-sindico" className="at-theme">
        {OPTIONS.map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={s.theme === id} onClick={() => setSindicoTheme(id)}><Icon aria-hidden />{label}{s.theme === id && <Check className="at-check" aria-hidden />}</button>
        ))}
      </div>
      <p className="text-xs text-muted">Vale só neste painel e neste navegador. As opções abaixo continuam valendo para as outras áreas; sem escolha aqui, o painel segue o tema geral.</p>
    </section>
  );
}
