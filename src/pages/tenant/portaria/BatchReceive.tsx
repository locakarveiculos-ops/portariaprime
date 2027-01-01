import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Layers, Loader2, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { useTenant } from '../../../lib/tenant';
import { useSession } from '../../../lib/session';
import { supabase } from '../../../lib/supabase';
import { api, rpc } from '../../../lib/api';
import { signedUrl } from '../../../lib/files';
import { useWork } from '../../../lib/capture';
import { clock, useLive } from '../../../lib/live-query';
import { createUploadQueue, type UploadState } from '../../../lib/upload-queue';
import { DEMO } from '../../../demo/mode';
import { CARRIERS, dateTime, unitName } from '../../../lib/format';
import { listPackages, matchUnits, type StorageLoc, type UnitRow } from '../../../lib/packages';
import { canonical, recall, remember, suggestions } from '../../../lib/recent';
import { Alert, Badge, Button, Chips, Field, Input, Modal, Spinner, toast } from '../../../components/ui';
import { CameraCapture } from '../../../components/CameraCapture';
import { NoticeStatus } from '../../../components/NoticeStatus';
import { ExpandablePhoto, preparePhoto, type GalleryPhoto } from '../../../components/PhotoGallery';
import { ISSUE_TEXT, useLabelCheck, type LabelNote } from '../../../ops/e75/label-live';

// Recursos opcionais do lote: o código só é baixado quando o condomínio tem o recurso ligado. Sem baixar, o lote segue sem eles.
const none = { default: () => null };
const ReceiptBox = React.lazy(() => import('../../../ops/e75/encomendas').then(
  (m) => ({ default: m.ReceiptBox }),
  () => ({ default: () => <Alert tone="warning">Recibo indisponível. Confira os volumes com o entregador e anote as ressalvas. Quando a conexão voltar, abra Recibo de lote para verificar o protocolo.</Alert> }),
));
const PreAlertHint = React.lazy(() => import('../../../ops/e75/encomendas').then((m) => ({ default: m.PreAlertHint }), () => none as never));

/**
 * Recebimento em lote. O porteiro só FOTOGRAFA: cada foto é enviada para o servidor na hora (sem OCR na tela).
 * Com recibo, o lote mede fotos. A custódia é a contagem física confirmada no protocolo.
 * A leitura e o registro rodam no servidor, como o porteiro, com as mesmas regras do recebimento normal; só registra
 * sozinho com morador confirmado. Depois aparecem só as pendências (morador não identificado, não cadastrado, erro).
 * A tela pode ser fechada a qualquer momento. Antes de concluir, o lote volta pelo cartão "Lotes para continuar", com as fotos já
 * confirmadas; depois, pelo cartão "Lotes recentes". Fechar nunca conclui; concluir duas vezes vale uma.
 */
type Step = 'opening' | 'capture' | 'report';
/** Foto tirada agora (photo) ou já guardada no servidor em outra abertura da tela (path). */
interface Shot { key: string; photo?: GalleryPhoto; path?: string; state: UploadState; error?: string }
interface Draft { id: string; status: BatchStatus['status']; courier: string; carrier: string | null; received_by_name: string; items: { id: string; position: number; photo_path: string; sha: string }[]; data: DraftData }
export interface DraftData { receipt?: { declared: string; physical: string; conditions: string[] } | null; item?: { id: string; unit_id: string | null; q: string; recipient: string } | null }
export interface BatchItem {
  id: string; position: number; status: 'queued' | 'reading' | 'done' | 'review' | 'error' | 'discarded'; reason: string | null;
  ocr: { recipientName?: string | null; block?: string | null; unit?: string | null; carrier?: string; trackingCode?: string | null; duplicateOf?: string; duplicateTracking?: string; duplicateReceivedAt?: string;
    /** Modos novos (PaddleOCR/híbrido): sugestão para o operador conferir; nunca registrada sozinha. */
    suggestion?: { decision: 'suggest' | 'review'; reasons?: string[]; hint?: string | null; bulk?: boolean; candidate_unit?: string | null; engine?: string } } | null;
  unit_id: string | null; package_id: string | null; photo_path: string; unit: string | null; storage: string | null; recipient: string | null; carrier: string | null;
}
export interface BatchStatus {
  id: string; status: 'open' | 'processing' | 'done'; courier: string; carrier: string | null; received_by_name: string;
  created_at: string; submitted_at: string | null; finished_at: string | null; total: number;
  counts: Record<'queued' | 'reading' | 'done' | 'review' | 'error' | 'discarded', number>; items: BatchItem[];
}
const MAX = 40;
const REASON: Record<string, string> = {
  possible_duplicate: 'Possível duplicata: confira o volume antes de registrar.',
  unit_only: 'Unidade lida, mas o nome não confere com os moradores', conflict: 'Nome de morador de outra unidade',
  ambiguous: 'Mais de uma unidade possível', name_only: 'Unidade não lida (sugerida pelo nome)', not_found: 'Morador não cadastrado ou unidade não identificada',
  ocr_failed: 'Não foi possível ler a etiqueta', ocr_unavailable: 'Leitura automática indisponível (plano ou franquia)',
  photo_missing: 'Foto não encontrada', timeout: 'A leitura não terminou. Registre manualmente',
  no_permission: 'Turno do porteiro encerrado antes da leitura. Registre manualmente',
  ready_to_confirm: 'Pronto para conferir', needs_review: 'Precisa de conferência',
};
export const reasonText = (r: string | null) => (r ? REASON[r] || r : 'Precisa de conferência');

/** Envia a foto para o servidor (pasta do lote) e adiciona ao lote. Idempotente pelo sha da foto. */
async function uploadShot(tenantId: string, batchId: string, p: GalleryPhoto, signal?: AbortSignal) {
  const path = `${tenantId}/batches/${batchId}/${p.sha.slice(0, 32)}.jpg`;
  // O upload do Storage não aceita cancelamento: o tempo máximo é da fila. Envio atrasado que termina depois não duplica
  // (mesmo caminho = hash da foto; "já existe" conta como enviado).
  const { error } = await supabase.storage.from('tenant-private').upload(path, p.blob, { contentType: 'image/jpeg', upsert: false });
  if (signal?.aborted) throw new Error('O envio demorou demais. Verifique a internet e toque em Reenviar.');
  // Já enviado antes (nova tentativa após queda de rede): segue para o vínculo.
  if (error && !/exist|duplicate/i.test(error.message)) throw new Error('Falha ao enviar a foto. Verifique a conexão e tente de novo.');
  return rpc<{ id: string }>('batch_add_item', { p_batch: batchId, p_path: path, p_sha: p.sha });
}

