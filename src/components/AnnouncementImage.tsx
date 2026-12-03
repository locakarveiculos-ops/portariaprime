import React, { useEffect, useState } from 'react';
import { signedUrl } from '../lib/files';
import { ExpandablePhoto } from './PhotoGallery';

/** Imagem de comunicado (bucket privado, URL assinada curta); toque amplia dentro do app, inclusive no quiosque. */
export function AnnouncementImage({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let live = true; signedUrl(path, 300).then((u) => live && setUrl(u)).catch(() => {}); return () => { live = false; }; }, [path]);
  return url ? <ExpandablePhoto src={url} alt="Imagem do comunicado" className="max-h-48 w-auto rounded-xl object-cover border border-line" /> : null;
}
