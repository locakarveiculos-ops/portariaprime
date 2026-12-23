import React, { useCallback, useEffect, useState } from 'react';
import { Megaphone, Paperclip, Send, X } from 'lucide-react';
import { useTenant } from '../../lib/tenant';
import { rpc } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { reencode } from '../../lib/files';
import { dateTime, unitName } from '../../lib/format';
import { loadUnits, matchUnits, type UnitRow } from '../../lib/packages';
import { Alert, Badge, Button, Card, Chips, Empty, Field, Input, Spinner, inputCls, toast } from '../../components/ui';
import { PageTitle } from './atlantico/context';
import { AnnouncementImage } from '../../components/AnnouncementImage';
import { AnnouncementAttachments, type Attachment } from '../../components/AnnouncementAttachments';
import { ACCEPT, MAX_FILES, checkFile, safeName, sizeText, type FileKind } from '../../lib/announcement-files';

/**
 * Comunicados do síndico pelo app (não usa WhatsApp nem e-mail).
 * Destino: todos os moradores, blocos ou unidades. Até 5 anexos (PDF, Office, texto, CSV, imagens até 20 MB; vídeo até 50 MB);
 * imagens são reduzidas no aparelho (sem localização), os demais vão como estão.
 * O morador recebe no sino / Notificações do app e um push no celular (se ativou as notificações).
 */
type Scope = 'all' | 'blocks' | 'units';
interface Sent { id: string; title: string; body: string; scope: Scope; blocks: string[] | null; units: string[] | null;
  image_path: string | null; attachments?: Attachment[]; recipients: number; read: number; created_at: string; author: string | null }
interface Picked { key: string; blob: Blob; name: string; mime: string; ext: string; kind: FileKind; preview: string | null }

