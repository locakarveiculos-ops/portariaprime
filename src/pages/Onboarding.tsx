import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft } from 'lucide-react';
import { api, friendly, rpc } from '../lib/api';
import { AddonService, loadAddons, loadCatalog, featureList, PlanRow } from '../lib/catalog';
import { fmtUnits, MAX_OFFER_UNITS, offerForCode, offerTierForUnits, offerTiers, parseUnits, perUnitCents, rangeLabel } from '../lib/tiers';
import { brl, CYCLE_LABEL, dateTime } from '../lib/format';
import { navigate, onLink, query } from '../lib/router';
import { useSession } from '../lib/session';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '../components/ui';
import { PortariaPrimeLogo } from '../components/Brand';
import { KioskPlanNote } from '../components/KioskPilotForm';
import { track } from '../lib/funnel';

const slugify = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);

const TIMEZONES = ['America/Sao_Paulo', 'America/Manaus', 'America/Cuiaba', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Bahia', 'America/Porto_Velho', 'America/Rio_Branco', 'America/Noronha'];
const STEPS = ['Condomínio', 'Plano', 'Revisão', 'Pronto'];
type Cycle = 'monthly' | 'quarterly' | 'yearly';
type Draft = { name: string; slug: string; document: string; phone: string; timezone: string; plan: string; cycle: Cycle; units: string; addons: string };
type Tenant = { tenant_id: string; slug: string; name: string; plan: string; cycle: Cycle; status: string; trial_started_at: string; trial_ends_at: string };
type State = { draft: { step: number; data: Partial<Draft>; request_id: string; updated_at: string } | null; tenant: Tenant | null; now: string; trial_end_preview: string };

/** CPF/CNPJ: dígitos verificadores (o servidor confere tamanho e unicidade). */
export function validDocument(raw: string) {
  const d = raw.replace(/\D/g, '');
  if (/^(\d)\1+$/.test(d)) return false;
  const dv = (base: string, w: number[]) => { const s = base.split('').reduce((a, c, i) => a + +c * w[i], 0) % 11; return s < 2 ? 0 : 11 - s; };
  if (d.length === 11) return dv(d.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[9] && dv(d.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[10];
  if (d.length === 14) return dv(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[12] && dv(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === +d[13];
  return false;
}

/**
 * Cadastro do condomínio em etapas (dados → plano → revisão → ativação do mês grátis).
 * O rascunho vive no servidor (onboarding_save/onboarding_state): avançar, voltar, F5 ou outro
 * aparelho retomam a etapa certa. A ativação usa o request_id do rascunho em provision_tenant
 * (idempotente): duplo clique, retry ou refresh nunca criam dois condomínios.
 */
export function OnboardingPage() {
  const { ctx, refresh } = useSession();
  const [plans, setPlans] = useState<PlanRow[] | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [step, setStep] = useState(1);
  const [f, setF] = useState<Draft>({ name: '', slug: '', document: '', phone: '', timezone: 'America/Sao_Paulo', plan: query('plano') || '', cycle: (query('ciclo') as Cycle) || 'monthly',
    units: String(parseUnits(query('unidades')) || offerForCode(query('plano'))?.number || ''), addons: '' });
  const [addons, setAddons] = useState<AddonService[]>([]);
  const [addonPay, setAddonPay] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugFree, setSlugFree] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [terms, setTerms] = useState(false); // nunca pré-marcado
  const activating = useRef(false);

  // "Cadastrar outro condomínio" é intenção explícita; lida uma vez (a URL é limpa para o F5 não reiniciar).
  const [fresh, setFresh] = useState(() => query('novo') === '1');
  const load = async (another = fresh) => {
    setError(null);
    try {
      let [p, s] = await Promise.all([loadCatalog(), rpc<State>('onboarding_state', { p_timezone: f.timezone })]);
      loadAddons().then(setAddons);
      // Rascunho novo; o condomínio já criado não é tocado.
      if (s.tenant && another) { await rpc('onboarding_reset'); s = await rpc<State>('onboarding_state', { p_timezone: f.timezone }); }
      if (query('novo')) history.replaceState(null, '', '/onboarding');
      setPlans(p);
      setState(s);
      if (s.tenant) { setStep(4); return; }
      if (s.draft) {
        setF((cur) => ({ ...cur, ...s.draft!.data }));
        if (s.draft.data.slug) setSlugTouched(true);
        setStep(Math.min(s.draft.step, 3));
      }
    } catch (e: any) { setError(friendly(e)); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!slugTouched) setF((c) => ({ ...c, slug: slugify(c.name) })); }, [f.name, slugTouched]);
  useEffect(() => {
    if (!/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(f.slug)) { setSlugFree(null); return; }
    const t = setTimeout(() => { rpc<boolean>('slug_available', { p_slug: f.slug }).then(setSlugFree).catch(() => setSlugFree(null)); }, 400);
    return () => clearTimeout(t);
  }, [f.slug]);

  const selectable = useMemo(() => offerTiers(plans || []), [plans]);
  const unitsN = Number(f.units) || 0;
  // A faixa segue as unidades informadas; sem número, vale o plano da URL (ou a primeira faixa).
  const chosen = (f.units ? offerTierForUnits(unitsN, selectable) : selectable.find((p) => p.code === f.plan) || selectable[0]) || null;
  const overTiers = unitsN > MAX_OFFER_UNITS;
  const price = chosen?.prices.find((p) => p.cycle === f.cycle);
  const picked = (f.addons || '').split(',').filter(Boolean);
  const fixedPicked = addons.filter((a) => a.pricing === 'fixed' && picked.includes(a.code));
  const quotePicked = addons.filter((a) => a.pricing === 'quote' && picked.includes(a.code));
  const addonsTotal = fixedPicked.reduce((t, a) => t + (a.amount_cents || 0), 0);
  const toggleAddon = (code: string) => setF((x) => {
    const set = new Set((x.addons || '').split(',').filter(Boolean));
    if (set.has(code)) set.delete(code); else set.add(code);
    return { ...x, addons: [...set].join(',') };
  });

  if (ctx && !ctx.email_verified) {
    return <Shell step={1}><Alert tone="warning">Confirme seu e-mail pelo link enviado e entre novamente para cadastrar o condomínio.</Alert></Shell>;
  }

  /** Grava o rascunho no servidor e avança. Falha de rede mantém a etapa e os campos. */
  const save = async (next: number) => {
    setSaving('saving'); setError(null);
    try {
      const { document: _d, ...rest } = f;
      const d = await rpc<{ step: number; request_id: string; updated_at: string }>('onboarding_save', { p_step: next, p_data: { ...rest, document: f.document.replace(/\D/g, '') } });
      setState((s) => s && { ...s, draft: { ...d, data: f } });
      setSaving('saved'); setStep(next); window.scrollTo(0, 0);
    } catch (e: any) { setSaving('idle'); setError(friendly(e)); }
  };

  const next1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validDocument(f.document)) return setError('CNPJ ou CPF inválido. Confira os dígitos.');
    if (slugFree === false) return setError('Este endereço já está em uso. Escolha outro.');
    void save(2);
  };

  const activate = async () => {
    if (activating.current || !chosen || !price || !terms || !state?.draft) return;
    activating.current = true; setBusy(true); setError(null);
    try {
      const r = await rpc<{ slug: string; tenant_id: string; replayed: boolean }>('provision_tenant', {
        p_request_id: state.draft!.request_id, p_name: f.name.trim(), p_slug: f.slug, p_document: f.document, p_timezone: f.timezone,
        p_plan_code: chosen.code, p_cycle: f.cycle, p_contact_phone: f.phone || null,
      });
      // Aceite dos termos do TESTE (não é contrato de compra). Falha aqui não desfaz o condomínio.
      await rpc('record_trial_consent', { p_tenant: r.tenant_id }).catch((e) => console.warn('consentimento', e));
      // Serviços sob orçamento: pedido à equipe comercial (falha aqui não desfaz o condomínio).
      if (quotePicked.length) await rpc('addon_interest_register', { p_tenant: r.tenant_id, p_codes: quotePicked.map((a) => a.code), p_note: null }).catch((e) => console.warn('orçamento', e));
      if (!r.replayed) track('trial_started', chosen.code);
      await refresh();
      const s = await rpc<State>('onboarding_state', { p_timezone: f.timezone });
      setState(s); setStep(4); window.scrollTo(0, 0);
    } catch (err: any) {
      setError(friendly(err));
    } finally { setBusy(false); activating.current = false; }
  };

  if (error && !state) return <Shell step={step}><Alert tone="danger">{error}</Alert><Button className="mt-4" onClick={() => load()}>Tentar novamente</Button></Shell>;
  if (!plans || !state) return <Shell step={step}><Skeleton /></Shell>;
  const payAddons = async (tenantId: string) => {
    setAddonPay({ busy: true, error: null });
    try {
      const r = await api<{ checkoutUrl?: string; error?: string }>('/api/billing/addon_checkout', { tenantId, codes: fixedPicked.map((a) => a.code) });
      if (r.checkoutUrl) { location.href = r.checkoutUrl; return; }
      setAddonPay({ busy: false, error: r.error || 'Não foi possível gerar o pagamento agora.' });
    } catch (e: any) { setAddonPay({ busy: false, error: friendly(e) }); }
  };
  if (step === 4 && state.tenant) return <Shell step={4}><Success t={state.tenant} addons={fixedPicked} total={addonsTotal} quotes={quotePicked}
    paying={addonPay.busy} payError={addonPay.error} onPay={() => payAddons(state.tenant!.tenant_id)} /></Shell>;
  const admin = ctx?.tenants.find((t) => t.role === 'admin' && t.tenant_status === 'active');
  if (admin && !state.draft && !fresh) return (
    <Shell step={1}><Card className="max-w-xl space-y-3">
      <h1 className="text-xl font-semibold">Você já administra o {admin.name}</h1>
      <p className="text-sm text-muted">Seu teste ou assinatura continua por lá. Quer cadastrar outro condomínio?</p>
      <div className="flex flex-col sm:flex-row gap-3"><Button onClick={() => navigate(`/c/${admin.slug}/painel`, true)}>Acessar meu painel</Button>
        <Button variant="secondary" onClick={() => setFresh(true)}>Cadastrar outro condomínio</Button></div>
    </Card></Shell>
  );
  if (selectable.length === 0) return <Shell step={step}><Alert tone="warning">Nenhum plano foi publicado para contratação. O administrador da plataforma precisa revisar e publicar o catálogo.</Alert><Button variant="secondary" className="mt-4" onClick={() => load()}>Verificar novamente</Button></Shell>;

  const back = () => { setError(null); setStep(step - 1); window.scrollTo(0, 0); };
  const summary = chosen && price && (
    <Card className="space-y-2 text-sm">
      <p className="font-semibold">Resumo financeiro</p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        <dt>{chosen.name} · {CYCLE_LABEL[f.cycle]} <span className="block text-xs text-muted">{rangeLabel(chosen.offer)}</span></dt>
        <dd className="text-right font-semibold">{brl(price.amount_cents)}<span className="block text-xs font-normal text-muted">{f.cycle === 'monthly' ? 'por mês' : 'por ciclo'}</span></dd>
        <dt className="text-muted">Mensalidade hoje (mês grátis)</dt><dd className="text-right">{brl(0)}</dd>
        {fixedPicked.map((a) => <React.Fragment key={a.code}><dt>{a.name} <span className="block text-xs text-muted">pagamento único, pedido separado</span></dt><dd className="text-right">{brl(a.amount_cents || 0)}</dd></React.Fragment>)}
        {fixedPicked.length > 0 && <><dt className="font-semibold border-t border-line pt-1">Serviços adicionais (pagar agora)</dt><dd className="text-right font-semibold border-t border-line pt-1">{brl(addonsTotal)}</dd></>}
        {quotePicked.map((a) => <React.Fragment key={a.code}><dt>{a.name}</dt><dd className="text-right text-muted">sob orçamento</dd></React.Fragment>)}
      </dl>
      <p>Mensalidade só depois do mês grátis: <strong>{brl(price.amount_cents)}</strong> por ciclo {CYCLE_LABEL[f.cycle].toLowerCase()}{perUnitCents(chosen) ? ` (apenas ${brl(perUnitCents(chosen)!)} por unidade/mês no teto da faixa)` : ''}.</p>
      <p className="text-muted">Teste até <strong>{dateTime(state.trial_end_preview, f.timezone)}</strong> (um mês de calendário contado pelo servidor no momento da ativação).</p>
      <p className="text-muted">Sem cartão e sem cobrança durante o teste. Ao final, geramos o link de pagamento — sem débito automático. Cancele quando quiser em Assinatura.</p>
      <ul className="pt-2 space-y-1">{featureList(chosen).map((x) => <li key={x} className="flex gap-2"><Check className="w-4 h-4 text-success shrink-0 mt-0.5" />{x}</li>)}</ul>
      <KioskPlanNote />
    </Card>
  );

  return (
    <Shell step={step}>
      {step === 1 && (
        <form onSubmit={next1} className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div>
            <h1 className="text-2xl font-semibold">Dados do condomínio</h1>
            <p className="text-muted mt-1">Conectado como <strong>{ctx?.email}</strong>. Só o necessário para criar o ambiente — o resto você configura depois.</p>
            <Card className="mt-6 space-y-4">
              <Field label="Nome do condomínio"><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} autoFocus /></Field>
              <Field label="Endereço no sistema" hint={slugFree === false ? undefined : `Seu condomínio ficará em ${location.host}/c/${f.slug || '…'}`} error={slugFree === false ? 'Este endereço já está em uso. Escolha outro.' : null}>
                <Input required pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]" value={f.slug} onChange={(e) => { setSlugTouched(true); setF({ ...f, slug: slugify(e.target.value) }); }} />
              </Field>
              <Field label="CNPJ do condomínio (ou CPF do responsável)" hint="Garante um mês grátis por condomínio." error={f.document.replace(/\D/g, '').length >= 11 && !validDocument(f.document) ? 'Documento inválido.' : null}>
                <Input required inputMode="numeric" autoComplete="off" value={f.document} onChange={(e) => setF({ ...f, document: e.target.value })} />
              </Field>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="Telefone de contato (opcional)"><Input type="tel" autoComplete="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
                <Field label="Fuso horário"><Select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</Select></Field>
              </div>
              {error && <Alert tone="danger">{error}</Alert>}
              <Nav saving={saving} next="Escolher o plano" />
            </Card>
          </div>
          <aside className="space-y-3 text-sm">
            <Card><p className="font-semibold">Como funciona o teste</p><p className="text-muted mt-1">Um mês de calendário grátis, sem cartão. Você escolhe o plano que valerá depois e só paga se quiser continuar.</p></Card>
            <Card><p className="font-semibold">Seus dados ficam salvos</p><p className="text-muted mt-1">Pode fechar e voltar depois: o cadastro continua de onde parou.</p></Card>
          </aside>
        </form>
      )}

      {step === 2 && (
        <form onSubmit={(e) => { e.preventDefault(); void save(3); }} className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div>
            <h1 className="text-2xl font-semibold">Plano após o teste</h1>
            <p className="text-muted mt-1">Nada é cobrado agora. Você pode trocar o plano e a periodicidade até a confirmação — e depois, em Assinatura.</p>
            <Card className="mt-6 space-y-3">
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1" role="radiogroup" aria-label="Periodicidade">
                {(['monthly', 'quarterly', 'yearly'] as const).map((c) => (
                  <button type="button" key={c} role="radio" aria-checked={f.cycle === c} onClick={() => setF({ ...f, cycle: c })}
                    className={`min-h-10 rounded-lg text-sm font-medium ${f.cycle === c ? 'bg-surface shadow text-text' : 'text-muted'}`}>{CYCLE_LABEL[c]}</button>
                ))}
              </div>
              <Field label="Número de unidades do condomínio" hint="A faixa do plano é definida pelas unidades ativas. Se passar do teto, o cadastro continua e o plano é reenquadrado no ciclo seguinte.">
                <Input required type="number" inputMode="numeric" min={1} max={99999} value={f.units} onChange={(e) => setF({ ...f, units: e.target.value.replace(/\D/g, '').slice(0, 5) })} />
              </Field>
              <div role="group" aria-label="Escolher faixa de unidades" className="flex flex-wrap gap-2">
                {selectable.map((p) => <button key={p.offer.number} type="button" aria-pressed={chosen?.offer.number === p.offer.number} aria-label={`${fmtUnits(p.offer.number)}: ${p.name}, ${rangeLabel(p.offer)}`} onClick={() => setF({ ...f, units: String(p.offer.number), plan: p.code })}
                  className={`min-h-11 min-w-11 px-3 rounded-xl border text-sm font-semibold ${chosen?.offer.number === p.offer.number ? 'bg-midnight text-porcelain border-midnight' : 'border-line hover:bg-surface-2'}`}>{fmtUnits(p.offer.number)}</button>)}
              </div>
              <p aria-live="polite" className="text-sm">{overTiers
                ? <>Acima de {fmtUnits(MAX_OFFER_UNITS)} unidades o plano é <strong>sob orçamento</strong>. <a className="underline" href="/#contato">Fale com a equipe comercial</a>.</>
                : chosen && price ? <>Plano indicado: <strong>{chosen.name}</strong> ({rangeLabel(chosen.offer)}) — {brl(price.amount_cents)} {f.cycle === 'monthly' ? 'por mês' : `por ciclo ${CYCLE_LABEL[f.cycle].toLowerCase()}`}.</> : 'Informe o número de unidades.'}</p>
              {addons.length > 0 && <fieldset className="space-y-2 pt-2 border-t border-line">
                <legend className="font-semibold pt-2">Serviços adicionais (opcionais)</legend>
                <p className="text-xs text-muted">Os de valor fixo são cobrados uma única vez, em pedido separado da mensalidade, logo após a ativação. Os sob orçamento viram um pedido para a equipe comercial.</p>
                {addons.map((a) => <label key={a.code} className="flex gap-3 items-start min-h-11 text-sm cursor-pointer">
                  <input type="checkbox" className="mt-1 w-5 h-5 shrink-0" checked={picked.includes(a.code)} onChange={() => toggleAddon(a.code)} />
                  <span><strong>{a.name}</strong> — {a.pricing === 'fixed' && a.amount_cents ? `${brl(a.amount_cents)}, pagamento único` : 'sob orçamento (tenho interesse)'}{a.description && <span className="block text-muted">{a.description}</span>}</span>
                </label>)}
              </fieldset>}
              {error && <Alert tone="danger">{error}</Alert>}
              <Nav saving={saving} next="Revisar e ativar" onBack={back} disabled={!chosen || !price || overTiers} />
            </Card>
          </div>
          <aside>{summary}</aside>
        </form>
      )}

      {step === 3 && chosen && price && (
        <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div>
            <h1 className="text-2xl font-semibold">Revise e ative o mês grátis</h1>
            <p className="text-muted mt-1">Confira os dados. A ativação cria o condomínio e inicia o teste na hora.</p>
            <Card className="mt-6 space-y-4">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                {([['Condomínio', f.name], ['Endereço', `${location.host}/c/${f.slug}`], ['Documento', f.document], ['Responsável', ctx?.email], ['Telefone', f.phone || '—'], ['Fuso horário', f.timezone],
                  ['Plano', `${chosen.name} (${rangeLabel(chosen.offer)})`], ['Unidades informadas', f.units || '—'], ['Periodicidade', CYCLE_LABEL[f.cycle]], ['Duração do teste', 'Um mês de calendário, sem cartão'],
                  ['Serviços adicionais', [...fixedPicked, ...quotePicked].map((a) => a.name).join(', ') || 'Nenhum']] as [string, string | undefined][])
                  .map(([k, v]) => <React.Fragment key={k}><dt className="text-muted">{k}</dt><dd className="font-medium break-words">{v}</dd></React.Fragment>)}
              </dl>
              <label className="flex gap-3 items-start text-sm">
                <input type="checkbox" className="mt-1 w-5 h-5 shrink-0" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
                <span>Li e aceito os <a href="/termos" target="_blank" className="underline">Termos de uso</a> e a <a href="/privacidade" target="_blank" className="underline">Política de privacidade</a> para o período de teste. A contratação paga tem contrato próprio.</span>
              </label>
              {error && <Alert tone="danger">{error}</Alert>}
              <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-between pt-2">
                <Button type="button" variant="ghost" onClick={back} disabled={busy}><ChevronLeft className="w-4 h-4" /> Voltar e editar</Button>
                <Button type="button" onClick={activate} loading={busy} disabled={!terms || busy} className="sm:min-w-64">{busy ? 'Ativando…' : 'Confirmar e ativar mês grátis'}</Button>
              </div>
            </Card>
          </div>
          <aside>{summary}</aside>
        </div>
      )}
    </Shell>
  );
}

