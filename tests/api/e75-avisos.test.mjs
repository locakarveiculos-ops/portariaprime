// E3 · texto da situação do aviso: só afirma o que há de prova, por canal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const { outputFiles } = await build({ bundle: true, write: false, platform: 'node', format: 'cjs', logLevel: 'silent', define: { 'import.meta.env': '{}' }, external: ['react', 'react-dom', 'react/jsx-runtime', '@supabase/supabase-js', 'lucide-react'],
  plugins: [{ name: 'sem-tela', setup(b) { b.onResolve({ filter: /^\.\.\/lib\/|^\.\/ui$/ }, (a) => ({ path: a.path, namespace: 'vazio' })); b.onLoad({ filter: /.*/, namespace: 'vazio' }, () => ({ contents: 'export const rpc = 0, useTenant = 0, useRefreshWhileVisible = 0, Button = 0;' })); } }],
  stdin: { resolveDir: process.cwd(), loader: 'ts', contents: "export { noticeLines } from './src/components/NoticeStatus';" } });
const m = { exports: {} }; new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), m, m.exports);
const { noticeLines } = m.exports, AT = '2026-12-29T13:00:00Z', hour = (iso) => iso.slice(11, 16);
const ch = (channel, o = {}) => ({ channel, fila: 0, enviado: 0, confirmado: 0, falha: 0, sem_retorno: 0, desligado: 0, next_at: null, ...o });
const lines = (channels, o = {}) => noticeLines({ as_of: AT, items: [{ id: '1', release_at: null, app: 0, channels, ...o }] }, hour), of = (l, k) => l.find((x) => x.key === k);

test('E3 PP-10 · na fila não vira enviado; enviado não vira entregue; sem retorno não vira falha nem sucesso', () => {
  const l = lines([ch('whatsapp', { fila: 1, next_at: '2026-12-29T14:00:00Z' }), ch('email', { enviado: 2 }), ch('push', { sem_retorno: 1 })]);
  assert.equal(of(l, 'whatsapp').text, '1 na fila de envio, a partir de 14:00.'); assert.equal(of(l, 'whatsapp').tone, 'wait');
  assert.equal(of(l, 'email').text, '2 enviados, sem confirmação de entrega.'); assert.equal(of(l, 'email').tone, 'wait');
  assert.match(of(l, 'push').text, /^1 sem confirmação do provedor\./); assert.equal(of(l, 'push').tone, 'bad');
  assert.doesNotMatch(JSON.stringify(l), /entregue|recebeu|leu|avisado/i);
});
test('E3 PP-10 · confirmado só com recibo; falha e canal desligado orientam conferir o contato', () => {
  const l = lines([ch('whatsapp', { confirmado: 1 }), ch('email', { falha: 1 }), ch('push', { desligado: 1 })]);
  assert.equal(of(l, 'whatsapp').text, '1 com entrega confirmada.'); assert.equal(of(l, 'whatsapp').tone, 'ok');
  assert.match(of(l, 'email').text, /falha.*Confira o e-mail/); assert.match(of(l, 'push').text, /canal desligado.*ativar as notificações/);
});
test('E3 PP-10 · central do aplicativo é separada do provedor e respeita a espera; sem destinatário não promete nada', () => {
  assert.deepEqual(lines([]), []);
  assert.equal(of(lines([], { app: 2 }), 'app').text, 'Registrada no aplicativo do morador.');
  assert.equal(of(lines([], { app: 2, release_at: '2026-12-29T13:40:00Z' }), 'app').text, 'Aparece para o morador a partir de 13:40.');
});
test('E3 · singular e plural', () => {
  const text = (n) => noticeLines({ as_of: AT, items: [{ id: '1', release_at: null, app: 0, channels: [ch('email', { enviado: n, desligado: n })] }] }, hour)[0].text;
  assert.match(text(1), /1 enviado, sem confirmação.*1 não enviado:/); assert.match(text(2), /2 enviados, sem confirmação.*2 não enviados:/);
});
