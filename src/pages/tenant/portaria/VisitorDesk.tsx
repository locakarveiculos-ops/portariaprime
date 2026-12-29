import React, { useEffect, useState } from 'react';
import { LogOut, Package, PackageCheck, ScanQrCode, ShieldCheck, Ticket, UserRoundPlus, UsersRound, X } from 'lucide-react';
import { newKey, rpc } from '../../../lib/api';
import { useTenant } from '../../../lib/tenant';
import { navigate, useQuery } from '../../../lib/router';
import { dateTime } from '../../../lib/format';
import { Alert, Badge, Button, Field, Input, Modal, Spinner, toast, useAction } from '../../../components/ui';
import { Chip, ConfirmDialog, DeskAction, DeskActions, EmptyState, Facts, FilterSelect, matches, NoResults, Note, PageHead, Panel, Person, SearchBox, type DeskTone } from '../../../components/desk';
import { QrCodeScanner } from '../../../components/QrCodeScanner';
import { Related } from '../../../ops/Related';
import { PostPicker } from '../../../ops/PostPicker';
import { visitSection } from '../nav';
import { AccessPointsTab, BlockedTab, CHANNEL, EntryModal, HistoryTab, IncidentsTab, LinkParcelsModal } from './ConciergeParts';
import { ExitDialog, type Leaving } from './ExitDialog';
import { entered, Identity, KindChip, stay, VISIT_KIND, visitKind } from './visit';

export interface Pass { id: string; unit_id: string; unit: string; visitor_name: string; kind: string; notes: string | null; valid_from: string; valid_until: string; uses: number; max_uses: number; status: string;
  window?: string | null; vehicle_plate?: string | null }
export interface Visit { id: string; unit: string; visitor_name: string; kind: string; method: string; checked_in_at: string; checked_out_at: string | null; authorized_by_name: string | null;
  vehicle_plate?: string | null; overstay?: boolean; checked_in_by_name?: string | null; channel?: string | null }

const KINDS: [string, string][] = [['', 'Todos'], ...Object.entries(VISIT_KIND).map(([k, [l]]) => [k, l] as [string, string])];
const PASS: Record<string, [string, DeskTone]> = { active: ['Válido', 'sea'], later: ['Agendado', 'blue'], used: ['Usado', 'neutral'], expired: ['Vencido', 'amber'], revoked: ['Cancelado', 'red'] };
/** Situação mostrada: a do servidor; válido que ainda não começou aparece como agendado. */
const passState = (p: Pass) => (p.status === 'active' && Date.parse(p.valid_from) > Date.now() ? 'later' : p.status);

/**
 * Visitantes na portaria e no painel do síndico. Cada seção tem endereço próprio (?aba=): atendimento, convites, ocorrências,
 * histórico, portões e câmeras, bloqueios. As ações de chegada só aparecem no atendimento. Registrar a entrada não abre portão.
 */
export function VisitorDesk({ data, error, load, onInvite }: { data: { passes: Pass[]; visits: Visit[] } | null; error: string | null; load: () => Promise<unknown>; onInvite: () => void }) {
  const t = useTenant(), section = visitSection(useQuery('aba'), t), newCase = useQuery('nova') === '1';
  const again = error && <Alert tone="danger">{error} <button className="underline" onClick={() => void load()}>Tentar novamente</button></Alert>;
  if (section === 'ocorrencias') return <div className="dk-page"><IncidentsTab start={newCase} /></div>;
  if (section === 'historico') return <div className="dk-page"><HistoryTab /></div>;
  if (section === 'acessos') return <div className="dk-page"><AccessPointsTab /></div>;
  if (section === 'bloqueios') return <div className="dk-page"><PageHead title="Pessoas bloqueadas" sub="Quem não pode entrar. A tentativa de entrada fica registrada como negada." /><BlockedTab /></div>;
  if (section === 'convites') return <div className="dk-page"><Invites passes={data?.passes} error={again} load={load} onInvite={onInvite} /></div>;
  return <div className="dk-page"><Arrivals data={data} error={again} load={load} onInvite={onInvite} /></div>;
}