/** Última foto confirmada e digitação em andamento, guardadas no servidor (só para quem digitou). Falha não atrapalha: tenta de novo na próxima letra. */
function useDraft(batchId: string | null) {
  const [data, setData] = useState<DraftData | null>(null), next = useRef<DraftData>({}), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), id = useRef(batchId); id.current = batchId;
  const flush = useCallback(async () => {
    clearTimeout(timer.current); timer.current = undefined; const d = next.current; if (!id.current || !Object.keys(d).length) return; next.current = {};
    try { await rpc('batch_draft_save', { p_batch: id.current, p_data: d }); } catch (e) { next.current = { ...d, ...next.current }; throw e; }
  }, []);
  const save = useCallback((d: DraftData) => { next.current = { ...next.current, ...d }; clearTimeout(timer.current); timer.current = setTimeout(() => void flush().catch(() => {}), 700); }, [flush]);
  useEffect(() => () => { void flush().catch(() => {}); }, [flush]);
  return { data, setData, save, flush };
}
/** Lote que a pessoa pediu para reabrir depois da atualização do aplicativo. Só o identificador, só nesta aba. */
const REOPEN = 'pp.lote.reabrir';
const keepForReload = (id: string) => { try { sessionStorage.setItem(REOPEN, `${id}|${Date.now()}`); } catch { /* sem armazenamento: volta pelo cartão */ } };
/** Vale por dois minutos e só é esquecido quando o lote abre: a tela pode montar mais de uma vez enquanto a sessão carrega. */
export function batchToReopen() { try { const [id, at] = (sessionStorage.getItem(REOPEN) || '').split('|'); return /^[0-9a-f-]{36}$/.test(id) && Date.now() - Number(at) < 120_000 ? id : null; } catch { return null; } }
const reopened = () => { try { sessionStorage.removeItem(REOPEN); } catch { /* sem armazenamento */ } };

