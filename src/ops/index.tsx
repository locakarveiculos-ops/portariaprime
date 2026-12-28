/** Índice das áreas da entrega 51. Uma rota (/areas?a=chave), um item de menu; só aparece o que está contratado e permitido. */
import React, { useMemo, useState } from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { Alert, Input } from '../components/ui';
import { onLink, query } from '../lib/router';
import { useTenant } from '../lib/tenant';
import { PageTitle } from '../pages/tenant/atlantico/context';
import { AreaSpec, enabledFor, OpsPage } from './kit';
import { OPERACAO } from './operacao';
import { USOS } from './usos';
import { GESTAO } from './gestao';
import { EQUIPAMENTOS } from './equipamentos';
import { CONTINUIDADE } from './continuidade';
import { IMPLANTACAO } from './implantacao';

export const AREAS: AreaSpec[] = [...OPERACAO, ...USOS, ...EQUIPAMENTOS, ...GESTAO, ...CONTINUIDADE, ...IMPLANTACAO];
const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function OpsHub() {
  const t = useTenant(), key = query('a'), [q, setQ] = useState(''), base = `/c/${t.tenant.slug}/areas`;
  const mine = useMemo(() => AREAS.filter((a) => enabledFor(a, t)), [t]), spec = key ? mine.find((a) => a.key === key) : null;
  if (key && !spec) return <div className="space-y-4"><Alert tone="warning">{AREAS.some((a) => a.key === key) ? 'Área desligada neste condomínio ou fora do seu acesso.' : 'Área não encontrada.'}</Alert><a className="underline min-h-11 inline-flex items-center" href={base} onClick={onLink}>Ver todas as áreas</a></div>;
  if (spec) { const Page = spec.page || OpsPage; return <section className="space-y-4"><div><a href={base} onClick={onLink} className="inline-flex items-center gap-1 text-sm underline min-h-11"><ArrowLeft className="w-4 h-4" aria-hidden /> {t.isStaff ? 'Todas as áreas' : 'Serviços'}</a><PageTitle>{spec.title}</PageTitle></div><Page key={`${t.tenant.id}:${spec.key}`} spec={spec} /></section>; }
  const shown = mine.filter((a) => !q || plain(`${a.title} ${a.info} ${a.group}`).includes(plain(q))), groups = [...new Set(shown.map((a) => a.group))];
  return <section className="space-y-5"><div><PageTitle>{t.isStaff ? 'Todas as áreas' : 'Serviços'}</PageTitle><p className="text-sm text-muted">Recursos ligados neste condomínio para o seu acesso.</p></div>
    {!mine.length ? <Alert>Nenhum recurso adicional ligado neste condomínio.</Alert> : <>{mine.length > 8 && <Input type="search" className="max-w-md" aria-label="Buscar área" placeholder="Buscar por função" value={q} onChange={(e) => setQ(e.target.value)} />}{!shown.length && <Alert>Nada encontrado para “{q}”.</Alert>}
      {!t.isStaff && !q && t.hasModule('intercom') && <a href={`/c/${t.tenant.slug}/interfonia`} onClick={onLink} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4 min-h-14 hover:bg-surface-2"><span className="font-semibold">Interfone</span><ChevronRight className="w-4 h-4 text-muted" aria-hidden /></a>}
      {groups.map((g) => <section key={g} aria-label={g} className="space-y-2"><h2 className="font-semibold">{g}</h2><ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{shown.filter((a) => a.group === g).map((a) => <li key={a.key}><a href={`${base}?a=${a.key}`} onClick={onLink} className="flex h-full items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-4 min-h-24 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-primary focus:outline-none"><span className="min-w-0"><span className="block font-semibold">{a.title}</span><span className="block text-sm text-muted mt-1">{a.info}</span></span><ChevronRight className="w-4 h-4 mt-1 shrink-0 text-muted" aria-hidden /></a></li>)}</ul></section>)}</>}</section>;
}