/** Atendimento: três formas de chegada e quem está no condomínio, com a saída na própria linha. */
function Arrivals({ data, error, load, onInvite }: { data: { visits: Visit[] } | null; error: React.ReactNode; load: () => Promise<unknown>; onInvite: () => void }) {
  const t = useTenant(), tz = t.tenant.timezone, unit = useQuery('entrada');
  const [reading, setReading] = useState(false), [entry, setEntry] = useState<{ kind: string; unit: string } | null>(null), [linking, setLinking] = useState<{ id: string; visitor_name: string } | null>(null);
  const [q, setQ] = useState(''), [kind, setKind] = useState(''), [seen, setSeen] = useState<Visit | null>(null), [leaving, setLeaving] = useState<Leaving | null>(null);
  // ?entrada=<unidade> (vindo da Central): abre a entrada já com a unidade escolhida.
  useEffect(() => { if (unit) setEntry({ kind: 'visita', unit }); }, [unit]);
  const open = (data?.visits || []).filter((v) => !v.checked_out_at), shown = open.filter((v) => (!kind || v.kind === kind) && matches(q, v.visitor_name, v.unit));
  const still = (id?: string) => open.some((v) => v.id === id), current = seen && (open.find((v) => v.id === seen.id) || seen);
  const origin = (v: Visit) => (v.method === 'qr' ? 'Convite QR' : v.authorized_by_name ? `Autorizado por ${v.authorized_by_name}` : 'Entrada manual');
  const clear = () => { setQ(''); setKind(''); };
  return <>
    <PageHead title="Visitantes" sub="Registre entradas e saídas." actions={<Button variant="secondary" onClick={onInvite}><UserRoundPlus className="w-4 h-4" aria-hidden /> Novo convite</Button>}><PostPicker /></PageHead>
    <DeskActions tour="visitantes-acoes">
      <DeskAction lead icon={ScanQrCode} title="Ler convite QR" hint="Câmera ou código" onClick={() => setReading(true)} />
      <DeskAction icon={UserRoundPlus} title="Sem convite" hint="Visita ou prestador" onClick={() => setEntry({ kind: 'visita', unit: '' })} />
      <DeskAction icon={Package} tone="amber" title="Entregador" hint="Registrar entrada" onClick={() => setEntry({ kind: 'entrega', unit: '' })} />
    </DeskActions>
    {error}
    {!data && !error ? <Spinner /> : data && (
      <Panel title="No condomínio" count={shown.length === open.length ? open.length : `${shown.length} de ${open.length}`} label="Visitas em andamento" tour="visitantes-dentro" className="dk-visits"
        tools={open.length > 0 && <><SearchBox label="Buscar por nome ou unidade" placeholder="Nome ou unidade" value={q} onChange={setQ} /><FilterSelect label="Filtrar por tipo" value={kind} onChange={setKind} options={KINDS} /></>}>
        {!open.length ? <EmptyState icon={UsersRound} title="Nenhum visitante no condomínio" text="Quando alguém entrar, a saída é registrada aqui." action={<Button variant="secondary" onClick={() => navigate(`/c/${t.tenant.slug}/visitantes?aba=convites`)}><Ticket className="w-4 h-4" aria-hidden /> Consultar convites</Button>} />
          : !shown.length ? <NoResults onClear={clear} /> : <>
            <div className="dk-cols" aria-hidden><span>Nome</span><span>Unidade</span><span>Tipo</span><span>Entrada</span><span className="dk-end">Ação</span></div>
            <ul className="dk-rows" aria-label="Visitantes no condomínio">{shown.map((v) => (
              <li key={v.id} className="dk-row">
                <Person name={v.visitor_name} tone={visitKind(v.kind)[1]} sub={origin(v)} onClick={() => setSeen(v)} extra={v.overstay && <Badge tone="danger">Permanência excedida</Badge>} />
                <span className="dk-dest">{v.unit}</span>
                <KindChip kind={v.kind} />
                <span className="dk-time"><i>Entrou</i> <span>{entered(v.checked_in_at, tz)}</span><span className="dk-small">{stay(v.checked_in_at)}</span></span>
                <span className="dk-end">
                  {v.kind === 'entrega' && <Button variant="ghost" className="px-2" aria-label={`Encomendas de ${v.visitor_name}`} title="Vincular encomendas" onClick={() => setLinking(v)}><PackageCheck className="w-5 h-5" aria-hidden /></Button>}
                  <Button variant="secondary" aria-label={`Registrar saída de ${v.visitor_name}, ${v.unit}`} onClick={() => setLeaving(v)}><LogOut className="w-4 h-4" aria-hidden /> Registrar saída</Button>
                </span>
              </li>))}</ul>
          </>}
      </Panel>
    )}
    <p className="dk-foot"><ShieldCheck aria-hidden /><span>Registrar a entrada não abre o portão. Só deixou o pacote na guarita? Use Encomendas, sem registrar visita.</span></p>
    <Related keys={['entradas', 'autorizar-visitas', 'reunioes', 'credencial-tarefa', 'guia-chegada']} />

    {current && !leaving && !linking && (
      <Modal title="Dados da visita" onClose={() => setSeen(null)}
        footer={<>{current.kind === 'entrega' && <Button variant="secondary" onClick={() => { setLinking(current); setSeen(null); }}><PackageCheck className="w-4 h-4" aria-hidden /> Vincular encomendas</Button>}
          <Button disabled={!still(current.id)} onClick={() => { setLeaving(current); setSeen(null); }}><LogOut className="w-4 h-4" aria-hidden /> Registrar saída</Button></>}>
        <div className="dk-stack"><Identity name={current.visitor_name} unit={current.unit} kind={current.kind} />
          {current.overstay && <Alert tone="danger">Permanência excedida.</Alert>}
          {!still(current.id) && <Alert tone="warning">Esta saída já foi registrada.</Alert>}
          <Facts rows={[['Entrada', dateTime(current.checked_in_at, tz)], ['Tempo no local', stay(current.checked_in_at)], ['Origem', origin(current)], ['Canal', current.method !== 'qr' && current.channel && (CHANNEL[current.channel] || current.channel)], ['Placa', current.vehicle_plate], ['Registrado por', current.checked_in_by_name]]} /></div>
      </Modal>
    )}
    {leaving && <ExitDialog visit={leaving} gone={!!data && !still(leaving.id)} onClose={() => setLeaving(null)} onDone={load} />}
    {reading && <ReadInvite onClose={() => setReading(false)} onDone={() => { setReading(false); void load(); }} />}
    {entry && <EntryModal kind={entry.kind} unit={entry.unit} onClose={() => setEntry(null)} onDone={(r) => { const k = entry.kind; setEntry(null); void load(); if (k === 'entrega' && !r.denied) setLinking({ id: r.id, visitor_name: r.visitor_name }); }} />}
    {linking && <LinkParcelsModal visit={linking} onClose={() => setLinking(null)} />}
  </>;
}