export function ComunicadosPage() {
  const t = useTenant();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [blocks, setBlocks] = useState<string[]>([]);
  const [allBlocks, setAllBlocks] = useState<string[]>([]);
  const [units, setUnits] = useState<UnitRow[]>([]);
  const [picked, setPicked] = useState<UnitRow[]>([]);
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<Picked[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<Sent[] | null>(null);

  const load = useCallback(() => rpc<Sent[]>('announcement_list', { p_tenant: t.tenant.id }).then(setHistory).catch((e) => setError(e.message)), [t.tenant.id]);
  useEffect(() => {
    void load();
    rpc<string[]>('announcement_blocks', { p_tenant: t.tenant.id }).then(setAllBlocks).catch(() => {});
    loadUnits(t.tenant.id).then((u) => setUnits(u.filter((x) => x.active))).catch(() => {});
  }, [t.tenant.id, load]);
  const freeAll = (list: Picked[]) => list.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));

  const pickFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    setError(null);
    const add: Picked[] = [];
    for (const f of Array.from(list)) {
      if (files.length + add.length >= MAX_FILES) { setError(`Anexe no máximo ${MAX_FILES} arquivos.`); break; }
      const c = checkFile(f);
      if (c.ok === false) { setError(c.error); continue; }
      try {
        // Imagem: reencodar tira localização e dados da câmera e reduz o tamanho. Documento vai como está.
        const image = c.kind === 'image';
        const blob = image ? await reencode(f, { max: 1600, quality: 0.85 }) : f;
        add.push({ key: crypto.randomUUID(), blob, name: image ? safeName(f.name).replace(/\.[^.]+$/, '.jpg') : safeName(f.name),
          mime: image ? 'image/jpeg' : c.mime, ext: image ? 'jpg' : c.ext, kind: c.kind, preview: image ? URL.createObjectURL(blob) : null });
      } catch (e: any) { setError(`${safeName(f.name)}: ${e.message}`); }
    }
    setFiles((x) => [...x, ...add]);
  };
  const removeFile = (key: string) => setFiles((x) => { freeAll(x.filter((f) => f.key === key)); return x.filter((f) => f.key !== key); });

  const recipientsText = scope === 'all' ? 'todos os moradores e a equipe deste condomínio' : scope === 'blocks' ? `bloco(s) ${blocks.join(', ')}`
    : `${picked.length} unidade(s)`;

  const send = async () => {
    setError(null);
    if (title.trim().length < 2) return setError('Informe um título.');
    if (body.trim().length < 2) return setError('Escreva a mensagem.');
    if (scope === 'blocks' && !blocks.length) return setError('Escolha pelo menos um bloco.');
    if (scope === 'units' && !picked.length) return setError('Escolha pelo menos uma unidade.');
    if (!window.confirm(`Enviar este comunicado para ${recipientsText} pelo app?`)) return;
    setBusy(true);
    try {
      // Arquivos primeiro (um de cada vez, com progresso); o comunicado só sai se todos subirem.
      const uploaded: { path: string; name: string; mime: string }[] = [];
      for (const [i, f] of files.entries()) {
        setProgress(`Enviando anexo ${i + 1} de ${files.length}: ${f.name} (${sizeText(f.blob.size)})…`);
        const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
        const path = `${t.tenant.id}/announcement-files/${hex}.${f.ext}`;
        const { error: ue } = await supabase.storage.from('announcement-files').upload(path, f.blob, { contentType: f.mime, upsert: false });
        if (ue) throw new Error(`Falha ao enviar ${f.name}. Verifique a conexão e tente de novo.`);
        uploaded.push({ path, name: f.name, mime: f.mime });
      }
      setProgress('Enviando comunicado…');
      const r = await rpc<{ recipients: number }>('announcement_send_v2', { p_tenant: t.tenant.id, p_title: title.trim(), p_body: body.trim(),
        p_scope: scope, p_blocks: scope === 'blocks' ? blocks : null, p_units: scope === 'units' ? picked.map((u) => u.id) : null, p_files: uploaded });
      toast.success(`Comunicado enviado para ${r.recipients} pessoa(s).`);
      freeAll(files);
      setTitle(''); setBody(''); setFiles([]); setPicked([]); setBlocks([]); setScope('all');
      await load();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); setProgress(null); }
  };

  const found = q.trim() ? matchUnits(units, q).filter((u) => !picked.some((p) => p.id === u.id)).slice(0, 12) : [];

  return (
    <div className="space-y-4">
      <PageTitle className="text-2xl font-semibold flex items-center gap-2"><Megaphone className="w-6 h-6" aria-hidden /> Comunicados</PageTitle>
      <Alert>“Todos” inclui moradores e equipe deste condomínio. O comunicado fica na central do app; o push chega aos aparelhos com notificações ativadas, se o canal estiver habilitado no condomínio. Não vai por WhatsApp nem e-mail.</Alert>
      <Card className="space-y-3">
        <Field label="Título"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="Ex.: Manutenção do elevador" /></Field>
        <Field label="Mensagem" hint={`${body.length}/2000`}>
          <textarea className={`${inputCls} min-h-32`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
        </Field>

        <div className="space-y-2">
          <p className="text-sm font-medium">Anexos (opcional)</p>
          <p className="text-xs text-muted">Até {MAX_FILES} arquivos: PDF, Word, Excel, PowerPoint, texto, CSV ou imagem (até 20 MB) e vídeo MP4, MOV ou WebM (até 50 MB).</p>
          {files.length > 0 && (
            <ul className="space-y-2" aria-label="Anexos escolhidos">
              {files.map((f) => (
                <li key={f.key} className="flex items-center gap-3 rounded-xl border border-line p-2">
                  {f.preview ? <img src={f.preview} alt="" className="h-12 w-12 rounded-lg object-cover" /> : <Paperclip className="w-6 h-6 shrink-0 text-primary" aria-hidden />}
                  <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-medium">{f.name}</span><span className="text-xs text-muted">{sizeText(f.blob.size)}</span></span>
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => removeFile(f.key)} aria-label={`Remover anexo ${f.name}`}><X className="w-4 h-4" /></Button>
                </li>
              ))}
            </ul>
          )}
          {files.length < MAX_FILES && (
            <label className="inline-flex items-center gap-2 min-h-11 px-4 rounded-xl border border-dashed border-line cursor-pointer text-sm">
              <Paperclip className="w-4 h-4" aria-hidden /> Anexar arquivos
              <input type="file" multiple accept={ACCEPT} className="sr-only" aria-label="Anexar arquivos" disabled={busy}
                onChange={(e) => { void pickFiles(e.target.files); e.target.value = ''; }} />
            </label>
          )}
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Enviar para</p>
          <div role="radiogroup" aria-label="Destino" className="inline-flex flex-wrap rounded-xl border border-line bg-surface p-1">
            {([['all', 'Todos'], ['blocks', 'Blocos'], ['units', 'Unidades']] as const).map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => setScope(v)}
                className={`px-4 min-h-10 rounded-lg text-sm ${scope === v ? 'bg-surface-2 font-semibold' : ''}`}>{l}</button>
            ))}
          </div>
          {scope === 'blocks' && (allBlocks.length
            ? <Chips label="Blocos" options={allBlocks} selected={blocks} onPick={(b) => setBlocks((x) => (x.includes(b) ? x.filter((y) => y !== b) : [...x, b]))} />
            : <p className="text-sm text-muted">Este condomínio não tem blocos cadastrados. Use “Todos” ou “Unidades”.</p>)}
          {scope === 'units' && (
            <div className="space-y-2">
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar unidade, ex.: 5A 03" aria-label="Buscar unidade" />
              {found.length > 0 && <div className="flex flex-wrap gap-2" role="listbox" aria-label="Unidades encontradas">
                {found.map((u) => <button key={u.id} type="button" role="option" aria-selected={false} onClick={() => { setPicked((p) => [...p, u]); setQ(''); }}
                  className="min-h-10 px-3 rounded-lg border border-line bg-surface hover:bg-surface-2 text-sm">{unitName(u.block, u.label, t.unitLabels)}</button>)}
              </div>}
              {picked.length > 0 && <div className="flex flex-wrap gap-2" aria-label="Unidades escolhidas">
                {picked.map((u) => <button key={u.id} type="button" onClick={() => setPicked((p) => p.filter((x) => x.id !== u.id))}
                  className="min-h-10 px-3 rounded-full bg-primary text-primary-fg text-sm inline-flex items-center gap-1" aria-label={`Remover ${unitName(u.block, u.label, t.unitLabels)}`}>
                  {unitName(u.block, u.label, t.unitLabels)} <X className="w-3 h-3" aria-hidden /></button>)}
              </div>}
            </div>
          )}
        </div>

        {progress && <p role="status" className="text-sm text-muted">{progress}</p>}
        {error && <Alert tone="danger">{error}</Alert>}
        <Button type="button" className="w-full sm:w-auto min-h-12" loading={busy} onClick={send}><Send className="w-4 h-4" /> Enviar comunicado</Button>
      </Card>

      <section aria-label="Comunicados enviados" className="space-y-2">
        <h2 className="font-semibold">Enviados</h2>
        {!history ? <Spinner /> : history.length === 0 ? <Empty title="Nenhum comunicado enviado ainda" /> : (
          <ul className="space-y-2">
            {history.map((a) => (
              <li key={a.id}><Card className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{a.title}</p>
                  <Badge tone="neutral">{a.read}/{a.recipients} leram</Badge>
                </div>
                <p className="text-sm whitespace-pre-wrap break-words">{a.body}</p>
                {a.image_path && <AnnouncementImage path={a.image_path} />}
                {a.attachments && a.attachments.length > 0 && <AnnouncementAttachments files={a.attachments} />}
                <p className="text-xs text-muted">{dateTime(a.created_at, t.tenant.timezone)} · {a.scope === 'all' ? 'Todo o condomínio'
                  : a.scope === 'blocks' ? `Blocos: ${(a.blocks || []).join(', ')}` : `Unidades: ${(a.units || []).join(', ')}`}{a.author ? ` · ${a.author}` : ''}</p>
              </Card></li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
