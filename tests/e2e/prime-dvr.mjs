// PP-19 e PP-22 · Bancada local sem equipamento. Quatro fontes RTSP de vídeo gerado (QA_SOURCES=9 ou 16 mede o mosaico maior). Nenhum dado de produção.
// Também cobre PP-20 (gravação sintética pelo leitor real, com reprodução no navegador) e PP-22 (fluxo de detalhe).
// QA_LONG=<minutos> acrescenta o ensaio longo: várias renovações com sinal do gateway, perda de um canal, rede lenta, queda e retomada.
import { strict as assert } from 'node:assert';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { setup } from '../db/operations-fixture.mjs';
import { mediaTicket, publicKeys } from '../../api/totem/_media.ts';
import { SignJWT } from 'jose';
const dir = mkdtempSync(join(tmpdir(), 'pp-video-'));
const children = [],
  servers = [],
  seen = new Set(),
  errors = [];
const mtx = process.env.MEDIAMTX_BIN || 'mediamtx',
  WIN = process.platform === 'win32',
  agent = join(dir, WIN ? 'pp-gateway.exe' : 'pp-gateway');
const ip = '127.0.0.1',
  app = 'https://prime.invalid',
  origin = 'https://media.invalid';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const save = (path, obj) => writeFileSync(path, JSON.stringify(obj), { mode: 0o600 });