function Invites({ passes, error, load, onInvite }: { passes?: Pass[]; error: React.ReactNode; load: () => Promise<unknown>; onInvite: () => void }) {
  const t = useTenant(), tz = t.tenant.timezone, [q, setQ] = useState(''), [state, setState] = useState(''), [seen, setSeen] = useState<string | null>(null), [cancel, setCancel] = useState<Pass | null>(null), { busy, run } = useAction();
  const shown = (passes || []).filter((p) => (!state || passState(p) === state) && matches(q, p.visitor_name, p.unit)), pass = passes?.find((p) => p.id === seen);
  const revoke = (p: Pass) => run(async () => { await rpc('visitor_pass_revoke', { p_tenant: t.tenant.id, p_pass: p.id }); await load(); setCancel(null); }, 'Convite cancelado.');
  const facts = (p: Pass) => <Facts rows={[['Situação', PASS[passState(p)]?.[0] || p.status], ['Válido a partir de', dateTime(p.valid_from, tz)], ['Válido até', dateTime(p.valid_until, tz)], ['Dias e horários', p.window], ['Entradas usadas', `${p.uses} de ${p.max_uses}`], ['Placa', p.vehicle_plate], ['Observação', p.notes]]} />;
  return <>
    <PageHead title="Convites" sub="Confira a validade e as entradas disponíveis." actions={<Button onClick={onInvite}><UserRoundPlus className="w-4 h-4" aria-hidden /> Novo convite</Button>} />
    {error}
    {!passes ? !error && <Spinner /> : (
      <Panel title="Lista de convites" count={shown.length === passes.length ? passes.length : `${shown.length} de ${passes.length}`} tour="visitantes-convites"
        tools={passes.length > 0 && <><SearchBox label="Buscar por nome ou unidade" placeholder="Nome ou unidade" value={q} onChange={setQ} /><FilterSelect label="Filtrar por situação" value={state} onChange={setState} options={[['', 'Todos'], ...Object.entries(PASS).map(([k, [l]]) => [k, l] as [string, string])]} /></>}>
        {!passes.length ? <EmptyState icon={Ticket} title="Nenhum convite" text="Os convites dos moradores aparecem aqui." /> : !shown.length ? <NoResults onClear={() => { setQ(''); setState(''); }} /> : (
          <ul className="dk-rows" aria-label="Convites">{shown.map((p) => { const [label, tone] = PASS[passState(p)] || [p.status, 'neutral' as DeskTone]; return (
            <li key={p.id} className="dk-line">
              <Person name={p.visitor_name} tone={visitKind(p.kind)[1]} sub={`${p.unit} · ${visitKind(p.kind)[0]}`} onClick={() => setSeen(p.id)} />
              <span className="dk-when"><strong>Até {dateTime(p.valid_until, tz)}</strong><span className="dk-small">Desde {dateTime(p.valid_from, tz)} · {p.uses}/{p.max_uses} uso(s){p.window ? ` · ${p.window}` : ''}</span></span>
              <span className="dk-end"><Chip tone={tone}>{label}</Chip>
                {p.status === 'active' && <Button variant="ghost" className="px-3" onClick={() => setCancel(p)} aria-label={`Cancelar convite de ${p.visitor_name}`}><X className="w-4 h-4" aria-hidden /> Cancelar</Button>}</span>
            </li>); })}</ul>
        )}
      </Panel>
    )}
    <p className="dk-foot"><ShieldCheck aria-hidden /><span>O QR só aparece na criação do convite. Se for perdido, cancele e crie outro.</span></p>
    {pass && !cancel && <Modal title="Detalhes do convite" onClose={() => setSeen(null)} footer={pass.status === 'active' ? <><Button variant="secondary" onClick={() => setSeen(null)}>Fechar detalhes</Button><Button variant="danger" onClick={() => { setCancel(pass); setSeen(null); }}>Cancelar convite</Button></> : undefined}><div className="dk-stack"><Identity name={pass.visitor_name} unit={pass.unit} kind={pass.kind} />{facts(pass)}</div></Modal>}
    {cancel && <ConfirmDialog title="Cancelar convite?" confirm="Cancelar convite" tone="danger" busy={busy} onConfirm={() => void revoke(cancel)} onClose={() => setCancel(null)}><Identity name={cancel.visitor_name} unit={cancel.unit} kind={cancel.kind} /><Note icon={Ticket} tone="amber">O código deste convite deixa de valer agora.</Note></ConfirmDialog>}
  </>;
}

