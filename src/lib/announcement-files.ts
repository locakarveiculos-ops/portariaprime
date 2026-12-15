/**
 * Anexos de comunicado (puro, testado em tests/announcement-files.test.mjs). Mesma lista do banco
 * (app.announcement_file_kind): PDF, Word, Excel, PowerPoint, texto, CSV, imagens e vídeo. Até 5 arquivos:
 * vídeo até 50 MB (limite de upload do projeto), demais até 20 MB.
 */
export const MAX_FILES = 5;
export const MAX_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export type FileKind = 'pdf' | 'image' | 'doc' | 'sheet' | 'slides' | 'text' | 'video';

const TYPES: Record<string, { mime: string[]; kind: FileKind }> = {
  pdf: { mime: ['application/pdf'], kind: 'pdf' },
  jpg: { mime: ['image/jpeg'], kind: 'image' }, jpeg: { mime: ['image/jpeg'], kind: 'image' },
  png: { mime: ['image/png'], kind: 'image' }, webp: { mime: ['image/webp'], kind: 'image' },
  doc: { mime: ['application/msword'], kind: 'doc' },
  docx: { mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'], kind: 'doc' },
  xls: { mime: ['application/vnd.ms-excel'], kind: 'sheet' },
  xlsx: { mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], kind: 'sheet' },
  csv: { mime: ['text/csv', 'text/plain'], kind: 'sheet' },
  ppt: { mime: ['application/vnd.ms-powerpoint'], kind: 'slides' },
  pptx: { mime: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'], kind: 'slides' },
  txt: { mime: ['text/plain'], kind: 'text' },
  mp4: { mime: ['video/mp4'], kind: 'video' },
  mov: { mime: ['video/quicktime'], kind: 'video' },
  webm: { mime: ['video/webm'], kind: 'video' },
};
export const ACCEPT = Object.keys(TYPES).map((e) => `.${e}`).join(',');
export const KIND_LABEL: Record<FileKind, string> = { pdf: 'PDF', image: 'Imagem', doc: 'Word', sheet: 'Planilha', slides: 'Apresentação', text: 'Texto', video: 'Vídeo' };

export const extOf = (name: string) => (/\.([A-Za-z0-9]{2,5})$/.exec(name)?.[1] || '').toLowerCase();

/** Nome exibido ao morador: sem caminho, sem caracteres proibidos, até 120 caracteres, extensão preservada. */
export function safeName(name: string) {
  const base = name.split(/[\\/]/).pop() || 'arquivo';
  const clean = base.replace(/[:*?"<>|\u0000-\u001f]/g, '').replace(/^\.+/, '').replace(/\s+/g, ' ').trim() || 'arquivo';
  if (clean.length <= 120) return clean;
  const ext = extOf(clean);
  return `${clean.slice(0, 120 - ext.length - 1)}.${ext}`;
}

/** Confere um arquivo escolhido. Devolve o MIME a gravar no armazenamento, ou o motivo da recusa. */
export function checkFile(f: { name: string; type: string; size: number }): { ok: true; mime: string; kind: FileKind; ext: string } | { ok: false; error: string } {
  const ext = extOf(f.name);
  const t = TYPES[ext];
  if (!t) return { ok: false, error: `${safeName(f.name)}: tipo não permitido. Use PDF, Word, Excel, PowerPoint, texto, CSV, imagem ou vídeo (MP4, MOV ou WebM).` };
  if (f.size <= 0) return { ok: false, error: `${safeName(f.name)}: arquivo vazio.` };
  if (t.kind === 'video' ? f.size > MAX_VIDEO_BYTES : f.size > MAX_BYTES) {
    return { ok: false, error: t.kind === 'video' ? `${safeName(f.name)}: o vídeo pode ter no máximo 50 MB.` : `${safeName(f.name)}: cada arquivo pode ter no máximo 20 MB.` };
  }
  // Alguns celulares não informam o tipo (vazio) ou mandam genérico: usa o da extensão. Tipo diferente do esperado = recusa.
  const declared = (f.type || '').toLowerCase();
  if (declared && declared !== 'application/octet-stream' && !t.mime.includes(declared)) {
    return { ok: false, error: `${safeName(f.name)}: o conteúdo não corresponde à extensão do arquivo.` };
  }
  return { ok: true, mime: declared && t.mime.includes(declared) ? declared : t.mime[0], kind: t.kind, ext: ext === 'jpeg' ? 'jpg' : ext };
}

export const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
