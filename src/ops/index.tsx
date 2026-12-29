/** Índice das áreas da entrega 51. Uma rota (/areas?a=chave), um item de menu; só aparece o que está contratado e permitido. */
import React, { useMemo, useState } from 'react';
import { CalendarClock, ChevronRight, ClipboardCheck, ConciergeBell, FileText, SearchX, Settings2, ShieldCheck } from 'lucide-react';
import { Alert, Button } from '../components/ui';
import { EmptyState, PageHead, SearchBox } from '../components/desk';
import { onLink, useQuery } from '../lib/router';
import { useTenant } from '../lib/tenant';
import { AreaSpec, enabledFor, OpsPage } from './kit';
import { OPERACAO } from './operacao';
import { USOS } from './usos';
import { GESTAO } from './gestao';
import { EQUIPAMENTOS } from './equipamentos';
import { CONTINUIDADE } from './continuidade';
import { IMPLANTACAO } from './implantacao';
import { ENCOMENDAS } from './e75/encomendas';
import { ROTINA } from './e75/rotina';
import { CHEGADAS } from './e75/chegadas';
import { DECISAO } from './e75/decisao';
import { PLATAFORMA } from './e75/plataforma';
import { areaGroup, NAV_GROUPS } from './menu';

export const AREAS: AreaSpec[] = [...OPERACAO, ...USOS, ...EQUIPAMENTOS, ...GESTAO, ...CONTINUIDADE, ...IMPLANTACAO,
  ...ENCOMENDAS, ...ROTINA, ...CHEGADAS, ...DECISAO, ...PLATAFORMA];
const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const ICON: Record<string, React.ElementType> = { atendimento: ConciergeBell, plantao: ClipboardCheck, seguranca: ShieldCheck, comunidade: CalendarClock, gestao: FileText, apoio: Settings2 };
/** Para a equipe, os blocos são os mesmos do menu (por tarefa). O morador continua com os blocos dele. */
export default function OpsHub() {
  const t = useTenant(), key = useQuery('a'), pick = useQuery('grupo'), [q, setQ] = useState(''), base = `/c/${t.tenant.slug}/areas`, staff = t.isStaff;
  const mine = useMemo(() => AREAS.filter((a) => enabledFor(a, t)), [t]), spec = key ? mine.find((a) => a.key === key) : null;
  if (key && !spec) return <div className="dk-page"><Alert tone="warning">{AREAS.some((a) => a.key === key) ? 'Área desligada neste condomínio ou fora do seu acesso.' : 'Área não encontrada.'}</Alert><a className="underline min-h-11 inline-flex items-center" href={base} onClick={onLink}>Ver todas as áreas</a></div>;
  if (spec) { const Page = spec.page || OpsPage; return <Page key={`${t.tenant.id}:${spec.key}`} spec={spec} />; }
  const nav = NAV_GROUPS.map(([id, title]) => ({ id: id as string, title: title as string })), only = staff ? nav.find((g) => g.id === pick) : undefined, of = (a: AreaSpec) => (staff ? areaGroup(a.key) || 'apoio' : a.group);
  const shown = mine.filter((a) => (!only || of(a) === only.id) && (!q || plain(`${a.title} ${a.info} ${a.group}`).includes(plain(q)))), groups = staff ? nav.filter((g) => shown.some((a) => of(a) === g.id)) : [...new Set(shown.map((a) => a.group))].map((g) => ({ id: g, title: g }));
  return <div className="dk-page">
    <PageHead title={only ? only.title : staff ? 'Todas as áreas' : 'Serviços'} sub={only ? 'Áreas deste grupo ligadas para o seu acesso.' : 'Recursos ligados neste condomínio para o seu acesso.'} back={only ? { href: base, label: 'Todas as áreas' } : undefined} />
    {!mine.length ? <Alert>Nenhum recurso adicional ligado neste condomínio.</Alert> : <>
      {mine.length > 8 && <div className="max-w-xl"><SearchBox label="Buscar área" placeholder="Buscar por função" value={q} onChange={setQ} /></div>}
      {!shown.length && <EmptyState icon={SearchX} title="Nada encontrado" text={q ? `Nenhuma área com “${q}”.` : 'Nenhuma área deste grupo está ligada para o seu acesso.'} action={q ? <Button variant="secondary" onClick={() => setQ('')}>Limpar busca</Button> : undefined} />}
      {!staff && !q && t.hasModule('intercom') && <a href={`/c/${t.tenant.slug}/interfonia`} onClick={onLink} className="dk-area"><span className="dk-area-text"><strong>Interfone</strong><span>Fale com a portaria pelo aplicativo.</span></span><ChevronRight aria-hidden /></a>}
      {groups.map((g) => { const Icon = ICON[g.id]; return <section key={g.id} aria-label={g.title} className="space-y-3">{!only && <h2 className="font-semibold">{g.title}</h2>}<ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{shown.filter((a) => of(a) === g.id).map((a) => <li key={a.key}><a href={`${base}?a=${a.key}`} onClick={onLink} className="dk-area">{Icon && <span className="dk-tile" data-tone="blue" aria-hidden><Icon /></span>}<span className="dk-area-text"><strong>{a.title}</strong><span>{a.info}</span></span><ChevronRight aria-hidden /></a></li>)}</ul></section>; })}
    </>}
  </div>;
}