let browser, db;
const COUNT = Number(process.env.QA_SOURCES || 4), LONG = Number(process.env.QA_LONG || 0);
assert([4, 9, 16].includes(COUNT));
const publishers = {};
function run(file, args) {
  const child = spawn(file, args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(child);
  child.stderr.on('data', (b) => {
    if (process.env.LAB_DEBUG === '1') console.error(String(b).replace(/rtsp:\/\/[^ ]+/g, '[RTSP]'));
  });
  child.on('error', () => errors.push('falha ao executar ' + file));
  return child;
}
async function listen(callback) {
  const s = createServer(callback);
  await new Promise((ok, fail) => s.once('error', fail).listen(0, ip, ok));
  const port = s.address().port;
  if (callback) servers.push(s);
  else await new Promise((r) => s.close(r));
  return port;
}
async function until(fn, n = 60) {
  for (let i = 0; i < n; i++) {
    try {
      if (await fn()) return;
    } catch {}
    await delay(250);
  }
  throw Error('Tempo da bancada esgotado');
}
try {
  // O agente é de Linux e recusa arquivo e pasta sem modo 0600/0700, que o Windows não representa. QA_WIN_LAB=1 mede capacidade nativa
  // com uma cópia temporária que dispensa só essas duas conferências; as permissões continuam provadas no Linux (TestDVRPrivatePaths).
  const overlay = [];
  if (WIN) {
    assert.equal(process.env.QA_WIN_LAB, '1', 'No Windows, só para medir capacidade: use QA_WIN_LAB=1');
    const real = resolve('gateway/agent/video.go'), copy = join(dir, 'video.go.txt'), checks = [' && f.Mode().Perm()&0077 == 0', ' || parent.Mode().Perm()&0077 != 0'];
    let text = readFileSync(real, 'utf8');
    for (const c of checks) { assert.equal(text.split(c).length, 2); text = text.replace(c, ''); }
    writeFileSync(copy, text);
    writeFileSync(join(dir, 'overlay.json'), JSON.stringify({ Replace: { [real]: copy } }));
    overlay.push('-overlay', join(dir, 'overlay.json'));
  }
  execFileSync('go', ['build', ...overlay, '-o', agent, '.'], {
    cwd: 'gateway/agent',
    env: { ...process.env, GOPROXY: 'off' },
  });
  const env = await setup();
  db = env.db;
  const { A, B, porA, porB, sindA, owner, morA, setModule, asRecent } = env;
  const one = randomUUID(),
    two = randomUUID(),
    ids = [one, two, ...Array.from({ length: COUNT - 2 }, () => randomUUID())],
    secret = randomBytes(32).toString('hex');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.PRIME_MEDIA_PRIVATE_KEY = privateKey.export({ format: 'pem', type: 'pkcs8' });
  process.env.PRIME_MEDIA_ORIGIN = origin;
  const jwks = await (await publicKeys()).text();
  const { publicKey } = generateKeyPairSync('ed25519');
  const commandPublicKey = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  await setModule(A, 'concierge', true);
  await setModule(A, 'cctv', true);
  const [{ r: g }] = await asRecent(sindA, "select public.gateway_create($1,'Gateway bancada','linux') r", [
    A,
  ]);
  const cloudPort = await listen(async (req, res) => {
    try {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/totem/media-jwks') return res.end(jwks);
      let raw = '';
      for await (const b of req) raw += b;
      const body = JSON.parse(raw);
      if (req.url === '/api/totem/gateway-pair') {
        const [{ r }] = await db.service("select public.gateway_pair($1,$2,'lab') r", [
          body.code,
          sha(secret),
        ]);
        return res.end(
          JSON.stringify({
            gatewayId: r.gateway_id,
            tenantId: r.tenant_id,
            gatewaySecret: secret,
            commandPublicKey,
          }),
        );
      }
      if (req.url === '/api/totem/gateway-sync') {
        assert.equal(req.headers['x-gateway-secret'], secret);
        assert(!/password|username|127\.0\.0\.1|rtsp:|\/ch1/.test(raw), 'relato lateral com endereço ou credencial');
        const [{ r }] = await db.service('select public.gateway_sync($1,$2::jsonb) r', [sha(secret), raw]);
        assert.equal(r.rejected ?? 0, 0);
        return res.end(JSON.stringify({ suspended: !!r.suspended, events: r.events, rejected: r.rejected, dials: [] }));
      }
      assert.equal(req.url, '/api/totem/gateway-heartbeat');
      assert.equal(req.headers['x-gateway-secret'], secret);
      assert(!/password|username|127\.0\.0\.1|rtsp:|\/ch1/.test(raw));
      assert.equal(body.devices.length, COUNT);
      const [{ r }] = await db.service('select public.gateway_heartbeat($1, now(), $2::jsonb) r', [
        sha(secret),
        JSON.stringify(body.devices),
      ]);
      res.end(JSON.stringify({ gatewayId: r.gateway_id, suspended: r.suspended, commands: r.commands }));
    } catch (e) {
      errors.push(e.message.slice(0, 75));
      res.writeHead(400);
      res.end('{}');
    }
  });
  const cloud = 'http://' + ip + ':' + cloudPort;
  const rtsp = await listen(),
    http = await listen(),
    protectedPort = await listen();
  assert.notEqual(rtsp, http);
  const source = join(dir, 'dvr.yml');
  save(source, {
    rtsp: true,
    rtspAddress: ip + ':' + rtsp,
    rtspTransports: ['tcp'],
    hls: false,
    webrtc: false,
    rtmp: false,
    moq: false,
    srt: false,
    paths: { ...Object.fromEntries(ids.map((_, i) => ['ch' + (i + 1), {}])), ch1hd: {} },
  });
  const server = run(mtx, [source]);
  await delay(850);
  assert.equal(server.exitCode, null, 'servidor RTSP não iniciou');
  const inputs = [
    ['ch1', '320x240', 'testsrc2'],
    ['ch2', '480x270', 'smptebars'],
    ['ch3', '384x216', 'testsrc'],
    ['ch4', '640x360', 'smptehdbars'],
    ...Array.from({ length: COUNT - 4 }, (_, i) => ['ch' + (i + 5), '320x180', i % 2 ? 'testsrc' : 'testsrc2']),
  ];
  // Com 9 ou 16 canais o vídeo é codificado antes e só retransmitido: num DVR real quem codifica é o equipamento, não o computador do gateway.
  const encode = ['-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '12'];
  const target = (name) => ['-f', 'rtsp', '-rtsp_transport', 'tcp', 'rtsp://' + ip + ':' + rtsp + '/' + name];
  const publish = (name, size, pattern) => {
    const live = ['-f', 'lavfi', '-i', pattern + '=size=' + size + ':rate=12'], file = join(dir, name + '.mkv');
    if (COUNT > 4 && !existsSync(file)) execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-t', '30', ...live, ...encode, file]);
    publishers[name] = run('ffmpeg', ['-loglevel', 'error', '-nostdin', '-re', ...(COUNT > 4 ? ['-stream_loop', '-1', '-i', file, '-c', 'copy'] : [...live, ...encode]), ...target(name)]);
  };
  for (const input of inputs) publish(...input);
  publish('ch1hd', '1280x720', 'testsrc2');
  const config = join(dir, 'config.json'),
    out = join(dir, 'bridge.yml');
  const devices = ids.map((id, i) => ({
    id,
    name: 'DVR · Canal ' + (i + 1),
    device_type: 'nvr',
    driver: 'rtsp',
    capabilities: ['stream'],
    address: ip + ':' + rtsp,
    vendor: 'Laboratório',
    model: 'DVR virtual',
    firmware: '1',
    // O canal 1 tem também o fluxo principal, usado só quando ele está sozinho na tela.
    video: { mode: 'rtsp', path: '/ch' + (i + 1), ...(i === 0 ? { detail: { mode: 'rtsp', path: '/ch1hd' } } : {}) },
  }));
  // PP-20: dois arquivos vizinhos, uma lacuna e um terceiro depois dela.
  const filmed = Math.floor(Date.now() / 1000) * 1000 - 3600e3,
    folder = join(dir, 'gravacoes', one),
    stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const clips = [0, 10, 60].map((s) => stamp(filmed + s * 1000) + '_10.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10:duration=10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '10', '-movflags', '+faststart', join(folder, clips[0])]);
  for (const c of clips.slice(1)) writeFileSync(join(folder, c), readFileSync(join(folder, clips[0])));
  save(config, {
    cloud,
    state_dir: join(dir, 'state'),
    archive_dir: join(dir, 'gravacoes'),
    devices,
    discovery: { allowed_cidrs: ['127.0.0.1/32'] },
  });
  async function cli(...args) {
    const p = run(agent, args);
    await new Promise((resolve, reject) =>
      p.once('exit', (c) =>
        c === 0 ? resolve() : reject(Error('Agente ' + args[0] + ' saiu com ' + c + ' ' + errors.join(' '))),
      ),
    );
  }
  await cli('pair', '-cloud', cloud, '-state', join(dir, 'state'), '-code', g.pair_code);
  await cli('video', '-config', config, '-out', out, '-port', String(http));
  if (!WIN) assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(Object.keys(JSON.parse(readFileSync(out)).paths).length, COUNT + 1, 'cada canal e o detalhe do canal 1');
  const bridge = run(mtx, [out]);
  const entry = run(agent, ['serve', '-config', config, '-out', out, '-port', String(protectedPort)]);

  await delay(1400);
  assert.equal(bridge.exitCode, null, 'ponte MediaMTX não iniciou');
  await cli('run', '-config', config, '-once');
  assert.equal(errors.length, 0, errors.join(' '));
  const rpc = (user, device) =>
    db.rpc(user, 'prime_cameras', { p_tenant: A, ...(device ? { p_device: device } : {}) });
  const before = await rpc(porA);
  assert.equal(before.length, COUNT);
  assert(before.every((d) => !d.ready && d.state === 'online'));
  await assert.rejects(rpc(porA, one));
  for (const id of ids)
    for (const st of ['tested_lab', 'tested_field']) {
      // Somente neste Postgres efêmero. Nunca grava homologações de cliente.
      await db.rpc(owner, 'platform_prime_camera_review', {
        p_tenant: A,
        p_device: id,
        p_model: 'DVR virtual',
        p_firmware: '1',
        p_state: st,
        p_evidence: 'LAB-SINTETICO',
      });
    }
  await assert.rejects(rpc(porB, one));
  await assert.rejects(rpc(morA, one));
  const issued = new Map();
  let pending = Promise.resolve();
  function enqueue(f) {
    const task = pending.then(f);
    pending = task.catch(() => {});
    return task;
  }
  async function ticket(id, detail = false) {
    issued.set(id, (issued.get(id) || 0) + 1);
    assert((await rpc(porA, id)).ready);
    return (await mediaTicket(A, id, porA, detail)).json();
  }
  const t = await ticket(one),
    path = new URL(t.url).pathname,
    base = 'http://' + ip + ':' + protectedPort;
  const get = (url, token) =>
    fetch(base + url, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
  await until(async () => [401, 403].includes((await get(path)).status));
  assert.equal(entry.exitCode, null);
  const expired = await new SignJWT({
    mediamtx_permissions: [{ action: 'read', path: 'prime/' + A + '/' + one }],
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'prime-media-v1', typ: 'JWT' })
    .setSubject(porA)
    .setJti(randomUUID())
    .setIssuedAt(Math.floor(Date.now() / 1000) - 150)
    .setIssuer('portaria-prime')
    .setAudience('prime-video')
    .setExpirationTime(Math.floor(Date.now() / 1000) - 90)
    .sign(privateKey);
  const foreign = (await (await mediaTicket(B, one, porB)).json()).token;
  for (const [url, token] of [
    [path, expired],
    [path, foreign],
    [path.replace(one, two), t.token],
    [path.replace('/index', '/hd/index'), t.token],
    [path, 'invalid'],
  ]) {
    const r = await get(url, token);
    assert([401, 403].includes(r.status), 'esperado bloqueio, HTTP ' + r.status);
  }
  console.log('PP-19 · OK · pareamento, inventário, autorização, isolamento, canal incorreto e expiração');
  const start = Date.now();
  const probe = await get(path, t.token);
  assert.equal(probe.status, 200);
  assert.match(await probe.text(), /#EXTM3U/);
  console.log('PP-19 · OK · RTSP → HLS real. Primeiro manifesto em', Date.now() - start, 'ms');
  const { outputFiles } = await build({
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    outfile: 'bundle.js',
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
 import React from 'react'; import {createRoot} from 'react-dom/client';
 import {Cameras} from './src/pages/tenant/operations/Video'; createRoot(document.body).render(<Cameras/>);`,
    },
    plugins: [
      {
        name: 'local',
        setup(es) {
          es.onResolve({ filter: /\/(api|tenant|mode)$/ }, (a) => ({ path: a.path, namespace: 'lab' }));
          es.onLoad({ filter: /.*/, namespace: 'lab' }, () => ({
            contents: `
 export const useRefreshWhileVisible=()=>{}, useTenant=()=>({tenant:{id:'${A}'}}), DEMO=false, friendly=e=>e.message, rpc=(fn)=>fn==='ops_view'?window.labWall():window.labList(),api=(path,b)=>window.labTicket(b.device,b.detail);
 `,
          }));
        },
      },
    ],
  });
  // O esbuild também emite CSS. A página usa o CSS real de dist e carrega apenas o JS da bancada.
  const js = outputFiles.find((f) => f.path.endsWith('.js'));
  assert(js, 'JS da bancada DVR ausente');
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  // O CSS do build faz parte do ensaio: sem ele o vídeo ampliado cobre os controles do mosaico.
  const cssFile = readdirSync('dist/assets').find((x) => /^index-.*\.css$/.test(x));
  assert(cssFile, 'rode npm run build antes');
  const css = readFileSync(join('dist/assets', cssFile), 'utf8');
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('labTicket', (id, detail) => enqueue(() => ticket(id, detail === true)));
  await page.exposeFunction('labList', () => rpc(porA));
  // Limite do mosaico como o banco devolveria depois da medição desta mesma bancada.
  await page.exposeFunction('labWall', () => ({ mosaic: { max_tiles: COUNT, budget_kbps: COUNT * 1200 }, devices: ids.map((id, i) => ({ id, bitrate_kbps: 1000, functions: {}, detail: i === 0 })) }));
  let slow = 0, down = false;
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    if (u.origin === app)
      return route.fulfill(
        u.pathname === '/app.js'
          ? { contentType: 'application/javascript', body: Buffer.from(js.contents) }
          : {
              contentType: 'text/html',
              body:
                '<!DOCTYPE html><html lang="pt-BR" data-theme="dark"><head><meta charset="utf-8"><style>' +
                css +
                '</style></head><body class="max-w-6xl mx-auto space-y-4 p-6"><script type="module" src="/app.js"></script></body></html>',
            },
      );
    if (u.origin !== origin || !['/prime/', '/archive/'].some((k) => u.pathname.startsWith(k + A + '/'))) return route.abort();
    const headers = {
      'access-control-allow-origin': app,
      'access-control-allow-headers': 'authorization,range',
      'access-control-allow-methods': 'GET,OPTIONS',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const token = req.headers().authorization;
    if (!token?.startsWith('Bearer ')) return route.abort();
    if (down) return route.abort();
    if (slow) await delay(slow);
    try {
      const r = await get(u.pathname + u.search, token.slice(7));
      const b = Buffer.from(await r.arrayBuffer());
      if (process.env.LAB_DEBUG === '1') console.log('HTTP', r.status, u.pathname.split('/').pop());
      if (r.ok && /\.(mp4|m4s|ts)$/.test(u.pathname)) seen.add(u.pathname);
      await route.fulfill({
        status: r.status,
        contentType: r.headers.get('content-type') || 'application/octet-stream',
        headers,
        body: b,
      });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await page.goto(app);
  const search = page.getByRole('searchbox');
  await search.fill('canal 2');
  assert.equal(await page.getByRole('button', { name: 'Visualizar', exact: true }).count(), 1);
  await search.fill('');
  const playStart = Date.now();
  const open = page.getByRole('button', { name: 'Visualizar', exact: true });
  if (COUNT > 4) await page.getByLabel('Tamanho do mosaico').selectOption(String(COUNT));
  await page.getByRole('button', { name: 'Abrir mosaico' }).click();
  try {
    await page.waitForFunction(
      (n) => {
        const v = [...document.querySelectorAll('video')];
        return (
          v.length === n &&
          v.every((x) => x.currentTime > 0.1) &&
          (n > 4 || v
            .map((x) => x.videoWidth)
            .sort()
            .join(',') === '320,384,480,640')
        );
      },
      COUNT,
      { timeout: COUNT > 4 ? 120000 : 45000 },
    );
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(0, 600), errors);
    throw e;
  }
  console.log(
    COUNT > 4 ? `PP-22 · OK · ${COUNT} canais simultâneos em Chromium. Do clique ao mosaico em` : 'PP-19 · OK · quatro canais em Chromium, larguras 320, 384, 480 e 640. Do clique ao mosaico em',
    Date.now() - playStart,
    'ms',
  );
  assert(ids.every((id) => [...seen].some((x) => x.includes(id))));
  const seg = [...seen].find((x) => x.includes(one) && x.includes('seg'));
  assert(seg);
  assert([401, 403].includes((await get(seg)).status), 'segmento sem permissão');
  assert.equal((await get(seg, foreign)).status, 401);
  assert.equal((await get(seg, (await enqueue(() => ticket(two))).token)).status, 401);
  {
    // PP-20: índice, lacuna, permissão por trecho e reprodução com avanço, pelo mesmo leitor protegido que o túnel usa.
    await cli('run', '-config', config, '-once');
    for (const st of ['tested_lab', 'tested_field'])
      await db.rpc(owner, 'platform_device_function_review', { p_tenant: A, p_device: one, p_fn: 'arquivo', p_state: st, p_protocol: 'Arquivo local', p_channel: 1, p_evidence: 'LAB-SINTETICO' });
    const at = (s) => new Date(filmed + s * 1000).toISOString(),
      ask = { p_tenant: A, p_device: one, p_from: at(0), p_until: at(40) };
    await assert.rejects(db.rpc(porA, 'archive_open', ask), /permiss/, 'ao vivo não dá arquivo');
    await db.sql("insert into cctv_rights (membership_id, tenant_id, archive) select id, $1, true from tenant_memberships where tenant_id=$1 and user_id=$2", [A, porA]);
    const opened = await db.rpc(porA, 'archive_open', ask);
    assert.deepEqual(opened.gaps.map((x) => [Date.parse(x.from), Date.parse(x.until)]), [[filmed + 20000, filmed + 40000]], 'lacuna visível');
    const pass = (from, until, aud = 'prime-archive', device = one) =>
      new SignJWT({ pp: { path: A + '/' + device, from, until, mode: 'archive' } }).setProtectedHeader({ alg: 'RS256', kid: 'prime-media-v1', typ: 'JWT' }).setIssuer('portaria-prime').setAudience(aud).setSubject(porA).setIssuedAt().setJti(randomUUID()).setExpirationTime('60s').sign(privateKey);
    const good = await pass(at(0), at(40)), root = '/archive/' + A + '/' + one + '/', index = await (await get(root + 'index.json', good)).json();
    assert.deepEqual(index.segments.map((x) => x.name), clips.slice(0, 2));
    for (const [file, token] of [[clips[2], good], [clips[0], (await ticket(one)).token], [clips[0], await pass(at(0), at(40), 'prime-ptz')], [clips[0], await pass(at(0), at(40), 'prime-archive', two)], ['..%2f..%2fconfig.json', good]]) assert([401, 403].includes((await get(root + file, token)).status), file);
    const seen20 = await page.evaluate(async ([url, token]) => {
      const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(await res.blob()); document.body.append(v); await v.play();
      const wait = (ok) => new Promise((done, fail) => { const t = setInterval(() => { if (ok()) { clearInterval(t); done(); } }, 50); setTimeout(() => { clearInterval(t); fail(Error('gravação parada em ' + v.currentTime)); }, 20000); });
      await wait(() => v.currentTime > 0.4); v.pause(); v.currentTime = 7; await wait(() => !v.seeking && Math.abs(v.currentTime - 7) < 0.3); const out = [v.videoWidth, Math.round(v.duration)]; v.remove(); return out;
    }, [origin + root + clips[0], good]);
    assert.deepEqual(seen20, [320, 10]);
    console.log('PP-20 · OK · gravação sintética pelo leitor real: índice, lacuna de 20 s, reprodução, avanço e recusa fora do trecho, canal e público');
  }
  if (process.env.QA_DVR) await page.screenshot({ path: process.env.QA_DVR, fullPage: true });
  if (process.env.QA_RENEW === '1') {
    const previous = new Map(issued);
    const initial = await page.locator('video').evaluateAll((v) => v.map((e) => e.currentTime));
    for (let t = 0; t < 7; t++) {
      await delay(9000);
      console.log(
        'Reprodução',
        9 * (t + 1),
        await page.locator('video').evaluateAll((v) => v.map((e) => [e.currentTime, e.readyState, e.paused])),
        [...issued.values()],
      );
    }
    const later = await page.locator('video').evaluateAll((v) => v.map((e) => e.currentTime));
    assert(later.length === COUNT && later.every((n, i) => n > initial[i] + 35));
    assert(ids.every((id) => issued.get(id) > previous.get(id)));
    console.log(`PP-19 · OK · ${COUNT} vídeos avançando após 63 segundos, autorização renovada por canal`);
  }
  if (LONG) {
    // Sinal do gateway como em operação: sem ele, a emissão de tickets para em 2 minutos.
    let beating = true, beats = 0;
    const beat = (async () => { while (beating) { await cli('run', '-config', config, '-once').then(() => beats++, (e) => errors.push(e.message)); await delay(15000); } })();
    const times = () => page.evaluate(() => [...document.querySelectorAll('strong')].map((s) => { const c = s.closest('[class*="space-y-2"]'), v = c?.querySelector('video'); return { nome: s.textContent, t: v ? v.currentTime : null, erro: /Reconectar/.test(c?.innerText || '') }; }).filter((x) => /Canal/.test(x.nome) && (x.t !== null || x.erro)));
    const moved = async (label, seconds, except = []) => { const a = await times(); await delay(seconds * 1000); const b = await times(); for (const x of b) if (!except.includes(x.nome)) { const y = a.find((q) => q.nome === x.nome); assert(!x.erro && x.t > (y?.t ?? 0) + seconds * 0.4, `${label}: ${x.nome} parou (${JSON.stringify(x)})`); } console.log(`Longo · ${label}: ${b.map((x) => `${x.nome.split('· ')[1]} ${x.erro ? 'indisponível' : x.t.toFixed(0) + ' s'}`).join(', ')}; emissões ${[...issued.values()].join('/')}`); return b; };
    const reconnect = async () => { for (let i = 0; i < 40; i++) { const b = page.getByRole('button', { name: 'Reconectar' }); if (!(await b.count())) { if ((await times()).every((x) => x.t > 0.1)) return; } else await b.first().click(); await delay(1500); } throw Error('retomada não concluída'); };
    const begin = Date.now(), first = new Map(issued);
    await moved('normal', 60);
    publishers.ch3.kill('SIGKILL');
    await delay(12000);
    await moved('canal 3 sem sinal, demais seguem', 40, ['DVR · Canal 3']);
    publish(...inputs[2]);
    await delay(9000);
    await reconnect();
    await moved('canal 3 de volta', 30);
    slow = 600;
    await moved('rede lenta (+600 ms por requisição)', 45);
    slow = 0;
    down = true;
    await delay(20000);
    down = false;
    await reconnect();
    await moved('rede retomada', 30);
    while (Date.now() - begin < LONG * 60000) await moved('regime', 50);
    beating = false; await beat;
    const renewals = ids.map((id) => issued.get(id) - first.get(id));
    assert(renewals.every((n) => n >= Math.floor((LONG * 60) / 45) - 2), 'renovações ' + renewals);
    console.log(`PP-19 · OK · ensaio longo de ${((Date.now() - begin) / 60000).toFixed(1)} min: ${renewals.join('/')} emissões por canal, ${beats} sinais do gateway, perda e retomada de um canal, rede lenta e queda sem derrubar os demais`);
  }
  await page.getByText('Zoom digital 1×', { exact: true }).first().click();
  await page.getByText('Zoom digital 2×', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Fechar todos' }).click();
  await page.locator('video').waitFor({ state: 'detached' });
  await open.first().click();
  await page.locator('video').waitFor();
  const wide = (w) => page.waitForFunction((n) => { const v = document.querySelector('video'); return v && v.videoWidth === n && v.currentTime > 0.1; }, w, { timeout: 60000 });
  await wide(320);
  await page.getByRole('button', { name: 'Ver em detalhe' }).click();
  await wide(1280);
  await page.getByRole('button', { name: 'Voltar à qualidade do mosaico' }).click();
  await wide(320);
  console.log('PP-22 · OK · mosaico no subfluxo (320), canal sozinho em detalhe (1280) com ticket próprio, e volta');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.locator('video').waitFor({ state: 'detached' });
  await pending;
  await setModule(A, 'cctv', false);
  await assert.rejects(ticket(one));
  assert.deepEqual(errors, []);
  console.log('PP-19 · OK · segmento protegido, aba oculta, módulo desligado e nova emissão negada');
} finally {
  await browser?.close();
  for (const cp of children.reverse())
    if (cp.exitCode === null && cp.signalCode === null) {
      const closed = new Promise((resolve) => cp.once('exit', resolve));
      cp.kill('SIGTERM');
      await Promise.race([closed, delay(1400)]);
      if (cp.exitCode === null && cp.signalCode === null) cp.kill('SIGKILL');
    }
  for (const s of servers) s.close();
  await db?.raw.close();
  rmSync(dir, { force: true, recursive: true });
}