function Nav({ saving, next, onBack, disabled }: { saving: string; next: string; onBack?: () => void; disabled?: boolean }) {
  return (
    <div className="flex flex-col-reverse sm:flex-row gap-3 sm:items-center sm:justify-between pt-2">
      {onBack ? <Button type="button" variant="ghost" onClick={onBack}><ChevronLeft className="w-4 h-4" /> Voltar</Button> : <span />}
      <div className="flex items-center gap-3 sm:justify-end">
        <span className="text-xs text-muted" aria-live="polite">{saving === 'saving' ? 'Salvando…' : saving === 'saved' ? 'Salvo' : ''}</span>
        <Button type="submit" loading={saving === 'saving'} disabled={disabled} className="flex-1 sm:flex-none sm:min-w-48">{next}</Button>
      </div>
    </div>
  );
}

function Success({ t, addons, total, quotes, paying, payError, onPay }: { t: Tenant; addons: AddonService[]; total: number; quotes: AddonService[]; paying: boolean; payError: string | null; onPay: () => void }) {
  const url = `${location.origin}/c/${t.slug}`;
  return (
    <div className="max-w-2xl mx-auto text-center">
      <span className="mx-auto grid place-items-center w-16 h-16 rounded-full bg-success/10 text-success"><Check className="w-8 h-8" aria-hidden /></span>
      <h1 className="mt-4 text-3xl font-semibold">Seu condomínio está pronto!</h1>
      <p className="mt-2 text-muted">O mês grátis do <strong>{t.name}</strong> começou. Nada será cobrado sem a sua confirmação.</p>
      <Card className="mt-6 text-left">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {([['Condomínio', t.name], ['Plano após o teste', `${t.plan} · ${CYCLE_LABEL[t.cycle]}`], ['Início do teste', dateTime(t.trial_started_at)], ['Fim do teste', dateTime(t.trial_ends_at)], ['Endereço', url]] as [string, string][])
            .map(([k, v]) => <React.Fragment key={k}><dt className="text-muted">{k}</dt><dd className="font-medium break-all">{v}</dd></React.Fragment>)}
        </dl>
      </Card>
      {addons.length > 0 && <Card className="mt-3 text-left text-sm space-y-2">
        <p className="font-semibold">Serviços adicionais escolhidos</p>
        <ul>{addons.map((a) => <li key={a.code} className="flex justify-between gap-2"><span>{a.name}</span><span>{brl(a.amount_cents || 0)}</span></li>)}</ul>
        <p>Total (pagamento único, separado da mensalidade e do mês grátis): <strong>{brl(total)}</strong>.</p>
        <Button onClick={onPay} loading={paying}>Pagar serviços adicionais ({brl(total)})</Button>
        <p className="text-xs text-muted">Você será levado ao checkout seguro do Asaas (Pix ou cartão). Também é possível pagar depois em Configurações › Plano e assinatura.</p>
        {payError && <Alert tone="warning">{payError}</Alert>}
      </Card>}
      {quotes.length > 0 && <Card className="mt-3 text-left text-sm"><p>Pedido de orçamento enviado à equipe comercial: <strong>{quotes.map((a) => a.name).join(', ')}</strong>.</p></Card>}
      <Card className="mt-3 text-left text-sm">
        <p className="font-semibold">Próximos passos recomendados</p>
        <ol className="mt-2 list-decimal pl-5 space-y-1 text-muted">
          <li>Identidade visual: logo e cores do condomínio.</li>
          <li>Portaria e locais de guarda (estantes e prateleiras).</li>
          <li>Unidades e convite da equipe da portaria.</li>
          <li>Divulgação do portal aos moradores.</li>
        </ol>
      </Card>
      <Button className="mt-6 w-full sm:w-auto sm:min-w-64" onClick={() => navigate(`/c/${t.slug}/configuracoes?inicio=1`, true)}>Acessar meu painel</Button>
      <p className="mt-4 text-xs text-muted">Precisa cadastrar outro condomínio? <a href="/app" onClick={onLink} className="underline">Veja seus condomínios</a>.</p>
    </div>
  );
}

