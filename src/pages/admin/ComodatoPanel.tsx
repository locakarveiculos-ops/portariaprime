// Admin Master: aparelhos em comodato (Cláusula 7ª-A). Visão geral com filtro, cadastro/edição com motivo
// auditado, fotos (entrega/devolução) no storage privado e Termo de Recebimento e Comodato (PDF + Autentique).
import React, { useCallback, useEffect, useState } from 'react';
import { api, friendly, rpc } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { brl, dateTime } from '../../lib/format';
import { ACCESSORIES, COMODATO_STATUS, ComodatoDevice, ComodatoStatus, downloadComodatoTerm, TERM_STATUS } from '../../lib/comodato';
import { Alert, Badge, Button, Card, Field, Input, Modal, Select, Spinner, inputCls } from '../../components/ui';
import type { PlatformContext } from './platform-model';

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : '');

export function ComodatoList({ context, tenantId, tenantName }: { context: PlatformContext; tenantId?: string; tenantName?: string }) {
  const [rows, setRows] = useState<ComodatoDevice[] | null>(null);
  const [status, setStatus] = useState<string>('');
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<ComodatoDevice | 'new' | null>(null);
  const manage = context.capabilities.includes('comodato_manage');
  const load = useCallback(() => {
    setError('');
    rpc<ComodatoDevice[]>('platform_comodato_list', { p_status: status || null, p_tenant: tenantId || null }).then(setRows).catch((e) => setError(friendly(e)));
  }, [status, tenantId]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 justify-between">
        <div className="w-full sm:w-64"><Field label="Situação"><Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Todas</option>{(Object.keys(COMODATO_STATUS) as ComodatoStatus[]).map((s) => <option key={s} value={s}>{COMODATO_STATUS[s][0]}</option>)}
        </Select></Field></div>
        {manage && tenantId && <Button onClick={() => setEdit('new')}>Cadastrar aparelho</Button>}
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {!rows ? <Spinner /> : rows.length === 0 ? <p className="text-sm text-muted">Nenhum aparelho{tenantId ? ' cadastrado para este condomínio' : ' nesta situação'}.</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {rows.map((d) => (
            <li key={d.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold break-words">{d.brand} {d.model}{!tenantId && d.tenant_name ? ` · ${d.tenant_name}` : ''}</p>
                <p className="text-xs text-muted break-all">IMEI {d.imei1 || '—'}{d.serial_number ? ` · Série ${d.serial_number}` : ''} · {TERM_STATUS[d.term_status]}</p>
              </div>
              <div className="flex items-center gap-2"><Badge tone={COMODATO_STATUS[d.status][1]}>{COMODATO_STATUS[d.status][0]}</Badge>
                <Button variant="secondary" onClick={() => setEdit(d)}>{manage ? 'Abrir' : 'Ver'}</Button></div>
            </li>
          ))}
        </ul>
      )}
      {edit && <ComodatoEditor device={edit === 'new' ? null : edit} tenantId={edit === 'new' ? tenantId! : edit.tenant_id} tenantName={edit === 'new' ? tenantName : edit.tenant_name}
        manage={manage} onClose={() => setEdit(null)} onSaved={(d) => { setEdit(d); load(); }} />}
    </div>
  );
}

export default function ComodatoPanel({ context }: { context: PlatformContext }) {
  return <Card className="space-y-3"><p className="text-sm text-muted">Smartphones da Portaria Prime cedidos em comodato (contrato v1.2, Cláusula 7ª-A). Para cadastrar, abra o condomínio em Condomínios › Detalhes.</p><ComodatoList context={context} /></Card>;
}

