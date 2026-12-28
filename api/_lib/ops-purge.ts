/** Descarte por prazo: o registro já saiu do banco; o arquivo só sai da fila quando o serviço de arquivos confirma a remoção. */
export async function purgeOpsFiles(svc: any): Promise<{ removed: number } | { error: string } | null> {
  const { data: gone } = await svc.rpc('ops_purge_take', { p_limit: 100 });
  if (!Array.isArray(gone) || !gone.length) return null;
  const paths = gone.map((x: { path: string }) => x.path);
  const { error } = await svc.storage.from('ops-files').remove(paths);
  if (error) return { error: error.message };
  await svc.rpc('ops_purge_done', { p_bucket: 'ops-files', p_paths: paths });
  return { removed: paths.length };
}