function Skeleton() {
  return <div className="grid gap-6 lg:grid-cols-[1fr_360px] animate-pulse" aria-busy><div className="space-y-4"><div className="h-8 w-2/3 rounded bg-surface-2" /><div className="h-72 rounded-2xl bg-surface-2" /></div><div className="h-40 rounded-2xl bg-surface-2" /></div>;
}

function Shell({ step, children }: { step: number; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-bg">
      <header className="border-b border-line bg-surface"><div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between"><a href="/" onClick={onLink} aria-label="Portaria Prime"><PortariaPrimeLogo className="h-8 w-auto" /></a><span className="text-xs text-muted hidden sm:inline">Primeiro mês grátis · sem cartão</span></div></header>
      <main className="max-w-6xl mx-auto px-4 py-8">
        <ol className="mb-8 flex gap-2 text-xs sm:text-sm" aria-label="Etapas do cadastro">
          {STEPS.map((s, i) => { const n = i + 1; const on = n === step; const done = n < step; return (
            <li key={s} aria-current={on ? 'step' : undefined} className={`flex-1 border-t-2 pt-2 ${on ? 'border-secondary text-text font-semibold' : done ? 'border-success text-muted' : 'border-line text-muted'}`}>{done ? '✓ ' : `${n}. `}{s}</li>
          ); })}
        </ol>
        {children}
      </main>
    </div>
  );
}
