// Simulador de faixas por unidades + quadro comparativo + serviços adicionais.
// Usado na landing (#planos) e em /planos. Valores vêm do catálogo publicado (servidor);
// este componente só classifica e exibe. Acessível: rótulos, aria-live, alvos ≥ 44 px, sem rolagem horizontal.
import React, { useId, useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import type { AddonService, PlanRow } from '../lib/catalog';
import { featureList } from '../lib/catalog';
import { brl, CYCLE_LABEL, CYCLE_MONTHS } from '../lib/format';
import { fmtUnits, MAX_OFFER_UNITS, monthlyCents, OfferTier, offerTierForUnits, parseUnits, perUnitCents, rangeLabel } from '../lib/tiers';
import { KioskPlanNote } from './KioskPilotForm';
import { COMODATO } from '../lib/tiers';

type Cycle = 'monthly' | 'quarterly' | 'yearly';

export interface TierPricingProps {
  /** Tabela de novas contratações (offerTiers). */
  tiers: OfferTier<PlanRow>[];
  addons?: AddonService[];
  cycle: Cycle;
  /** 0 = nenhuma quantidade válida informada. */
  units: number;
  onUnits: (n: number) => void;
  /** Ação principal da faixa selecionada (ex.: começar o mês grátis com o plano). */
  cta: (plan: PlanRow) => React.ReactNode;
  /** Ação acima da maior faixa (sob orçamento). */
  quoteCta: React.ReactNode;
  /** Ação por serviço adicional (ex.: pedir orçamento). */
  addonAction?: (a: AddonService) => React.ReactNode;
  headingLevel?: 'h2' | 'h3';
}

const cycleTotal = (p: PlanRow, c: Cycle) => p.prices.find((x) => x.cycle === c)?.amount_cents ?? null;

export function TierPricing({ tiers, addons = [], cycle, units, onUnits, cta, quoteCta, addonAction, headingLevel = 'h3' }: TierPricingProps) {
  const id = useId();
  const H = headingLevel;
  const ceiling = MAX_OFFER_UNITS;
  const plan = offerTierForUnits(units, tiers);
  const over = units > ceiling;
  const range = plan?.offer;
  const total = plan ? cycleTotal(plan, cycle) : null;
  const monthly = plan ? monthlyCents(plan) : null;
  const unitCents = plan ? perUnitCents(plan) : null;
  const features = useMemo(() => (plan ? featureList(plan) : []), [plan]);
  // Texto digitado que não é uma quantidade válida: fica no campo, sem enquadrar em nenhuma faixa.
  const [typed, setTyped] = useState('');
  const setUnits = (raw: string | number) => { setTyped(String(raw)); onUnits(parseUnits(raw)); };
  const live = over
    ? `${fmtUnits(units)} unidades: acima de ${fmtUnits(ceiling)}, plano sob orçamento.`
    : plan && monthly != null
      ? `${fmtUnits(units)} unidades: ${plan.name}, ${brl(monthly)} por mês, apenas ${brl(unitCents || 0)} por unidade no teto da faixa.`
      : units < 1 ? 'Informe um número inteiro de unidades, a partir de 1.' : '';

  return (
    <div className="space-y-8">
      <div className="rounded-2xl border border-line bg-surface p-4 sm:p-6 space-y-5">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem] sm:items-end">
          <div className="space-y-2 min-w-0">
            <label htmlFor={`${id}-range`} className="block font-semibold">Quantas unidades tem o condomínio?</label>
            <input id={`${id}-range`} type="range" min={1} max={ceiling + 1} step={1} value={Math.min(Math.max(units, 1), ceiling + 1)}
              onChange={(e) => setUnits(e.target.value)} aria-valuetext={units < 1 ? 'Nenhuma quantidade válida' : over ? `Mais de ${fmtUnits(ceiling)} unidades` : `${fmtUnits(units)} unidades`}
              className="w-full h-11 accent-[var(--pp-midnight)] cursor-pointer" />
            <div className="flex justify-between text-xs text-muted" aria-hidden><span>1</span><span>{fmtUnits(ceiling / 2)}</span><span>{fmtUnits(ceiling)}+</span></div>
          </div>
          <div>
            <label htmlFor={`${id}-num`} className="block text-sm font-medium mb-1">Número de unidades</label>
            <input id={`${id}-num`} type="number" inputMode="numeric" min={1} max={99999} value={units || typed} aria-invalid={units < 1}
              onChange={(e) => setUnits(e.target.value)}
              className="w-full min-h-11 rounded-xl border border-line bg-bg px-3 text-lg font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pp-midnight)]" />
          </div>
        </div>
        <div role="group" aria-label="Escolher faixa de unidades" className="flex flex-wrap gap-2">
          {tiers.map((t) => {
            const on = plan?.offer.number === t.offer.number;
            return <button key={t.offer.number} type="button" aria-pressed={on} aria-label={`${fmtUnits(t.offer.number)}: ${t.name}, ${rangeLabel(t.offer)}`} onClick={() => setUnits(t.offer.number)}
              className={`min-h-11 min-w-11 px-3 rounded-xl border text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pp-midnight)] ${on ? 'bg-midnight text-porcelain border-midnight' : 'border-line bg-bg hover:bg-surface-2'}`}>
              {fmtUnits(t.offer.number)}</button>;
          })}
          <button type="button" aria-pressed={over} onClick={() => setUnits(ceiling + 1)}
            className={`min-h-11 px-3 rounded-xl border text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pp-midnight)] ${over ? 'bg-midnight text-porcelain border-midnight' : 'border-line bg-bg hover:bg-surface-2'}`}>
            {fmtUnits(ceiling)}+</button>
        </div>
        <p className="sr-only" aria-live="polite">{live}</p>

        {over ? (
          <div className="rounded-2xl border-2 border-champagne bg-bg p-5 space-y-3">
            <H className="text-xl font-semibold">Acima de {fmtUnits(ceiling)} unidades: sob orçamento</H>
            <p className="text-sm text-muted">Condomínios e complexos maiores recebem proposta sob medida, com o sistema completo.</p>
            {quoteCta}
          </div>
        ) : units < 1 ? (
          <p className="rounded-2xl border border-line bg-bg p-5 text-sm">Informe um número inteiro de unidades, a partir de 1, para ver o plano indicado.</p>
        ) : plan && range && total != null && monthly != null && (
          <div className="rounded-2xl border-2 border-champagne bg-bg p-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="space-y-2 min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Plano indicado</p>
              <H className="text-2xl font-semibold">{plan.name}</H>
              <p className="text-sm">{rangeLabel(range)}</p>
              <p><span className="text-4xl font-semibold">{brl(cycle === 'monthly' ? total : Math.round(total / CYCLE_MONTHS[cycle]))}</span> <span className="text-muted">/mês</span></p>
              {cycle !== 'monthly' && <p className="text-sm text-muted">{brl(total)} a cada {CYCLE_MONTHS[cycle]} meses (ciclo {CYCLE_LABEL[cycle].toLowerCase()}, pago de uma vez); mensal: {brl(monthly)}.</p>}
              <p className="inline-flex rounded-full bg-surface-2 px-3 py-1 text-sm font-semibold">Apenas {brl(unitCents || 0)} por unidade/mês</p>
              <p className="flex w-fit rounded-xl border-2 border-champagne bg-surface px-3 py-2 text-sm font-semibold">{COMODATO.badge}</p>
              <p className="text-xs text-muted">Custo por unidade calculado no teto da faixa ({fmtUnits(range.max)} unidades). Valor após o mês grátis.</p>
              <div className="pt-2">{cta(plan)}</div>
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-sm">Sistema completo em todas as faixas</p>
              <ul className="mt-2 space-y-1.5 text-sm">{features.map((f) => <li key={f} className="flex gap-2"><Check className="w-4 h-4 mt-0.5 text-success shrink-0" aria-hidden />{f}</li>)}</ul>
              <KioskPlanNote className="mt-3" />
            </div>
          </div>
        )}
      </div>

      <div>
        <H className="text-xl font-semibold">Compare as faixas</H>
        <table className="mt-3 w-full text-sm border-collapse">
          <caption className="sr-only">Planos por faixa de unidades, mensalidade{cycle !== 'monthly' ? ` e valor do ciclo ${CYCLE_LABEL[cycle].toLowerCase()}` : ''}</caption>
          <thead><tr className="text-left text-muted border-b border-line">
            <th scope="col" className="py-2 pr-2 font-medium">Plano</th>
            <th scope="col" className="py-2 pr-2 font-medium">Unidades</th>
            <th scope="col" className="py-2 pr-2 font-medium">Mensal</th>
            <th scope="col" className="py-2 pr-2 font-medium hidden sm:table-cell">Por unidade</th>
            <th scope="col" className="py-2 pr-2 font-medium hidden lg:table-cell">Celular (comodato)</th>
            {cycle !== 'monthly' && <th scope="col" className="py-2 pr-2 font-medium hidden md:table-cell">{CYCLE_LABEL[cycle]}</th>}
            <th scope="col" className="py-2 font-medium"><span className="sr-only">Ação</span></th>
          </tr></thead>
          <tbody>
            {tiers.map((t) => {
              const r = t.offer; const m = monthlyCents(t); const on = plan?.offer.number === t.offer.number; const c = cycleTotal(t, cycle);
              return (
                <tr key={t.offer.number} className={`border-b border-line ${on ? 'bg-surface-2' : ''}`} aria-current={on ? 'true' : undefined}>
                  <th scope="row" className="py-2 pr-2 font-semibold whitespace-nowrap">{t.name}</th>
                  <td className="py-2 pr-2 whitespace-nowrap">{r.min === r.max ? fmtUnits(r.max) : `${fmtUnits(r.min)}–${fmtUnits(r.max)}`}</td>
                  <td className="py-2 pr-2 whitespace-nowrap">{m != null ? brl(m) : '—'}<span className="block text-xs text-muted sm:hidden">{brl(perUnitCents(t) || 0)}/un.</span></td>
                  <td className="py-2 pr-2 hidden sm:table-cell">{brl(perUnitCents(t) || 0)}</td>
                  <td className="py-2 pr-2 hidden lg:table-cell">📱 1 incluso</td>
                  {cycle !== 'monthly' && <td className="py-2 pr-2 hidden md:table-cell whitespace-nowrap">{c != null ? brl(c) : '—'}</td>}
                  <td className="py-1 text-right">
                    <button type="button" onClick={() => setUnits(t.offer.number)} aria-label={`Selecionar ${t.name}`} aria-pressed={on}
                      className={`min-h-11 px-3 rounded-xl text-sm font-semibold border focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pp-midnight)] ${on ? 'bg-midnight text-porcelain border-midnight' : 'border-line hover:bg-surface-2'}`}>
                      {on ? 'Selecionado' : 'Selecionar'}</button>
                  </td>
                </tr>
              );
            })}
            <tr className="border-b border-line">
              <th scope="row" className="py-2 pr-2 font-semibold">Acima de {fmtUnits(ceiling)}</th>
              <td className="py-2 pr-2">{fmtUnits(ceiling + 1)}+</td>
              <td className="py-2 pr-2" colSpan={1}>Sob orçamento</td>
              <td className="hidden sm:table-cell" />
              <td className="hidden lg:table-cell">Sob orçamento</td>
              {cycle !== 'monthly' && <td className="hidden md:table-cell" />}
              <td className="py-1 text-right"><button type="button" onClick={() => setUnits(ceiling + 1)} aria-pressed={over}
                className="min-h-11 px-3 rounded-xl text-sm font-semibold border border-line hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pp-midnight)]">Selecionar</button></td>
            </tr>
          </tbody>
        </table>
        <p className="mt-3 rounded-xl border border-line bg-surface p-3 text-sm"><strong>{COMODATO.badge} em todas as faixas.</strong> {COMODATO.note}</p>
        <p className="mt-2 text-xs text-muted">Valores após o mês grátis. Trimestral: 5% de desconto; anual: 15%, pagos de uma vez por link (Pix ou cartão), sem débito automático. Se o condomínio passar do teto da faixa, o cadastro continua liberado e o plano é reenquadrado a partir do ciclo seguinte, com aviso prévio.</p>
      </div>

      {addons.length > 0 && (
        <div>
          <H className="text-xl font-semibold">Serviços Adicionais (Opcionais)</H>
          <p className="text-sm text-muted mt-1">Não fazem parte da mensalidade. Os de valor fixo são pagos uma única vez, em pedido separado.</p>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {addons.map((a) => (
              <li key={a.code} className="rounded-2xl border border-line bg-surface p-4 flex flex-col gap-2">
                <p className="font-semibold">{a.name}</p>
                {a.description && <p className="text-sm text-muted">{a.description}</p>}
                <p className="text-sm font-semibold mt-auto">{a.pricing === 'fixed' && a.amount_cents ? `${brl(a.amount_cents)} · pagamento único` : 'Sob orçamento'}</p>
                {addonAction?.(a)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
