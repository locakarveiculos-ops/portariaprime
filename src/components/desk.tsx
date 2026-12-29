/**
 * Peças de tela do atendimento (padrão Atlântico), usadas pela portaria, pelo síndico e pelas áreas da equipe.
 * Só apresentação: nenhuma busca dados, confere permissão ou grava. As cores vêm dos temas de cada moldura (--c-* e --dk-*).
 */
import React, { useSyncExternalStore } from 'react';
import { insightClick, insightReady, watchInsight } from './insight/open';
import { ChevronDown, ChevronRight, ListFilter, Search } from 'lucide-react';
import { Button, Modal } from './ui';
import { onLink } from '../lib/router';
import { HeadSlot } from '../pages/tenant/atlantico/context';
import './desk.css';

export type DeskTone = 'sea' | 'blue' | 'amber' | 'violet' | 'red' | 'neutral';
type IconType = React.ElementType;

/** Título único da tela, com orientação curta e a ação secundária ao lado. */
export function PageHead({ title, sub, actions, back, children }: { title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; back?: { href: string; label: string }; children?: React.ReactNode }) {
  return (
    <HeadSlot>
      <div className="dk-head">
        <div className="dk-head-text">
          {back && <a href={back.href} onClick={onLink} className="dk-back"><ChevronRight aria-hidden />{back.label}</a>}
          <h1>{title}</h1>
          {sub && <p className="dk-sub">{sub}</p>}
          {children}
        </div>
        {actions && <div className="dk-head-actions">{actions}</div>}
      </div>
    </HeadSlot>
  );
}

/** Ações grandes do atendimento. `lead` é o principal atalho da tela: só um por tela. */
export function DeskActions({ children, tour }: { children: React.ReactNode; tour?: string }) {
  return <div className="dk-actions" data-tour={tour} data-n={React.Children.toArray(children).length}>{children}</div>;
}
export function DeskAction({ icon: Icon, title, hint, tone = 'blue', lead, name, disabled, onClick }: {
  icon: IconType; title: string; hint?: string; tone?: DeskTone; lead?: boolean; name?: string; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" className="dk-action" data-lead={lead || undefined} aria-label={name} disabled={disabled} onClick={onClick}>
      <span className="dk-tile" data-tone={lead ? undefined : tone} aria-hidden><Icon strokeWidth={1.8} /></span>
      <span className="dk-action-text"><span className="dk-action-title">{title}</span>{hint && <span className="dk-action-hint">{hint}</span>}</span>
      <ChevronRight className="dk-go" aria-hidden />
    </button>
  );
}

/** Superfície de uma lista ou bloco: título, quantidade e ferramentas numa linha só. */
export function Panel({ title, count, tools, link, tour, label, className = '', children }: { title?: React.ReactNode; count?: React.ReactNode; tools?: React.ReactNode; link?: { href: string; label: string }; tour?: string; label?: string; className?: string; children?: React.ReactNode }) {
  return (
    <section className={`dk-panel ${className}`} aria-label={label} data-tour={tour}>
      {(title || tools) && <div className="dk-bar" data-link={link ? true : undefined}>{title && <h2>{title}{count != null && <> <span className="dk-count">{count}</span></>}</h2>}{tools && <div className="dk-tools">{tools}</div>}{link && <a className="dk-more" href={link.href} onClick={onLink}>{link.label}</a>}</div>}
      {children}
    </section>
  );
}
export const Count = ({ children }: { children: React.ReactNode }) => <span className="dk-count">{children}</span>;

export const SearchBox = React.forwardRef<HTMLInputElement, { label: string; placeholder?: string; value: string; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>>(
  ({ label, placeholder = label, value, onChange, ...p }, ref) => (
    <span className="dk-search"><Search aria-hidden /><input ref={ref} type="search" autoComplete="off" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} {...p} /></span>
  ));
export function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return <span className="dk-pick"><ListFilter aria-hidden /><select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><ChevronDown aria-hidden /></span>;
}

