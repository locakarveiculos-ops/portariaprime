// Banco descartável visto como o servidor vê: cliente service_role (rpc/from/storage) e as mesmas chamadas por HTTP (PostgREST).
// Serve ao PGlite (testes) e ao PostgreSQL com várias conexões (bancada de carga). Falhas e demoras são escolhidas por quem ensaia.
// Nenhuma rede: o que não for reconhecido é recusado e anotado.
import { createHash } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** query(sql, params) => linhas, já como service_role. fault({fn,args,n}) => Error | {delay} | undefined, antes de chegar ao banco; after idem, depois. */
export function restDb(query, { fault, after, files = new Map(), copyMs = 0 } = {}) {
  const kinds = new Map(), calls = [];
  const kind = async (fn) => {
    if (!kinds.has(fn)) kinds.set(fn, query(`select p.proretset rs, t.typtype = 'c' or t.typname = 'record' comp, pg_get_function_arguments(p.oid) a from pg_proc p join pg_type t on t.oid = p.prorettype where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn]).then((r) => r[0]));
    return kinds.get(fn);
  };
  const act = async (rule, x) => { const r = await rule?.(x); if (r instanceof Error) throw r; if (r?.delay) await sleep(r.delay); };
  const rpc = async (fn, args = {}) => {
    const call = { fn, args, n: calls.filter((c) => c.fn === fn).length + 1 }; calls.push(call);
    try {
      await act(fault, call);
      const k = await kind(fn); if (!k) throw Object.assign(new Error(`Could not find the function public.${fn}`), { code: 'PGRST202' });
      const keys = Object.keys(args), jsonb = new Set([...String(k.a).matchAll(/(\w+) jsonb/g)].map((m) => m[1]));
      const vals = keys.map((x) => (jsonb.has(x) && args[x] !== null ? JSON.stringify(args[x]) : args[x])), list = keys.map((x, i) => `${x} => $${i + 1}${jsonb.has(x) ? '::jsonb' : ''}`).join(', ');
      const rows = await query(k.rs ? `select to_jsonb(x) r from public.${fn}(${list}) x` : `select to_jsonb(public.${fn}(${list})) r`, vals);
      const data = k.rs ? rows.map((r) => r.r) : rows[0]?.r ?? null;
      await act(after, { ...call, data }); call.data = data;
      return { data, error: null };
    } catch (e) { call.error = e.message; return { data: null, error: { message: e.message, code: e.code || 'XX000' } }; }
  };
  const objects = {
    stats: { copies: 0, removed: [] },
    async put(path, bytes, owner = null) { files.set(path, Buffer.from(bytes)); await query(`insert into storage.objects (bucket_id, name, owner, metadata) values ('tenant-private', $1, $2, jsonb_build_object('size', $3::int, 'mimetype', 'image/jpeg', 'eTag', $4::text)) on conflict do nothing`, [path, owner, files.get(path).length, createHash('md5').update(bytes).digest('hex')]); },
  };
  const bucket = {
    async download(p) { await act(fault, { fn: 'storage.download', args: { p } }); return files.has(p) ? { data: new Blob([files.get(p)]), error: null } : { data: null, error: { message: 'Object not found' } }; },
    async copy(a, b) {
      try {
        await act(fault, { fn: 'storage.copy', args: { a, b } });
        const bytes = files.get(a); if (!bytes) return { error: { message: 'Object not found' } };   // o servidor lê a origem no começo; a cópia demora
        if (copyMs) await sleep(copyMs);
        if (files.has(b)) return { error: { message: 'The resource already exists' } };
        await objects.put(b, bytes); objects.stats.copies++; await act(after, { fn: 'storage.copy', args: { a, b } }); return { error: null };
      } catch (e) { return { error: { message: e.message } }; }
    },
    async remove(list) { await act(fault, { fn: 'storage.remove', args: { list } }); for (const p of list) { files.delete(p); objects.stats.removed.push(p); await query(`delete from storage.objects where bucket_id = 'tenant-private' and name = $1`, [p]); } return { error: null }; },
  };
  const svc = { rpc, storage: { from: () => bucket } };

  const json = (b, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const strange = [];
  /** fetch para o código do servidor: banco por RPC, aparelhos inscritos e os provedores simulados informados. */
  const fetchOver = (providers = {}) => async (url, init = {}) => {
    const u = new URL(String(url)), m = /\/rest\/v1\/rpc\/([a-z_0-9]+)$/.exec(u.pathname);
    if (m) { const r = await rpc(m[1], init.body ? JSON.parse(init.body) : {}); return r.error ? json(r.error, 400) : r.data === null ? new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }) : json(r.data); }
    if (u.pathname.endsWith('/rest/v1/push_subscriptions')) return json(await query('select id, endpoint, p256dh, auth from public.push_subscriptions where tenant_id = $1 and user_id = $2', [u.searchParams.get('tenant_id').slice(3), u.searchParams.get('user_id').slice(3)]));
    for (const [prefix, reply] of Object.entries(providers)) if (String(url).startsWith(prefix)) return reply(u, init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null, init);
    strange.push(`${init.method || 'GET'} ${u.host}${u.pathname}`); throw new Error(`Rede externa bloqueada: ${u.host}`);
  };
  return { svc, rpc, files, objects, calls, strange, fetchOver, of: (fn) => calls.filter((c) => c.fn === fn) };
}

/** PGlite tem uma conexão: cada chamada vira uma transação inteira, uma depois da outra, mesmo com várias execuções em paralelo. */
export function serial(db) { let tail = Promise.resolve(); return (sql, params) => { const run = tail.then(() => db.service(sql, params)); tail = run.catch(() => {}); return run; }; }

/** Dois condomínios fictícios com o mesmo bloco e a mesma unidade, equipe própria e moradores com contato. */
export async function condos(db, n = 2) {
  const out = []; await db.sql('update public.plans set published = true');
  for (let i = 0; i < n; i++) {
    const s = `c${i}${Math.random().toString(36).slice(2, 7)}`, mail = (k) => `${k}@${s}.invalid`;
    const sind = await db.createUser(mail('s'), { name: 'Síndica Fictícia' }), por = await db.createUser(mail('p'), { name: 'Porteiro Fictício' }), mor = await db.createUser(mail('m'), { name: 'Ana Souza' });
    const { tenant_id: T } = await db.rpc(sind, 'provision_tenant', { p_request_id: crypto.randomUUID(), p_name: `Condomínio ${s}`, p_slug: s, p_document: cnpj(1000 + i), p_timezone: 'America/Sao_Paulo', p_plan_code: 'prime', p_cycle: 'monthly' });
    for (const [u, r] of [[por, 'porteiro'], [mor, 'morador']]) await db.sql(`insert into public.tenant_memberships (tenant_id, user_id, role, status) values ($1, $2, $3, 'active')`, [T, u, r]);
    const [{ id: U }] = await db.sql(`insert into public.units (tenant_id, block, label) values ($1, 'A', '101') returning id`, [T]);
    await db.sql(`insert into public.unit_memberships (tenant_id, unit_id, user_id, status) values ($1, $2, $3, 'active')`, [T, U, mor]);
    await db.sql(`insert into public.resident_contacts (tenant_id, unit_id, user_id, name, email, notify_email, phone, notify_whatsapp) values ($1, $2, $3, 'Ana Souza', $4, true, $5, true)`, [T, U, mor, mail('m'), `+55119${String(80000000 + i * 1000 + Math.floor(Math.random() * 999)).slice(0, 8)}`]);
    await db.sql('update public.tenant_settings set resident_release_minutes = 0 where tenant_id = $1', [T]);
    out.push({ T, U, sind, por, mor, slug: s, mail: mail('m') });
  }
  return out;
}
function cnpj(seed) { const d = String(10000000 + seed * 7919).slice(-8).split('').map(Number).concat(0, 0, 0, 1); for (const w of [[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2], [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]]) { const r = d.reduce((a, x, i) => a + x * w[i], 0) % 11; d.push(r < 2 ? 0 : 11 - r); } return d.join(''); }

/** Lote pronto pela porta de entrada real: cria, envia n fotos e (opcional) conclui. */
export async function lot(db, lab, c, n, { submit = true, who = c.por } = {}) {
  const b = await db.rpc(who, 'batch_create', { p_tenant: c.T, p_courier: 'Entregador Fictício', p_carrier: null, p_received_by_name: 'Porteiro Fictício' }), items = [];
  for (let i = 0; i < n; i++) { const bytes = Buffer.from(`foto ${b.id} ${i}`), sha = createHash('sha256').update(bytes).digest('hex'), path = `${c.T}/batches/${b.id}/${sha.slice(0, 32)}.jpg`; await lab.objects.put(path, bytes, who); items.push((await db.rpc(who, 'batch_add_item', { p_batch: b.id, p_path: path, p_sha: sha })).id); }
  if (submit) await db.rpc(who, 'batch_submit', { p_batch: b.id });
  return { id: b.id, items };
}