function ComodatoEditor({ device, tenantId, tenantName, manage, onClose, onSaved }: { device: ComodatoDevice | null; tenantId: string; tenantName?: string; manage: boolean;
  onClose: () => void; onSaved: (d: ComodatoDevice) => void }) {
  const [f, setF] = useState(() => ({
    brand: device?.brand || '', model: device?.model || '', imei1: device?.imei1 || '', imei2: device?.imei2 || '', serial_number: device?.serial_number || '',
    accessories: device?.accessories || ['Carregador', 'Cabo USB'], market: device?.market_value_cents ? String(device.market_value_cents / 100).replace('.', ',') : '',
    condition: device?.condition || '', status: (device?.status || 'aguardando_envio') as ComodatoStatus,
    shipped_at: toLocal(device?.shipped_at || null), delivered_at: toLocal(device?.delivered_at || null), returned_at: toLocal(device?.returned_at || null), notes: device?.notes || '', reason: '',
  }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'info' | 'warning'; text: string } | null>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!device) return;
    rpc<any[]>('platform_comodato_events', { p_device: device.id }).then(setEvents).catch(() => setEvents([]));
    const all = [...device.delivery_photos, ...device.return_photos];
    if (all.length) supabase.storage.from('comodato-devices').createSignedUrls(all, 300).then(({ data }) =>
      setPhotos(Object.fromEntries((data || []).filter((x) => x.signedUrl).map((x) => [x.path!, x.signedUrl]))));
  }, [device]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const act = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { setMsg({ tone: 'danger', text: friendly(e) }); } finally { setBusy(false); } };
  const save = () => act(async () => {
    const cents = f.market.trim() ? Math.round(Number(f.market.replace(/\./g, '').replace(',', '.')) * 100) : '';
    if (cents !== '' && !(Number.isFinite(cents) && cents > 0)) throw new Error('Valor de mercado inválido.');
    const d = await rpc<ComodatoDevice>('platform_comodato_save', { p_device: device?.id || null, p_tenant: tenantId, p_reason: f.reason.trim(), p_data: {
      brand: f.brand, model: f.model, imei1: f.imei1, imei2: f.imei2, serial_number: f.serial_number, accessories: f.accessories, market_value_cents: cents,
      condition: f.condition, status: f.status, shipped_at: fromLocal(f.shipped_at), delivered_at: fromLocal(f.delivered_at), returned_at: fromLocal(f.returned_at), notes: f.notes } });
    setF((x) => ({ ...x, reason: '' })); onSaved(d); setMsg({ tone: 'success', text: 'Aparelho salvo e registrado no histórico.' });
  });
  const upload = (kind: 'entrega' | 'devolucao') => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file || !device) return;
    await act(async () => {
      if (file.size > 5 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Envie uma imagem JPG, PNG ou WEBP de até 5 MB.');
      const path = `${device.tenant_id}/${device.id}/${kind}/${Date.now()}.${file.type.split('/')[1]}`;
      const up = await supabase.storage.from('comodato-devices').upload(path, file, { contentType: file.type, upsert: false });
      if (up.error) throw new Error('Não foi possível enviar a foto.');
      onSaved(await rpc<ComodatoDevice>('platform_comodato_photo_add', { p_device: device.id, p_kind: kind, p_path: path }));
      setMsg({ tone: 'success', text: 'Foto registrada.' });
    });
  };
  const send = () => act(async () => {
    const r = await api<{ status: string; reused?: boolean }>('/api/billing/comodato_term_send', { deviceId: device!.id });
    setMsg({ tone: 'success', text: r.reused ? 'O Termo já está aguardando assinaturas na Autentique.' : 'Termo enviado à Autentique. O síndico e a Contratada recebem o link por e-mail.' });
    onSaved({ ...device!, term_status: 'aguardando_assinaturas' });
  });
  const sync = () => act(async () => {
    const r = await api<{ status: string }>('/api/billing/comodato_term_sync', { deviceId: device!.id });
    setMsg({ tone: 'info', text: `Situação do Termo: ${TERM_STATUS[r.status as ComodatoDevice['term_status']] || r.status}.` });
    onSaved({ ...device!, term_status: r.status as ComodatoDevice['term_status'] });
  });
  const ro = !manage;
  return (
    <Modal title={device ? `Aparelho · ${device.brand} ${device.model}` : `Cadastrar aparelho${tenantName ? ` · ${tenantName}` : ''}`} onClose={onClose} wide>
      <div className="space-y-4">
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <fieldset disabled={ro || busy} className="grid sm:grid-cols-2 gap-3">
          <Field label="Marca"><Input required maxLength={60} value={f.brand} onChange={set('brand')} /></Field>
          <Field label="Modelo"><Input required maxLength={80} value={f.model} onChange={set('model')} /></Field>
          <Field label="IMEI 1 (15 dígitos)"><Input inputMode="numeric" maxLength={17} value={f.imei1} onChange={set('imei1')} /></Field>
          <Field label="IMEI 2 (opcional)"><Input inputMode="numeric" maxLength={17} value={f.imei2} onChange={set('imei2')} /></Field>
          <Field label="Número de série"><Input maxLength={60} value={f.serial_number} onChange={set('serial_number')} /></Field>
          <Field label="Valor de referência de mercado (R$)" hint="Na entrega; base da Cláusula 7A.4."><Input inputMode="decimal" value={f.market} onChange={set('market')} placeholder="1.299,00" /></Field>
          <Field label="Situação"><Select value={f.status} onChange={set('status')}>{(Object.keys(COMODATO_STATUS) as ComodatoStatus[]).map((s) => <option key={s} value={s}>{COMODATO_STATUS[s][0]}</option>)}</Select></Field>
          <Field label="Estado de conservação"><Input maxLength={500} value={f.condition} onChange={set('condition')} placeholder="Novo, lacrado, sem avarias" /></Field>
          <Field label="Enviado em"><Input type="datetime-local" value={f.shipped_at} onChange={set('shipped_at')} /></Field>
          <Field label="Entregue em"><Input type="datetime-local" value={f.delivered_at} onChange={set('delivered_at')} /></Field>
          <Field label="Devolvido em"><Input type="datetime-local" value={f.returned_at} onChange={set('returned_at')} /></Field>
          <fieldset className="sm:col-span-2"><legend className="text-sm font-medium mb-1">Acessórios entregues</legend>
            <div className="flex flex-wrap gap-x-4">{ACCESSORIES.map((a) => <label key={a} className="flex items-center gap-2 min-h-11 text-sm">
              <input type="checkbox" className="w-5 h-5" checked={f.accessories.includes(a)} onChange={() => setF((x) => ({ ...x, accessories: x.accessories.includes(a) ? x.accessories.filter((y) => y !== a) : [...x.accessories, a] }))} />{a}</label>)}</div>
          </fieldset>
          <div className="sm:col-span-2"><Field label="Observações (laudo, rastreio de envio/devolução)"><textarea className={`${inputCls} py-2`} rows={3} maxLength={2000} value={f.notes} onChange={set('notes')} /></Field></div>
          {manage && <div className="sm:col-span-2"><Field label="Motivo da alteração (auditoria)"><Input required minLength={5} maxLength={1000} value={f.reason} onChange={set('reason')} placeholder="Ex.: envio do aparelho pelos Correios" /></Field></div>}
        </fieldset>
        {manage && <Button loading={busy} disabled={f.brand.trim().length < 1 || f.model.trim().length < 1 || f.reason.trim().length < 5} onClick={save}>{device ? 'Salvar alterações' : 'Cadastrar aparelho'}</Button>}
        {device && <>
          <div className="rounded-xl border border-line p-3 space-y-2">
            <p className="font-semibold text-sm">Termo de Recebimento e Comodato <Badge tone={device.term_status === 'assinado' ? 'success' : device.term_status === 'aguardando_assinaturas' ? 'warning' : 'neutral'}>{TERM_STATUS[device.term_status]}</Badge></p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" loading={busy} onClick={() => act(() => downloadComodatoTerm(device.id))}>📄 Gerar Termo de Recebimento e Comodato (PDF)</Button>
              {manage && <Button variant="secondary" loading={busy} onClick={send}>✍️ Enviar Termo para Assinatura (Autentique)</Button>}
              {manage && device.term_status === 'aguardando_assinaturas' && <Button variant="ghost" loading={busy} onClick={sync}>Atualizar situação</Button>}
            </div>
            <p className="text-xs text-muted">Sem Autentique, baixe o PDF para assinatura presencial na entrega. O envio pela Autentique exige IMEI ou número de série.</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            {(['entrega', 'devolucao'] as const).map((k) => {
              const list = k === 'entrega' ? device.delivery_photos : device.return_photos;
              return <div key={k} className="rounded-xl border border-line p-3 space-y-2">
                <p className="font-semibold text-sm">Fotos na {k === 'entrega' ? 'entrega' : 'devolução'} ({list.length})</p>
                <div className="flex flex-wrap gap-2">{list.map((p) => photos[p] ? <a key={p} href={photos[p]} target="_blank" rel="noopener"><img src={photos[p]} alt={`Foto do aparelho na ${k}`} className="h-20 w-20 object-cover rounded-lg border border-line" /></a> : null)}</div>
                {manage && list.length < 10 && <label className="inline-flex min-h-11 items-center rounded-xl border border-line px-3 text-sm font-semibold cursor-pointer">Adicionar foto<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={upload(k)} /></label>}
              </div>;
            })}
          </div>
          {events.length > 0 && <div><p className="font-semibold text-sm mb-1">Histórico</p><ul className="text-xs space-y-1 max-h-48 overflow-y-auto">{events.map((e, i) =>
            <li key={i}>{dateTime(e.created_at)} · {e.action}{e.reason ? ` · ${e.reason}` : ''}{e.after?.market_value_cents ? ` · ${brl(e.after.market_value_cents)}` : ''}</li>)}</ul></div>}
        </>}
      </div>
    </Modal>
  );
}
