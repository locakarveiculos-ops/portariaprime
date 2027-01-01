// Aplicativo de verdade no navegador, banco de verdade (descartável) por trás: as chamadas ao Supabase são atendidas aqui,
// com a sessão de cada pessoa fictícia e as regras do servidor. Nenhuma rede sai da máquina.
import { createHash } from 'node:crypto';

/** rule({fn, args, n, uid}) => Error | {status} | {delay} | {lost: true} | undefined. `lost`: o banco executa e a resposta se perde. */
export function browserDb(db, lab, { rule } = {}) {
  const sessions = new Map(), kinds = new Map(), calls = [], strange = [], errors = []; let tail = Promise.resolve();
  const one = (f) => { const r = tail.then(f); tail = r.catch(() => {}); return r; }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const session = (uid, email) => { const token = `e2e.${Buffer.from(uid).toString('base64url')}.x`; sessions.set(token, uid); return { access_token: token, refresh_token: 'e2e', token_type: 'bearer', expires_in: 36000, expires_at: Math.floor(Date.now() / 1000) + 36000, user: { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, factors: [], email_confirmed_at: '2026-01-01T00:00:00Z' } }; };
  const kind = (fn) => { if (!kinds.has(fn)) kinds.set(fn, one(() => db.sql(`select p.proretset rs, pg_get_function_arguments(p.oid) a from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn])).then((r) => r[0])); return kinds.get(fn); };
  const rpc = async (uid, fn, args) => {
    const k = await kind(fn); if (!k) throw Object.assign(new Error(`Could not find the function public.${fn}`), { code: 'PGRST202' });
    const js = new Set([...String(k.a).matchAll(/(\w+) jsonb/g)].map((m) => m[1])), keys = Object.keys(args), vals = keys.map((x) => (js.has(x) && args[x] !== null ? JSON.stringify(args[x]) : args[x])), list = keys.map((x, i) => `${x} => $${i + 1}${js.has(x) ? '::jsonb' : ''}`).join(', ');
    const rows = await one(() => db.as(uid, k.rs ? `select to_jsonb(x) r from public.${fn}(${list}) x` : `select to_jsonb(public.${fn}(${list})) r`, vals)); return k.rs ? rows.map((r) => r.r) : rows[0]?.r ?? null;
  };
  const table = async (uid, u) => {
    const name = u.pathname.split('/').pop(); if (!/^[a-z_0-9]+$/.test(name)) throw new Error('tabela');
    const cols = []; let depth = 0, cur = ''; for (const ch of u.searchParams.get('select') || '*') { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && !depth) { cols.push(cur); cur = ''; } else cur += ch; } cols.push(cur);
    const plain = cols.map((c) => c.trim()).filter((c) => /^(\*|[a-z_0-9]+)$/.test(c)), nested = cols.map((c) => c.trim()).filter((c) => c.includes('(')).map((c) => c.split(/[(:!]/)[0]), where = [], vals = [];
    for (const [k, v] of u.searchParams) { if (['select', 'order', 'limit', 'offset', 'or', 'and', 'columns'].includes(k) || !/^[a-z_0-9]+$/.test(k)) continue; const m = /^(not\.)?(eq|neq|gt|gte|lt|lte|in|is|ilike|like)\.(.*)$/s.exec(v); if (!m) continue; const ops = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }; let c;
      if (ops[m[2]]) { vals.push(m[3]); c = `"${k}"::text ${ops[m[2]]} $${vals.length}`; if (!['eq', 'neq'].includes(m[2])) c = `"${k}" ${ops[m[2]]} $${vals.length}`; } else if (m[2] === 'in') { vals.push(m[3].slice(1, -1).split(',').map((x) => x.replace(/^"|"$/g, ''))); c = `"${k}"::text = any($${vals.length})`; } else if (m[2] === 'is') c = `"${k}" is ${/^(null|true|false)$/.test(m[3]) ? m[3] : 'null'}`; else { vals.push(m[3].replace(/\*/g, '%')); c = `"${k}" ilike $${vals.length}`; }
      where.push(m[1] ? `not (${c})` : c); }
    const order = (u.searchParams.get('order') || '').split(',').filter((o) => /^[a-z_0-9]+(\.(asc|desc))?(\.nulls(first|last))?$/.test(o)).map((o) => { const [c, d] = o.split('.'); return `"${c}" ${d === 'desc' ? 'desc' : 'asc'}`; }), limit = Number(u.searchParams.get('limit')) || 1000;
    const rows = await one(() => db.as(uid, `select to_jsonb(t) r from (select ${plain.length ? plain.map((c) => (c === '*' ? '*' : `"${c}"`)).join(', ') : '1 as x'} from public.${name}${where.length ? ` where ${where.join(' and ')}` : ''}${order.length ? ` order by ${order.join(', ')}` : ''} limit ${limit}) t`, vals)); return rows.map((r) => ({ ...r.r, ...Object.fromEntries(nested.map((n) => [n, null])) }));
  };
  const json = (r, b, status = 200, headers = {}) => r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*', ...headers }, body: b === undefined ? '' : JSON.stringify(b) });

  /** Liga um contexto do navegador. api: respostas próprias para /api/* do aplicativo. */
  const attach = async (ctx, { app, who, email, api = {}, storage = {} }) => {
    const s = who ? session(who, email || 'pessoa@e2e.invalid') : null;
    await ctx.addInitScript(([v, extra]) => { try { if (v) localStorage.setItem('sb-e2e-teste-auth-token', JSON.stringify(v)); for (const [k, x] of Object.entries(extra)) localStorage.setItem(k, x); } catch { /* sem armazenamento */ } }, [s, storage]);
    await ctx.route('**/*', async (r) => {
      const q = r.request(), u = new URL(q.url()); if (['data:', 'blob:'].includes(u.protocol)) return r.continue();
      if (u.origin === new URL(app).origin) { if (!u.pathname.startsWith('/api/')) return r.continue(); const f = api[u.pathname]; calls.push({ fn: u.pathname, args: q.postDataJSON?.() }); return f ? json(r, await f(q)) : json(r, {}); }
      if (u.hostname !== 'e2e-teste.supabase.co') { strange.push(`${q.method()} ${u.host}${u.pathname}`); return r.abort(); }
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      const uid = sessions.get((q.headers().authorization || '').replace(/^Bearer /, '')) || null, m = /\/rest\/v1\/rpc\/([a-z_0-9]+)$/.exec(u.pathname);
      try {
        if (u.pathname.startsWith('/auth/v1/')) return json(r, u.pathname.endsWith('/user') ? s?.user : s);
        if (m || /\/rest\/v1\/[a-z_0-9]+$/.test(u.pathname)) {
          const fn = m ? m[1] : `tabela:${u.pathname.split('/').pop()}`, args = m ? JSON.parse(q.postData() || '{}') : {}, call = { fn, args, uid, at: Date.now(), n: calls.filter((c) => c.fn === fn).length + 1 }; calls.push(call);
          const x = await rule?.(call); if (x?.delay) await sleep(x.delay); if (x instanceof Error || x?.abort) { call.failed = true; return r.abort('connectionfailed'); } if (x?.status) { call.failed = true; return json(r, { message: 'indisponível' }, x.status); }
          if (!m && q.method() !== 'GET' && q.method() !== 'HEAD') return json(r, []);
          const data = m ? await rpc(uid, fn, args) : await table(uid, u); call.done = Date.now(); if (x?.lost) { call.lost = true; return r.abort('connectionfailed'); }
          const single = /vnd\.pgrst\.object/.test(q.headers().accept || ''); return json(r, single ? data[0] ?? null : data, single && !data.length ? 406 : 200, Array.isArray(data) ? { 'content-range': `0-${data.length}/${data.length}` } : {});
        }
        if (/\/storage\/v1\/object\/sign\//.test(u.pathname) && q.method() === 'POST') return json(r, { signedURL: `/object/sign${u.pathname.split('/object/sign')[1]}?token=e2e` });
        const o = /\/storage\/v1\/object\/(?:sign\/)?([a-z-]+)\/(.+)$/.exec(u.pathname);
        if (o && q.method() === 'GET') { const f = lab.files.get(decodeURIComponent(o[2])); return f ? r.fulfill({ status: 200, contentType: 'image/jpeg', body: f, headers: { 'access-control-allow-origin': '*' } }) : json(r, { message: 'Object not found' }, 404); }
        if (o && q.method() === 'POST') {
          const path = decodeURIComponent(o[2]), call = { fn: 'envio', args: { path }, uid, n: calls.filter((c) => c.fn === 'envio').length + 1 }; calls.push(call); const x = await rule?.(call); if (x?.delay) await sleep(x.delay); if (x instanceof Error || x?.abort) return r.abort('connectionfailed');
          if (lab.files.has(path)) return json(r, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }, 400);
          const body = q.postDataBuffer(), i = body.indexOf(Buffer.from([0xff, 0xd8, 0xff])), bytes = i >= 0 ? body.subarray(i, body.lastIndexOf(Buffer.from([0xff, 0xd9])) + 2) : body; lab.files.set(path, bytes);
          await one(() => db.service(`insert into storage.objects (bucket_id, name, owner, metadata) values ($1, $2, $3, jsonb_build_object('size', $4::int, 'eTag', $5::text))`, [o[1], path, uid, bytes.length, createHash('md5').update(bytes).digest('hex')])); return json(r, { Key: `${o[1]}/${path}`, Id: crypto.randomUUID(), path });
        }
        return json(r, []);
      } catch (e) { errors.push(`${m?.[1] || u.pathname}: ${e.message}`); return json(r, { message: e.message, code: e.code || 'XX000' }, 400); }
    });
    return s;
  };
  return { attach, calls, strange, errors, one, of: (fn) => calls.filter((c) => c.fn === fn), service: (sql, p) => one(() => db.service(sql, p)), sql: (q, p) => one(() => db.sql(q, p)) };
}
