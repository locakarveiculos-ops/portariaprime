import React from 'react';
import { Activity, Building2, CalendarCheck, CalendarX, ClipboardList, Info, MailWarning, MessagesSquare, TriangleAlert, Wallet } from 'lucide-react';
import { brl } from '../../lib/format';
import { Card } from '../../components/ui';
import type { Row } from './platform-model';
import art from './grafite-condominios.svg';

const OPERATION: [string, string, React.ElementType][] = [
  ['jobs_failed', 'danger', MailWarning], ['incidents_open', 'warning', TriangleAlert], ['orders_pending', 'info', ClipboardList], ['contacts_total', 'success', MessagesSquare],
];
const TRIALS: [string, string, React.ElementType][] = [['trial_active', 'success', CalendarCheck], ['trial_expired', 'warning', CalendarX]];

/** Visão geral: os mesmos indicadores do servidor. Indicador que o papel não recebe (nulo) continua sem aparecer. */
export default function OverviewPanel({ overview, metrics }: { overview: Row; metrics: [string, string][] }) {
  const label = Object.fromEntries(metrics);
  const has = (key: string) => overview[key] != null;
  const value = (key: string) => key === 'paid_cents' ? brl(Number(overview[key])) : String(overview[key]);
  const operation = OPERATION.filter(([key]) => has(key)), trials = TRIALS.filter(([key]) => has(key));
  const tenants = has('tenants_total') || has('tenants_active');
  const main = tenants || trials.length > 0 || has('paid_cents');
  return <>
    <div className="sa-overview" data-single={!main || !operation.length || undefined}>
      {main && <div className="sa-overview-main">
        {tenants && <Card className="sa-hero">
          <div className="sa-hero-text">
            {has('tenants_total') && <><p className="sa-label sa-strong"><Building2 aria-hidden />{label.tenants_total}</p><p className="sa-value sa-value-xl">{value('tenants_total')}</p></>}
            {has('tenants_active') && <p className="sa-hero-active"><span>{label.tenants_active}</span><strong className="sa-value" data-tone="success">{value('tenants_active')}</strong></p>}
          </div>
          <img src={art} alt="" width={420} height={284} />
        </Card>}
        {trials.length > 0 && <div className="sa-trials">{trials.map(([key, tone, Icon]) => <Card key={key}><p className="sa-label"><Icon aria-hidden data-tone={tone} />{label[key]}</p><p className="sa-value sa-value-lg">{value(key)}</p></Card>)}</div>}
        {has('paid_cents') && <Card className="sa-paid"><span className="sa-chip" data-tone="accent" aria-hidden><Wallet /></span><p className="sa-label">{label.paid_cents}</p><p className="sa-value sa-value-lg">{value('paid_cents')}</p></Card>}
      </div>}
      {operation.length > 0 && <Card className="sa-operation">
        <h3 className="sa-panel-title"><Activity aria-hidden />Operação</h3>
        <dl>{operation.map(([key, tone, Icon]) => <div key={key}><dt><span className="sa-chip" data-tone={tone} aria-hidden><Icon /></span>{label[key]}</dt><dd className="sa-value" data-tone={tone}>{value(key)}</dd></div>)}</dl>
      </Card>}
    </div>
    <p className="sa-footnote"><Info aria-hidden />Totais operacionais representam o estado atual; pagamento confirmado respeita o período selecionado. Nenhum valor é estimado.</p>
  </>;
}
