// Laboratório local. WebRTC com microfones sintéticos em dois perfis, sinalização pelo Postgres PGlite.
// HLS protegido com segmentos gerados pelo FFmpeg. A origem de mídia e o emissor de ticket são dublês.
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { setup } from '../db/operations-fixture.mjs';

const { db, A, morA, porA, uA, setModule } = await setup();
const temp = mkdtempSync(join(tmpdir(), 'prime-media-'));
const b = await chromium.launch({
  executablePath: process.env.CHROME_BIN,
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    ...(process.env.MEDIA_CASE === 'loopback' ? ['--allow-loopback-in-peer-connection'] : []),
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const errors = [];
try {
  await setModule(A, 'intercom', true);
  const { outputFiles } = await build({
    bundle: true,
    write: false,
    outfile: 'bundle.js',
    platform: 'browser',
    format: 'esm',
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {Intercom} from './src/pages/tenant/operations/Intercom';
 import {Cameras} from './src/pages/tenant/operations/Video';
 createRoot(document.body).render(location.pathname==='/video'?<Cameras/>:<Intercom/>)
 `,
    },
    plugins: [
      {
        name: 'laboratorio',
        setup(es) {
          es.onResolve({ filter: /\/(api|tenant|ResidentShell|ConciergeParts|mode)$/ }, (a) => ({
            path: a.path,
            namespace: 'lab',
          }));
          es.onLoad({ filter: /.*/, namespace: 'lab' }, () => ({
            contents: `
    export const DEMO=false, friendly=e=>e.message, newKey=()=>crypto.randomUUID();
    const staff=location.pathname!=='/morador';
    const tenant={id:'${A}',timezone:'America/Sao_Paulo'};
    const units=[{id:'${uA}',block:'A',label:'101'}];
    export const useActiveUnits=()=>units,useResident=()=>({units}),useRefreshWhileVisible=()=>{},useTenant=()=>({tenant,isStaff:staff});
    export const rpc=(fn,a)=>fn==='ops_view' && a.p_area==='devices'?Promise.resolve({devices:[]}):fn==='prime_cameras'?[{id:'cam',name:'Vídeo gerado',state:'online',ready:true,homologation:'tested_field'}]:window.testRpc(fn,a);
    export const api=async path=>path.endsWith('intercom-ice')?{iceServers:[]}:{url:'https://midia.invalid/prime/fixture/index.m3u8',token:'fixture'};
    `,
          }));
        },
      },
    ],
  });
  const origin = 'http://127.0.0.1:3019';
  let queue = Promise.resolve(),
    chunks = 0;
  async function open(role, user, browser = b, permissions = ['microphone']) {
    const p = await browser.newPage({ permissions });
    p.setDefaultTimeout(18000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.exposeFunction('testRpc', (name, args) => {
      assert.equal(name, 'prime_call');
      const op = queue.then(() => db.rpc(user, name, args));
      queue = op.catch(() => {});
      return op;
    });
    await p.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin === origin) {
        if (url.pathname === '/bundle.css') return route.fulfill({ contentType: 'text/css', body: outputFiles.find((f) => f.path.endsWith('.css')).text });
        if (url.pathname === '/bundle.js')
          return route.fulfill({
            body: Buffer.from(outputFiles.find((f) => f.path.endsWith('.js')).contents),
            contentType: 'application/javascript',
          });
        return route.fulfill({
          contentType: 'text/html',
          body: '<link rel="stylesheet" href="/bundle.css"><body><script type="module" src="/bundle.js"></script></body>',
        });
      }
      if (
        url.origin === 'https://midia.invalid' &&
        /^\/prime\/fixture\/(index\.m3u8|index\d+\.ts)$/.test(url.pathname)
      ) {
        const headers = {
          'access-control-allow-origin': origin,
          'access-control-allow-headers': 'authorization,range',
          'access-control-allow-methods': 'GET,OPTIONS',
        };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (req.headers().authorization !== 'Bearer fixture') {
          errors.push('Acesso sem ticket');
          return route.fulfill({ status: 401, headers });
        }
        const f = url.pathname.split('/').pop();
        if (f.endsWith('.ts')) chunks++;
        return route.fulfill({
          headers,
          body: readFileSync(join(temp, f)),
          contentType: f.endsWith('ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl',
        });
      }
      return route.abort();
    });
    await p.goto(origin + '/' + role);
    return p;
  }
  if (process.env.MEDIA_CASE === 'denied') {
    // Nega explicitamente no contexto de teste, sem depender de um diálogo nativo.
    const nb = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
      args: ['--use-fake-device-for-media-stream'],
    });
    try {
      const resident = await open('morador', morA, nb, []);
      const session = await resident.context().newCDPSession(resident);
      const { targetInfo } = await session.send('Target.getTargetInfo');
      await session.send('Browser.setPermission', {
        permission: { name: 'microphone' },
        setting: 'denied',
        origin,
        browserContextId: targetInfo.browserContextId,
      });
      await resident.getByRole('combobox').selectOption(uA);
      await resident.getByText('Ligar para portaria').click();
      await resident.getByText('Microfone sem permissão. Autorize no navegador para falar.').waitFor();
      assert.equal((await db.sql('select count(*)::int n from prime_calls'))[0].n, 0);
      console.log('Voz · microfone recusado, aviso exibido e nenhuma ligação criada.');
    } finally {
      await nb.close();
    }
  } else if (process.env.MEDIA_CASE !== 'video') {
    const resident = await open('morador', morA),
      staff = await open('porteiro', porA);
    await resident.getByRole('combobox').selectOption(uA);
    await resident.getByText('Ligar para portaria').click();
    if (process.env.MEDIA_CASE === 'no-ice') {
      await resident.getByText(/Sem conexão de áudio|Falha ao conectar o áudio/).waitFor();
      assert.equal(
        (await db.sql("select count(*)::int n from prime_calls where state in ('ringing','answered')"))[0].n,
        0,
      );
      console.log('Voz · sem rota de áudio, falha sinalizada e nenhuma ligação pendente.');
    } else {
      await staff.getByText('Atender', { exact: true }).click();
      await Promise.all([resident, staff].map((p) => p.getByText('Em conversa', { exact: true }).waitFor()));
      for (const p of [resident, staff]) {
        await p.waitForFunction(
          () =>
            document.querySelector('audio')?.srcObject?.getAudioTracks()[0]?.readyState === 'live' &&
            document.querySelector('audio').currentTime > 0,
        );
      }
      await staff.getByText('Silenciar', { exact: true }).click();
      await staff.getByText('Ativar microfone').click();
      await staff.getByText('Encerrar', { exact: true }).click();
      await resident.getByText('Encerrada', { exact: true }).waitFor();
      assert.equal(
        (await db.sql('select count(*)::int n from prime_calls where answer is not null or offer is not null'))[0]
          .n,
        0,
      );
      console.log(
        'Voz OK · dois navegadores, áudio recebido nas duas pontas, mudo, encerramento e descarte do SDP.',
      );
    }
    await resident.close();
    await staff.close();
  }
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x240:rate=24',
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '24',
      '-f',
      'hls',
      '-hls_time',
      '1',
      '-hls_list_size',
      '0',
      'index.m3u8',
    ],
    { cwd: temp },
  );
  const video = await open('video', porA);
  await video.getByText('Visualizar', { exact: true }).click();
  await video.waitForFunction(() => document.querySelector('video')?.currentTime > 0.1);
  assert.ok(chunks > 0);
  await video.getByText('Fechar', { exact: true }).click();
  await video.locator('video').waitFor({ state: 'detached' });
  console.log('HLS OK · manifesto e segmentos com autenticação, reprodução e encerramento.', chunks, 'segmentos.');
  assert.deepEqual(errors, []);
} catch (e) {
  for (const c of b.contexts())
    for (const p of c.pages()) console.log((await p.locator('body').innerText()).slice(0, 350));
  console.log('Erros', errors.slice(0, 4));
  throw e;
} finally {
  await b.close();
  await db.raw.close();
  rmSync(temp, { recursive: true, force: true });
}