const NOT_VALID: Record<string, string> = { used: 'Usado', expired: 'Vencido', revoked: 'Cancelado' };
/** Leitura do convite: código digitado ou leitor USB no campo; a câmera só liga no toque. Conferir não registra a entrada. */
function ReadInvite({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useTenant(), tz = t.tenant.timezone;
  const [qr, setQr] = useState(''), [scan, setScan] = useState(false), [found, setFound] = useState<any | null>(null), [key] = useState(newKey), { busy, run } = useAction();
  const lookup = (code: string) => run(async () => { setQr(code); setScan(false); setFound(await rpc('visitor_pass_lookup', { p_tenant: t.tenant.id, p_qr: code })); });
  const enter = (confirmDistinct = false): Promise<void> => run(async () => {
    try {
      const r = await rpc<any>('visitor_entry', { p_tenant: t.tenant.id, p_idempotency_key: key, p_qr: qr, p_confirm_distinct: confirmDistinct });
      // Bloqueado: a tentativa fica registrada como negada; a portaria NÃO libera a entrada.
      if (r.denied) { toast.error(`Entrada NÃO autorizada: ${r.visitor_name} está bloqueado(a). Procure a administração.`); onDone(); return; }
      toast.success(`Entrada de ${r.visitor_name || found?.visitor_name} registrada.`); onDone();
    } catch (e: any) {
      if (!confirmDistinct && /pessoa bloqueada com este nome/.test(e?.message || '') && confirm('Há uma pessoa BLOQUEADA com este nome. Você conferiu o documento e é outra pessoa?')) { await enter(true); return; }
      throw e;
    }
  }) as Promise<void>;
  const valid = found?.status === 'active', reset = () => { setFound(null); setQr(''); };
  return (
    <Modal title="Ler convite QR" step={found ? (valid ? 'Conferir e confirmar a entrada' : 'Entrada não permitida agora') : undefined} onClose={onClose}
      footer={found ? <><Button variant="secondary" disabled={busy} onClick={reset}>Conferir outro código</Button>{valid && <Button loading={busy} onClick={() => void enter()}>Confirmar entrada</Button>}</> : undefined}>
      {found ? (
        <div className="dk-stack">
          <Identity name={found.visitor_name} unit={found.unit} kind={found.kind} />
          <Facts rows={[['Válido até', dateTime(found.valid_until, tz)], ['Entradas usadas', `${found.uses} de ${found.max_uses}`], ['Final do documento', found.document_last4], ['Observação', found.notes]]} />
          {valid ? <Note icon={ShieldCheck} tone="sea">Confira a pessoa e a unidade antes de confirmar. O registro não abre o portão.</Note>
            : <Alert tone="danger">{found.status === 'not_yet' ? 'Este convite ainda não começou a valer.' : `Convite ${NOT_VALID[found.status]?.toLowerCase() || found.status}: entrada só com nova autorização do morador.`}</Alert>}
        </div>
      ) : scan ? <QrCodeScanner onDecode={(c) => void lookup(c)} onClose={() => setScan(false)} /> : (
        <form className="dk-stack" onSubmit={(e) => { e.preventDefault(); void lookup(qr); }}>
          <div className="dk-reader"><ScanQrCode strokeWidth={1.25} aria-hidden /><p><strong>Aponte a câmera para o QR</strong></p><p>A câmera só liga quando você tocar.</p><Button type="button" variant="secondary" onClick={() => setScan(true)}>Usar câmera</Button></div>
          <Field label="Código do convite" hint="Começa com PV1. O leitor USB também digita aqui."><Input value={qr} onChange={(e) => setQr(e.target.value.trim())} required data-autofocus autoComplete="off" /></Field>
          <div className="dk-form-foot"><Button type="submit" loading={busy} className="w-full">Conferir</Button></div>
        </form>
      )}
    </Modal>
  );
}