export function BatchReceive({ units, storage, onClose, onDone, resume }: {
  units: UnitRow[]; storage: StorageLoc[]; onClose: () => void; onDone: () => void; resume?: string | null;
}) {
  const t = useTenant();
  const { session } = useSession();
  const [step, setStep] = useState<Step>(resume ? 'opening' : 'capture');
  const [courier, setCourier] = useState('');
  const [carrier, setCarrier] = useState('');
  const [receiver, setReceiver] = useState('');
  const edited = useRef(false);
  const [batchId, setBatchId] = useState<string | null>(resume || null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [savedAt, setSavedAt] = useState(0);
  const [fix, setFix] = useState<BatchItem | null>(null);
  const [recent, setRecent] = useState<{ courier_name: string | null; carrier: string; received_by_name?: string | null }[]>([]);
  const creating = useRef<Promise<string> | null>(resume ? Promise.resolve(resume) : null);
  const ocrEnabled = !!t.overview?.entitlements?.feature_ocr;
  const draft = useDraft(batchId);
  const labels = useLabelCheck(t.hasModule('label_check') && step !== 'report', t.tenant.id);   // observação: nunca segura a foto nem o envio

  useEffect(() => {
    let live = true;
    if (session?.user.id) void supabase.from('profiles').select('full_name').eq('id', session.user.id).maybeSingle()
      .then(({ data }) => { if (live && !edited.current) setReceiver(data?.full_name || ''); });
    listPackages(t.tenant.id, { limit: 100 }).then((r) => live && setRecent(r)).catch(() => {});
    return () => { live = false; };
  }, [session?.user.id, t.tenant.id]);
  // Foto ainda não confirmada segura a atualização do aplicativo. Com tudo confirmado, o lote aberto pode ser guardado e reaberto.
  const missing = shots.filter((s) => s.state !== 'sent').length, unsent = missing > 0;
  useWork(unsent, `${missing} foto(s) do lote ainda não chegaram ao servidor`, { hard: true });
  useWork(!!batchId && !unsent && step !== 'opening', step === 'report' ? 'Conferência do lote em andamento' : 'Lote de encomendas em andamento', { save: async () => { await draft.flush(); if (batchId) keepForReload(batchId); } });
  useEffect(() => {
    if (!unsent) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [unsent]);

  // Reabrir: o servidor diz em que ponto o lote está. Aberto continua a captura; concluído vai para o relatório.
  const opening = useLive<Draft>(resume ? `draft:${resume}` : null, { load: () => rpc<Draft>('batch_draft', { p_batch: resume }), settled: () => true });
  useEffect(() => {
    const d = opening.data; if (!d || step !== 'opening') return; reopened();
    draft.setData(d.data || {}); setCourier(d.courier); setCarrier(d.carrier || ''); edited.current = true; setReceiver(d.received_by_name);
    if (d.status !== 'open') { setStep('report'); return; }
    setShots(d.items.map((i) => ({ key: i.id, path: i.photo_path, state: 'sent' as const }))); count.current = d.items.length; shas.current = new Set(d.items.map((i) => i.sha)); setStep('capture');
  }, [opening.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const couriers = suggestions([], recent.map((p) => p.courier_name), [], 6);
  const carriers = suggestions(recall(t.tenant.id, 'carrier'), recent.map((p) => p.carrier), CARRIERS, 6);
  const porters = suggestions([], recent.map((p) => p.received_by_name), [], 6);
  const patch = (key: string, p: Partial<Shot>) => setShots((all) => all.map((x) => (x.key === key ? { ...x, ...p } : x)));

  /** Lote criado na primeira foto (entregador e porteiro já informados). */
  // Uma única criação, compartilhada pelas fotos tiradas em sequência (o estado do React ainda não propagou o id).
  // Falha na criação libera nova tentativa no próximo envio.
  const ensureBatch = () => {
    creating.current ??= rpc<{ id: string }>('batch_create', { p_tenant: t.tenant.id, p_courier: courier.trim(), p_carrier: carrier.trim() || null,
      p_received_by_name: receiver.trim() }).then((b) => { setBatchId(b.id); return b.id; }, (e) => { creating.current = null; throw e; });
    return creating.current;
  };
  // Fila de envio: 2 fotos ao mesmo tempo, 30 s por tentativa, 2 novas tentativas sozinhas. Nada fica "Enviando" para sempre.
  const photos = useRef(new Map<string, GalleryPhoto>());
  const queue = useRef<ReturnType<typeof createUploadQueue> | null>(null);
  const getBatch = useRef(ensureBatch);
  getBatch.current = ensureBatch;
  queue.current ??= createUploadQueue({
    run: async (key, signal) => {
      const p = photos.current.get(key);
      if (!p) return;
      const id = await getBatch.current(), item = await uploadShot(t.tenant.id, id, p, signal);
      labels.api.current?.item(key, item?.id, id);
    },
    onState: (key, state, err) => { patch(key, { state, error: err }); if (state === 'sent') setSavedAt(Date.now()); labels.api.current?.state(key, state); },
  });
  const send = (s: Shot) => queue.current!.retry(s.key);
  const ready = () => {
    if (courier.trim().length < 2) { setError('Informe o nome do entregador antes de fotografar.'); return false; }
    if (receiver.trim().length < 2) { setError('Informe o porteiro que está recebendo.'); return false; }
    if (!ocrEnabled) { setError('A leitura automática não está no plano. Use “Receber encomenda” para registrar uma a uma.'); return false; }
    return true;
  };
  const count = useRef(0);   // fotos aceitas (o estado ainda não propagou entre toques rápidos)
  const shas = useRef(new Set<string>());
  const add = async (b: Blob, fromCamera = false, tap = performance.now()) => {
    setError(null);
    if (!ready()) return;
    if (count.current >= MAX) { setError(`Até ${MAX} encomendas por lote. Conclua este lote e comece outro.`); return; }
    count.current++;
    const prepared = labels.api.current?.begin();
    try {
      const photo = await preparePhoto(b, { fromCamera });
      // Mesma foto duas vezes = uma encomenda só (registro síncrono: toques rápidos não passam juntos).
      if (shas.current.has(photo.sha)) { count.current--; URL.revokeObjectURL(photo.url); return; }
      shas.current.add(photo.sha);
      const s: Shot = { key: photo.id, photo, state: 'queued' };
      photos.current.set(s.key, photo);
      setShots((all) => [...all, s]);
      labels.api.current?.shot(s.key, photo.blob, tap);
      queue.current!.add(s.key);
    } catch (e: any) { count.current--; setError(e.message); } finally { prepared?.(); }
  };
  const removeShot = (key: string) => setShots((all) => {
    const x = all.find((i) => i.key === key);
    if (x?.photo) { URL.revokeObjectURL(x.photo.url); count.current--; shas.current.delete(x.photo.sha); photos.current.delete(key); queue.current?.remove(key); labels.api.current?.drop(key); }
    return all.filter((i) => i.key !== key);
  });

  // Relatório: uma consulta por vez, com a hora do último resultado. Falha não vira conclusão: fica na tela e a consulta volta sozinha.
  const live = useLive<BatchStatus>(step === 'report' && batchId ? `batch:${batchId}` : null,
    { load: () => rpc<BatchStatus>('batch_status', { p_batch: batchId }), every: 4000, settled: (s) => s.status === 'done' });
  const status = live.data, load = live.refresh;
  const finished = useRef(false);
  useEffect(() => {
    if (status?.status === 'done' && !finished.current) { finished.current = true; onDone(); }
    // A conclusão não chegou ao servidor (resposta perdida no envio): volta para a captura, com tudo no lugar.
    if (status?.status === 'open') { setStep('capture'); setError('O lote ainda não foi concluído. As fotos estão salvas. Toque em “Concluir lote”.'); }
  }, [status?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Concluir: todas as fotos no servidor → fecha o lote → relatório. Leitura começa no servidor sem prender a tela. */
  const finish = async () => {
    setError(null);
    if (count.current > shots.length || shots.some((s) => s.state === 'sending' || s.state === 'queued')) return setError('Ainda há fotos sendo preparadas ou enviadas. Aguarde para concluir o lote.');
    const failed = shots.filter((s) => s.state === 'error');
    if (failed.length) return setError(`${failed.length} foto(s) não foram enviadas. Toque em “Reenviar” ou remova antes de concluir.`);
    if (!shots.length || !batchId) return setError('Fotografe pelo menos uma etiqueta.');
    setBusy(true);
    labels.api.current?.flush();
    try {
      let sure = true;
      try { await rpc('batch_submit', { p_batch: batchId }); } catch (e: any) {
        // Recusa do servidor é resposta. Qualquer outra falha é dúvida: o lote pode ter sido concluído, então só a consulta decide.
        if (/não encontrado|fotografe|descartado|permiss|sessão/i.test(String(e?.message))) { setError(e.message); return; }
        sure = false;
      }
      remember(t.tenant.id, 'carrier', carrier);
      // Disparo da leitura no servidor; a resposta não é esperada (o agendador continua se a conexão cair).
      if (!DEMO && sure) void api('/api/ocr/analyze-label', { tenantId: t.tenant.id, kind: 'batch-run', batchId }).catch(() => {});
      setStep('report');
      if (sure) onDone();
    } finally { setBusy(false); }
  };

  /** Sair não conclui. O que o servidor confirmou fica guardado; foto sem confirmação é dita antes. */
  const leave = () => {
    if (step === 'capture' && unsent) { setLeaving(true); return; }
    if (step === 'capture' && batchId && shots.length) toast.success(`Lote salvo com ${shots.length} foto(s). Continue em “Lotes para continuar”.`);
    onClose();
  };

  const big = 'min-h-12 text-base';
  const sent = shots.filter((s) => s.state === 'sent').length;
  const footer = step === 'report'
    ? <Button key="fim" type="button" className={big} onClick={onClose}>{!status || status.status === 'done' ? 'Fechar' : 'Fechar (a leitura continua)'}</Button>
    : step === 'opening' ? <Button key="voltar" type="button" variant="secondary" className={big} onClick={onClose}>Voltar</Button>
    : leaving && unsent ? <div role="alertdialog" aria-label="Sair do lote" className="basis-full space-y-2">
        <Alert tone="warning">{missing} foto(s) ainda não chegaram ao servidor. Se sair agora, só as {sent} já enviadas ficam salvas.</Alert>
        <div className="flex flex-wrap gap-2"><Button type="button" className={big} onClick={() => setLeaving(false)}>Continuar no lote</Button><Button type="button" variant="secondary" className={big} onClick={onClose}>Sair e deixar {missing} de fora</Button></div></div>
    : <>{error && <div className="basis-full"><Alert tone="danger">{error}</Alert></div>}
      {shots.length > 0 && <Button key="salvar" type="button" variant="secondary" className={big} disabled={busy} onClick={leave}>Salvar e sair</Button>}
      <Button key="concluir" type="button" className={big} loading={busy} disabled={!shots.length} onClick={finish}>
        {shots.some((s) => s.state === 'sending' || s.state === 'queued') ? `Enviando fotos… ${sent}/${shots.length}` : `Concluir lote (${shots.length})`}
      </Button></>;

  return (
    <>
    <Modal title="Receber várias encomendas" step={step === 'report' ? 'Relatório do entregador' : 'Captura · uma etiqueta por foto'}
      onClose={leave} wide footer={footer}>
      {batchId && !unsent && step !== 'opening' && <span hidden data-guardado />}
      {step === 'opening' ? (opening.error ? <Lost at={0} error={opening.error} busy={opening.busy} onRetry={() => void opening.refresh()} what="Não foi possível abrir o lote agora." /> : <Spinner label="Abrindo o lote…" />) : step === 'capture' ? (
        <div className="space-y-4">
          {batchId ? (
            // Lote começado: só o resumo (a câmera fica no topo; ninguém precisa rolar a cada foto).
            <p className="text-sm rounded-xl border border-line px-3 py-2"><strong>{courier}</strong>{carrier ? ` · ${carrier}` : ''} · recebido por {receiver}</p>
          ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Field label="Entregador (obrigatório)"><Input value={courier} disabled={!!batchId} onChange={(e) => setCourier(e.target.value)} maxLength={80} autoComplete="off" placeholder="Ex.: João - Mercado Livre" /></Field>
              {!batchId && <Chips label="Entregadores recentes" options={couriers} selected={[courier]} onPick={(n) => { setCourier(n); const p = recent.find((x) => x.courier_name === n); if (p && !carrier) setCarrier(p.carrier); }} />}
            </div>
            <div className="space-y-2">
              <Field label="Transportadora" hint="Vazio = a de cada etiqueta."><Input value={carrier} disabled={!!batchId} onChange={(e) => setCarrier(e.target.value)} onBlur={() => carrier && setCarrier(canonical(carrier, carriers))} maxLength={40} list="lote-transp" autoComplete="off" /></Field>
              <datalist id="lote-transp">{carriers.map((c) => <option key={c} value={c} />)}</datalist>
              {!batchId && <Chips label="Transportadoras frequentes" options={carriers.slice(0, 5)} selected={[carrier]} onPick={(c) => setCarrier(carrier === c ? '' : c)} />}
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Field label="Recebido por (porteiro)" hint="Preenchido com quem está logado. Altere se o terminal for compartilhado.">
                <Input value={receiver} disabled={!!batchId} onChange={(e) => { edited.current = true; setReceiver(e.target.value); }} maxLength={120} autoComplete="name" />
              </Field>
              {!batchId && <Chips label="Porteiros recentes" options={porters} selected={[receiver]} onPick={(n) => { edited.current = true; setReceiver(n); }} />}
            </div>
          </div>
          )}
          {!batchId && <Alert>Fotografe <strong>uma etiqueta por foto</strong>, bem de perto e sem reflexo. {t.hasModule('batch_receipt')
            ? 'Toque em “Concluir lote” e conte os volumes com o entregador. Você pode emitir o recibo enquanto as etiquetas são lidas.'
            : 'Não precisa esperar a leitura: as fotos vão para o servidor na hora. Ao terminar, toque em “Concluir lote” e dispense o entregador.'}</Alert>}
          <CameraCapture onCapture={(b, at) => add(b, true, at)} onFiles={(b) => add(b)} maxSide={1600} label="Fotografar etiquetas" keepOpen multiple sticky />
          {DEMO && <button type="button" className="min-h-11 rounded-xl border border-dashed border-line px-4 text-sm text-muted"
            onClick={async () => { for (let i = 0; i < 6; i++) await add(await demoLabel(i)); }}>Usar 6 etiquetas de exemplo</button>}
          <LabelNotes shots={shots} notes={labels.notes} />
          {shots.length > 0 && <p role="status" className="text-sm text-muted">{unsent ? `Salvo no servidor: ${sent} de ${shots.length}. ${missing} aguardando envio.` : `Salvo no servidor: ${sent} foto(s)${savedAt ? ` às ${clock(savedAt)}` : ''}. Você pode sair e continuar depois.`}</p>}
          {shots.length > 0 && (
            <ol className="grid grid-cols-3 sm:grid-cols-5 gap-2" aria-label="Etiquetas do lote">
              {shots.map((x, i) => (
                <li key={x.key} className="relative rounded-xl overflow-hidden bg-surface-2">
                  {x.photo ? <img src={x.photo.url} alt={`Etiqueta ${i + 1}`} className="h-24 w-full object-cover" /> : <Thumb path={x.path!} wide alt={`Etiqueta ${i + 1}`} />}
                  <span className="absolute top-1 left-1 text-[11px] px-1.5 rounded bg-surface">{i + 1}</span>
                  <span className="absolute bottom-1 left-1 right-1 text-[11px] px-1.5 rounded bg-surface flex items-center gap-1">
                    {x.state === 'sending' || x.state === 'queued' ? <><Loader2 className="w-4 h-4 animate-spin" />{x.state === 'queued' ? 'Na fila' : 'Enviando'}</>
                      : x.state === 'sent' ? <><CheckCircle2 className="w-4 h-4 text-success" />Enviada</>
                      : <button type="button" className="flex items-center gap-1 text-danger" onClick={() => send(x)} title={x.error}><XCircle className="w-4 h-4" />Reenviar</button>}
                  </span>
                  {x.state === 'error' && <button type="button" onClick={() => removeShot(x.key)} aria-label={`Remover etiqueta ${i + 1}`}
                    className="absolute top-1 right-1 p-1.5 rounded-full bg-surface"><Trash2 className="w-4 h-4" /></button>}
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : <>{live.error && <Lost at={live.at} error={live.error} busy={live.busy} onRetry={() => void load()} what={status ? 'Não foi possível atualizar o lote.' : 'Ainda não sabemos a situação deste lote.'} />}
        {!status ? !live.error && <Spinner label="Consultando o lote…" /> : <BatchReport status={status} repeated={labels.repeated} draft={draft.data?.receipt} onDraft={(receipt) => draft.save({ receipt })} onFix={setFix} onConfirm={async (items) => {
        const r = await rpc<{ confirmed: unknown[]; skipped: { id: string; why: string }[] }>('batch_confirm_items', { p_items: items });
        await load();
        if (r.confirmed.length) onDone();
        return r;
      }} />}</>}
    </Modal>
    {fix && <FixItem item={fix} units={units} draft={draft.data?.item?.id === fix.id ? draft.data.item : null} onDraft={(d) => { const item = d && { id: fix.id, ...d }; draft.setData((x) => ({ ...x, item })); draft.save({ item }); }} onClose={() => setFix(null)} onSave={async (unitId, recipient) => {
      const candidate = fix.reason === 'possible_duplicate' && fix.ocr?.duplicateOf;
      const r = await rpc<{ review?: boolean }>(candidate ? 'batch_resolve_checked' : 'batch_resolve_item', { p_item: fix.id, p_unit: unitId, p_recipient: recipient, p_storage_location: null, ...(candidate ? { p_candidate: candidate } : {}) });
      setFix(null); await load(); if (!r?.review) onDone();
    }} onDiscard={async () => {
      await rpc('batch_discard_item', { p_item: fix.id });
      setFix(null); await load();
    }} />}
    </>
  );
}

/** Relatório do entregador + andamento + pendências (só aparece o que precisa do porteiro). */
function BatchReport({ status: s, repeated, draft, onDraft, onFix, onConfirm }: { status: BatchStatus; repeated: { position: number; of: number }[]; onFix: (i: BatchItem) => void;
  draft?: DraftData['receipt']; onDraft: (d: DraftData['receipt']) => void;
  onConfirm: (items: { id: string; unit_id: string }[]) => Promise<{ confirmed: unknown[]; skipped: { id: string; why: string }[] }> }) {
  const t = useTenant();
  const c = s.counts;
  const withReceipt = t.hasModule('batch_receipt');
  const inQueue = c.queued + c.reading;
  // Híbrido: itens claros ficam prontos para conferência coletiva; os demais (inversão, reserva, dúvida) um a um.
  const ready = s.items.filter((x) => x.status === 'review' && x.reason === 'ready_to_confirm' && x.unit_id);
  const bulk = ready.filter((x) => x.ocr?.suggestion?.bulk);
  const problems = s.items.filter((x) => (x.status === 'review' || x.status === 'error') && !ready.includes(x));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(bulk.map((x) => x.id)));
  const [confirming, setConfirming] = useState(false);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const bulkKey = bulk.map((x) => x.id).join(',');
  useEffect(() => { setPicked((p) => new Set([...p].filter((id) => bulk.some((x) => x.id === id)))); }, [bulkKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = async () => {
    const items = bulk.filter((x) => picked.has(x.id)).map((x) => ({ id: x.id, unit_id: x.unit_id! }));
    if (!items.length) return;
    setConfirming(true); setConfirmMsg(null);
    try {
      const r = await onConfirm(items);
      setConfirmMsg(`${r.confirmed.length} registrada(s).${r.skipped.length ? ` ${r.skipped.length} precisa(m) de conferência individual.` : ''}`);
    } catch (e: any) { setConfirmMsg(e.message); } finally { setConfirming(false); }
  };
  const done = s.items.filter((x) => x.status === 'done');
  return (
    <div className="space-y-4">
      <section aria-label="Comprovante do entregador" className="rounded-xl border border-line p-3 space-y-1">
        <p className="text-xs text-muted">Entregador</p>
        <p className="text-lg font-semibold">{s.courier}{s.carrier ? <span className="text-muted font-normal"> · {s.carrier}</span> : null}</p>
        {withReceipt ? (
          <p className="text-sm"><strong>{s.total} {s.total === 1 ? 'foto' : 'fotos'}</strong> no lote · {s.received_by_name} · {dateTime(s.submitted_at || s.created_at, t.tenant.timezone)}</p>
        ) : <>
          <p className="text-sm"><strong>{s.total - c.discarded}</strong> encomenda(s) recebida(s) por {s.received_by_name} em {dateTime(s.submitted_at || s.created_at, t.tenant.timezone)}.</p>
          <p className="text-xs text-muted">O entregador já pode ser dispensado. A leitura das etiquetas e os avisos aos moradores seguem em segundo plano.</p>
        </>}
      </section>
      {withReceipt && <React.Suspense fallback={<p role="status">Carregando o recibo…</p>}>
        <ReceiptBox key={`${t.tenant.id}:${s.id}`} batchId={s.id} draft={draft} onDraft={onDraft} rev={`${s.status}:${c.done}:${c.review}:${c.error}:${c.discarded}`} />
      </React.Suspense>}
      {repeated.length > 0 && <Alert tone="warning">Repetição provável: {repeated.slice(0, 6).map((x) => `foto ${x.position} com a ${x.of}`).join('; ')}{repeated.length > 6 ? ` e mais ${repeated.length - 6}` : ''}. Confira os volumes. Nada foi retirado do lote.</Alert>}
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Registradas" value={c.done} tone="text-success" />
        <Stat label="Lendo" value={inQueue} tone="" spin={inQueue > 0} />
        <Stat label="Precisam de você" value={c.review + c.error} tone={c.review + c.error ? 'text-warning' : ''} />
      </div>
      {inQueue > 0 && <Alert>Lendo as etiquetas no servidor… Pode fechar esta janela: as pendências ficam em “Lotes recentes”.</Alert>}
      {s.status === 'done' && problems.length === 0 && (withReceipt
        ? <Alert>Leitura das etiquetas concluída. Confira a contagem física no recibo.</Alert>
        : <Alert tone="success">Lote concluído. Todas as encomendas foram registradas.</Alert>)}
      {done.some((x) => x.package_id) && <NoticeStatus packages={done.map((x) => x.package_id).filter((x): x is string => !!x)} />}
      {ready.length > 0 && (
        <section aria-label="Prontos para conferir" className="space-y-2">
          <p className="font-semibold">Prontos para conferir ({ready.length})</p>
          <p className="text-xs text-muted">Confira foto e unidade. Só os itens sem nenhuma dúvida podem ser confirmados juntos; os outros abrem um a um.</p>
          <ul className="space-y-2">
            {ready.map((x) => {
              const u = x.unit || [x.ocr?.block, x.ocr?.unit].filter(Boolean).join(' ');
              const isBulk = !!x.ocr?.suggestion?.bulk;
              return (
                <li key={x.id} className="flex gap-3 items-center rounded-xl border border-line p-2">
                  {isBulk
                    ? <input type="checkbox" className="h-6 w-6 shrink-0" aria-label={`Confirmar etiqueta ${x.position}`} checked={picked.has(x.id)}
                        onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(x.id); else n.delete(x.id); return n; })} />
                    : <span className="h-6 w-6 shrink-0" aria-hidden />}
                  <Thumb path={x.photo_path} />
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium">{u || 'Unidade sugerida'}{x.ocr?.recipientName ? ` · ${x.ocr.recipientName}` : ''}</p>
                    <p className="text-xs text-muted break-words">{(x.ocr?.suggestion?.reasons || []).join(' ') || 'Leitura clara.'}</p>
                  </div>
                  {!isBulk && <Button type="button" variant="secondary" onClick={() => onFix(x)}>Conferir</Button>}
                </li>
              );
            })}
          </ul>
          {bulk.length > 0 && <Button type="button" className="w-full min-h-12" loading={confirming} disabled={!picked.size} onClick={confirm}>
            Confirmar {picked.size} selecionada(s)</Button>}
          {confirmMsg && <Alert>{confirmMsg}</Alert>}
        </section>
      )}
      {problems.length > 0 && (
        <section aria-label="Pendências do lote" className="space-y-2">
          <p className="font-semibold">Pendências: toque para resolver</p>
          <ul className="space-y-2">
            {problems.map((x) => (
              <li key={x.id} className="flex gap-3 items-center rounded-xl border border-warning/40 bg-warning-bg p-2">
                <Thumb path={x.photo_path} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-medium">{reasonText(x.reason)}</p>
                  {!!x.ocr?.suggestion?.reasons?.length && <p className="text-xs break-words">{x.ocr.suggestion.reasons.join(' ')}</p>}
                  {x.ocr?.suggestion?.hint && <p className="text-xs text-warning">{x.ocr.suggestion.hint}</p>}
                  <p className="text-xs text-muted break-words">{[x.ocr?.recipientName && `Para: ${x.ocr.recipientName}`, [x.ocr?.block, x.ocr?.unit].filter(Boolean).join(' ') && `Lido: ${[x.ocr?.block, x.ocr?.unit].filter(Boolean).join(' ')}`, x.ocr?.trackingCode].filter(Boolean).join(' · ') || 'Nada lido'}</p>
                </div>
                <Button type="button" variant="secondary" onClick={() => onFix(x)}>Resolver</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {done.length > 0 && (
        <section aria-label="Registradas no lote" className="space-y-1">
          <p className="font-semibold">Registradas</p>
          <ul className="divide-y divide-line text-sm">
            {done.map((x) => (
              <li key={x.id} className="py-2 flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-success shrink-0" aria-hidden />
                <span className="min-w-0">{x.unit || '—'}{x.recipient ? ` · ${x.recipient}` : ''}{x.carrier ? ` · ${x.carrier}` : ''}{x.storage ? ` · guardar em ${x.storage}` : ''}</span></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Avisos da conferência no aparelho: orientam a refazer ou digitar depois; a foto segue no lote. */
function LabelNotes({ shots, notes }: { shots: Shot[]; notes: Record<string, LabelNote> }) {
  const list = shots.map((s, i) => ({ n: i + 1, note: notes[s.key], of: shots.findIndex((x) => x.key === notes[s.key]?.repeatOf) + 1 })).filter((x) => x.note);
  if (!list.length) return null;
  return <div role="status" aria-label="Avisos das fotos" className="rounded-xl border border-warning/40 bg-warning-bg p-3 text-sm space-y-1">
    <ul className="space-y-1">{list.slice(-4).map(({ n, note, of }) => <li key={n}><strong>Foto {n}</strong> {note.issues.filter((i) => i !== 'repetida').map((i) => ISSUE_TEXT[i]).join(' e ')}{note.issues.includes('repetida') ? `${note.issues.length > 1 ? ', ' : ''}${of ? `parecida com a foto ${of}` : ISSUE_TEXT.repetida}` : ''}.</li>)}</ul>
    <p>{list.some((x) => x.note.issues.some((i) => i !== 'repetida')) ? 'Se quiser, fotografe de novo, de perto e sem reflexo, ou digite os dados na conferência.' : 'Confira se são dois volumes.'} O lote continua normalmente.</p>
  </div>;
}

function Stat({ label, value, tone, spin }: { label: string; value: number; tone: string; spin?: boolean }) {
  return <div className="rounded-xl border border-line p-3"><p className="text-xs text-muted">{label}</p>
    <p className={`text-2xl font-semibold flex items-center gap-2 ${tone}`}>{value}{spin && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}</p></div>;
}

/** Consulta que falhou: o que se sabe, de quando é e o que fazer. A tentativa automática continua. */
function Lost({ what, error, at, busy, onRetry }: { what: string; error: string; at: number; busy: boolean; onRetry: () => void }) {
  return <Alert tone="warning"><div className="space-y-2"><p role="status"><strong>{what}</strong> {at ? `Mostrando a situação das ${clock(at)}. ` : ''}{error} {busy ? 'Tentando de novo…' : 'Nova tentativa automática em instantes.'}</p>
    <Button type="button" variant="secondary" disabled={busy} onClick={onRetry}>Tentar novamente</Button></div></Alert>;
}

/** Foto do lote (bucket privado: URL assinada curta). */
function Thumb({ path, big, wide, alt = 'Etiqueta' }: { path: string; big?: boolean; wide?: boolean; alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let live = true; signedUrl(path, 300).then((u) => live && setUrl(u)).catch(() => {}); return () => { live = false; }; }, [path]);
  const cls = big ? 'w-full max-h-72 object-contain rounded-xl bg-surface-2' : wide ? 'h-24 w-full object-cover' : 'h-16 w-16 rounded-lg object-cover shrink-0 bg-surface-2';
  if (!url) return <div className={`${cls} ${wide ? 'grid place-items-center text-xs text-muted' : ''}`} {...(wide ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}>{wide && 'Foto salva'}</div>;
  return big ? <ExpandablePhoto src={url} alt="Foto da etiqueta do lote" className={cls} zoom /> : <img src={url} alt={alt} className={cls} />;
}

/** Pendência: escolher a unidade (e o destinatário) e registrar. Mesmas regras do recebimento normal. */
function FixItem({ item, units, draft, onDraft, onClose, onSave, onDiscard }: {
  item: BatchItem; units: UnitRow[]; draft: DraftData['item']; onDraft: (d: { unit_id: string | null; q: string; recipient: string } | null) => void; onClose: () => void; onSave: (unitId: string, recipient: string | null) => Promise<void>; onDiscard: () => Promise<void>;
}) {
  const t = useTenant();
  const [q, setQ] = useState(draft?.q ?? [item.ocr?.block, item.ocr?.unit].filter(Boolean).join(' '));
  const [unitId, setUnitId] = useState<string | null>(draft ? draft.unit_id : item.unit_id || null);
  const [recipient, setRecipient] = useState(draft?.recipient ?? (item.ocr?.recipientName || ''));
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } onDraft({ unit_id: unitId, q: q.slice(0, 60), recipient: recipient.slice(0, 120) }); }, [q, unitId, recipient]); // eslint-disable-line react-hooks/exhaustive-deps
  const [residents, setResidents] = useState<{ name: string; status: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unit = units.find((u) => u.id === unitId);
  useEffect(() => {
    setResidents([]);
    if (unitId) rpc<{ name: string; status: string }[]>('unit_residents_for_staff', { p_tenant: t.tenant.id, p_unit: unitId }).then((r) => setResidents(r.filter((x) => x.status === 'active'))).catch(() => {});
  }, [unitId, t.tenant.id]);
  const run = async (f: () => Promise<void>) => { setBusy(true); setError(null); try { await f(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  return (
    <Modal title="Resolver pendência" onClose={onClose} footer={<>
      {error && <div className="basis-full"><Alert tone="danger">{error}</Alert></div>}
      <Button type="button" variant="secondary" className="min-h-12" disabled={busy} onClick={() => run(onDiscard)}>Tirar do lote</Button>
      <Button type="button" className="min-h-12" loading={busy} onClick={() => (unitId ? run(async () => { await onSave(unitId, recipient.trim() || null); onDraft(null); }) : setError('Escolha a unidade.'))}>{item.reason === 'possible_duplicate' ? 'Conferi: é outro volume' : 'Registrar'}</Button></>}>
      <div className="space-y-3">
        <span hidden data-guardado />
        <Thumb path={item.photo_path} big />
        <p className="text-sm"><Badge tone="warning">{reasonText(item.reason)}</Badge></p>
        {!!item.ocr?.suggestion?.reasons?.length && <ul className="text-sm list-disc pl-5">{item.ocr.suggestion.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        {item.ocr?.suggestion?.hint && <Alert>{item.ocr.suggestion.hint}</Alert>}
        {!unitId && item.ocr?.suggestion?.candidate_unit && (() => {
          const cu = units.find((u) => u.id === item.ocr?.suggestion?.candidate_unit);
          return cu && (
            <button type="button" className="min-h-11 px-3 rounded-lg border border-warning bg-warning-bg text-sm text-left"
              onClick={() => { setUnitId(cu.id); setQ(unitName(cu.block, cu.label, t.unitLabels)); }}>
              Unidade para conferir: {unitName(cu.block, cu.label, t.unitLabels)} — compare com a etiqueta antes de usar
            </button>);
        })()}
        {item.reason === 'possible_duplicate' && <p className="text-sm text-muted">Registro anterior: {item.ocr?.duplicateReceivedAt ? new Date(item.ocr.duplicateReceivedAt).toLocaleString('pt-BR') : '—'}. Rastreio: {item.ocr?.duplicateTracking || 'não informado'}. Se for o mesmo volume, escolha “Tirar do lote”.</p>}
        {t.hasModule('pre_alert') && <React.Suspense fallback={null}><PreAlertHint item={item} /></React.Suspense>}
        <Field label="Unidade" hint={unit ? `Selecionada: ${unitName(unit.block, unit.label, t.unitLabels)}` : 'Digite bloco e número, ex.: “A 101”.'}>
          <Input value={q} onChange={(e) => { setQ(e.target.value); setUnitId(null); }} placeholder="Buscar unidade" autoComplete="off" />
        </Field>
        {!unitId && q && (
          <div className="flex flex-wrap gap-2" role="listbox" aria-label="Unidades encontradas">
            {matchUnits(units, q, !!item.ocr?.suggestion?.engine).slice(0, 12).map((u) => <button type="button" role="option" aria-selected={false} key={u.id} onClick={() => { setUnitId(u.id); setQ(unitName(u.block, u.label, t.unitLabels)); }}
              className="min-h-11 px-3 rounded-lg border border-line bg-surface hover:bg-surface-2 text-sm">{unitName(u.block, u.label, t.unitLabels)}</button>)}
          </div>
        )}
        <Field label="Destinatário"><Input value={recipient} onChange={(e) => setRecipient(e.target.value)} maxLength={120} /></Field>
        <Chips label="Moradores da unidade" options={residents.map((r) => r.name)} selected={[recipient]} onPick={setRecipient} />
      </div>
    </Modal>
  );
}

interface RecentBatch { id: string; status: string; courier: string; created_at: string; total: number; done: number; pending: number; processing: number }
interface OpenBatch { id: string; courier: string; carrier: string | null; created_at: string; total: number; updated_at: string }
/** Lotes das últimas 48 h: rascunhos de quem está logado (continuar ou descartar) e lotes concluídos com leitura ou pendência. */
export function RecentBatches({ onOpen, version }: { onOpen: (id: string) => void; version?: string }) {
  const t = useTenant(), { session } = useSession(), [drop, setDrop] = useState<OpenBatch | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const live = useLive<{ list: RecentBatch[]; open: OpenBatch[] }>(`lotes:${t.tenant.id}:${session?.user.id ?? ''}:${version ?? ''}`, {
    load: async () => { const [list, open] = await Promise.all([rpc<RecentBatch[]>('batch_list', { p_tenant: t.tenant.id }), rpc<OpenBatch[]>('batch_drafts', { p_tenant: t.tenant.id })]); return { list, open }; },
    every: 8000, settled: (d) => !d.list.some((b) => b.processing > 0) });
  const shown = (live.data?.list || []).filter((b) => b.processing > 0 || b.pending > 0), open = live.data?.open || [];
  const discard = async () => { if (!drop) return; setBusy(true); setError(''); try { await rpc('batch_discard', { p_batch: drop.id }); setDrop(null); await live.refresh(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  return <>
    {live.error && !live.fatal && <Lost at={live.at} error={live.error} busy={live.busy} onRetry={() => void live.refresh()} what="Não foi possível consultar os lotes." />}
    {open.length > 0 && <section aria-label="Lotes para continuar" className="dk-panel">
      <div className="dk-bar"><h2>Lotes para continuar <span className="dk-count">{open.length}</span></h2></div>
      <ul className="dk-rows">{open.map((b) => <li key={b.id} className="dk-line">
        <div><p className="font-semibold">{b.courier}</p><p className="text-sm text-muted">{b.total} foto(s) salva(s) · última às {dateTime(b.updated_at, t.tenant.timezone)} · ainda não concluído</p></div>
        <span className="dk-end"><Button type="button" variant="ghost" aria-label={`Descartar rascunho de ${b.courier}`} onClick={() => { setError(''); setDrop(b); }}>Descartar</Button><Button type="button" onClick={() => onOpen(b.id)}>Continuar lote</Button></span></li>)}</ul>
    </section>}
    {shown.length > 0 && <section aria-label="Lotes recentes" className="dk-panel">
      <div className="dk-bar"><h2>Lotes recentes <span className="dk-count">{shown.length}</span></h2></div>
      <ul className="dk-rows">
        {shown.map((b) => (
          <li key={b.id} className="dk-line">
            <div><p className="font-semibold">{b.courier}</p><p className="text-sm text-muted">{dateTime(b.created_at, t.tenant.timezone)} · {b.done}/{b.total} registradas
              {b.processing > 0 && <> · <span className="inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" aria-hidden />lendo {b.processing}</span></>}</p></div>
            <span className="dk-end">{b.pending > 0 && <Badge tone="warning">{b.pending} pendência(s)</Badge>}<Button type="button" variant="secondary" onClick={() => onOpen(b.id)}>{b.pending > 0 ? 'Resolver' : 'Ver'}</Button></span>
          </li>
        ))}
      </ul>
    </section>}
    {drop && <Modal title="Descartar rascunho" onClose={() => setDrop(null)} footer={<>{error && <div className="basis-full"><Alert tone="danger">{error}</Alert></div>}<Button type="button" variant="secondary" className="min-h-12" disabled={busy} onClick={() => setDrop(null)}>Manter o lote</Button><Button type="button" variant="danger" className="min-h-12" loading={busy} onClick={discard}>Descartar rascunho</Button></>}>
      <p>O lote de <strong>{drop.courier}</strong>, com {drop.total} foto(s), sai da lista e não será lido nem registrado. Confira se os volumes foram recebidos de outra forma.</p></Modal>}
  </>;
}

/** Demonstração: etiquetas fictícias geradas no navegador (sem câmera). */
function demoLabel(i: number): Promise<Blob> {
  const c = document.createElement('canvas'); c.width = 480; c.height = 300;
  const g = c.getContext('2d')!;
  g.fillStyle = ['#fff8e7', '#eef6ff', '#f2fbf0', '#fff0f0', '#f6f0ff', '#f0fbff'][i % 6]; g.fillRect(0, 0, 480, 300);
  g.fillStyle = '#111'; g.font = 'bold 26px sans-serif'; g.fillText(`Etiqueta de exemplo ${i + 1}`, 24, 60);
  // Barras fictícias em posições diferentes: cada exemplo tem um desenho próprio, como etiquetas de verdade.
  for (let k = 0, x = 24 + (i % 3) * 90; k < 34 && x < 440; k++) { const w = 2 + ((k * (i + 3) * 7) % 5); g.fillRect(x, 84 + (i % 2) * 70, w, 64); x += w + 2 + ((k * (i + 2)) % 4); }
  g.font = 'bold 18px sans-serif'; g.fillStyle = '#b91c1c'; g.fillText('DEMONSTRAÇÃO · DADOS FICTÍCIOS', 24, 270);
  return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('Falha ao gerar imagem.'))), 'image/jpeg', 0.85));
}

export const BatchIcon = Layers;
export const BatchRetryIcon = RotateCcw;