/** Texto para comparar na busca: sem acento, caixa, espaço ou separador (A-101 = a 101 = Bloco A · 101). Zeros à esquerda contam. */
export const plain = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const matches = (q: string, ...fields: unknown[]) => { const x = plain(q); return !x || fields.some((f) => plain(f).includes(x)); };
export const initials = (name: string) => { const w = name.trim().split(/\s+/).filter((x) => /^[\p{L}\d]/u.test(x)); return ((w[0]?.[0] || '') + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase(); };

/** Etiqueta de situação ou tipo: sempre com texto. */
export function Chip({ tone = 'neutral', icon: Icon, children }: { tone?: DeskTone; icon?: IconType; children: React.ReactNode }) {
  return <span className="dk-chip" data-tone={tone}>{Icon && <Icon aria-hidden />}{children}</span>;
}
/** Pessoa numa lista. Com `onClick`, o nome abre os detalhes. */
export function Person({ name, sub, tone = 'blue', onClick, extra }: { name: string; sub?: React.ReactNode; tone?: DeskTone; onClick?: () => void; extra?: React.ReactNode }) {
  const body = <><span className="dk-avatar" data-tone={tone} aria-hidden>{initials(name)}</span><span className="dk-who"><span className="dk-name">{name}</span>{extra}{sub && <span className="dk-small">{sub}</span>}</span></>;
  return onClick ? <button type="button" className="dk-person" onClick={onClick} aria-label={`Ver detalhes de ${name}`}>{body}</button> : <span className="dk-person">{body}</span>;
}

export function EmptyState({ icon: Icon, title, text, action }: { icon: IconType; title: string; text?: React.ReactNode; action?: React.ReactNode }) {
  return <div className="dk-empty"><span className="dk-tile" data-tone="blue" aria-hidden><Icon /></span><h3>{title}</h3>{text && <p>{text}</p>}{action}</div>;
}
export const NoResults = ({ onClear, text = 'Tente outro nome ou unidade.' }: { onClear: () => void; text?: string }) => <EmptyState icon={Search} title="Nenhum resultado" text={text} action={<Button variant="secondary" onClick={onClear}>Limpar filtros</Button>} />;

export function Facts({ rows }: { rows: [string, React.ReactNode | null | undefined | false][] }) {
  return <dl className="dk-facts">{rows.filter(([, v]) => v !== null && v !== undefined && v !== false && v !== '').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
export function Note({ icon: Icon, tone = 'neutral', children }: { icon: IconType; tone?: DeskTone; children: React.ReactNode }) {
  return <p className="dk-note" data-tone={tone}><Icon aria-hidden /><span>{children}</span></p>;
}
/** Número que leva à lista correspondente. */
export function Stat({ icon: Icon, tone = 'blue', label, value, hint, href, detail }: { icon: IconType; tone?: DeskTone; label: string; value: React.ReactNode; hint?: React.ReactNode; href?: string; /** Chave do detalhe: para a administração, o cartão abre o pop-up. */ detail?: string }) {
  const admin = useSyncExternalStore(watchInsight, insightReady, () => false) && !!detail, open = insightClick({ card: detail, title: label, value, tone: tone === 'red' ? 'danger' : tone === 'amber' ? 'warning' : 'neutral', icon: Icon, href });
  const body = <><span className="dk-tile" data-tone={tone} aria-hidden><Icon strokeWidth={1.8} /></span><span className="dk-stat-text"><span className="dk-stat-label">{label}</span><strong>{value}</strong>{hint && <span className="dk-small">{hint}</span>}</span>{href && <ChevronRight className="dk-go" aria-hidden />}</>;
  return href ? <a href={href} onClick={(e) => { if (!admin || !open(e)) onLink(e); }} data-insight={admin ? detail : undefined} aria-haspopup={admin ? 'dialog' : undefined} className="dk-stat">{body}</a> : <div className="dk-stat">{body}</div>;
}

/** Confirmação curta: “Voltar” não grava; a ação final roda uma vez e fica bloqueada enquanto aguarda a resposta. */
export function ConfirmDialog({ title, confirm, tone = 'primary', busy, disabled, onConfirm, onClose, children }: { title: string; confirm: string; tone?: 'primary' | 'danger'; busy?: boolean; disabled?: boolean; onConfirm: () => void; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal title={title} onClose={() => { if (!busy) onClose(); }} footer={<><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Voltar</Button><Button type="button" variant={tone} loading={busy} disabled={disabled} onClick={onConfirm}>{confirm}</Button></>}>
      <div className="dk-stack">{children}</div>
    </Modal>
  );
}
