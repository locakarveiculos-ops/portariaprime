// M02 · consulta que se recupera sozinha: relógio, sorteio, aba e rede simulados. Sem navegador e sem rede.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLive } from '../../src/lib/live-query.ts';

/** Relógio que só anda quando o ensaio manda; `go` resolve promessas entre um evento e outro. */
function world() {
  let t = 0, id = 0, hidden = false; const timers = new Map(), signals = new Set(), flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const env = { now: () => t, random: () => 0.5, later: (f, ms) => { timers.set(++id, { at: t + ms, f }); return id; }, cancel: (h) => timers.delete(h), hidden: () => hidden, listen: (f) => { signals.add(f); return () => signals.delete(f); } };
  const go = async (ms) => { const end = t + ms; await flush(); for (;;) { const n = [...timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!n) break; timers.delete(n[0]); t = n[1].at; n[1].f(); await flush(); } t = end; await flush(); };
  return { env, go, timers, signal: async () => { for (const f of [...signals]) f(); await flush(); }, hide: async (v) => { hidden = v; for (const f of [...signals]) f(); await flush(); }, signals, wait: (ms) => new Promise((r) => env.later(r, ms)) };
}

test('carrega, acompanha enquanto muda e para quando termina', async () => {
  const w = world(); let n = 0; const q = createLive({ env: w.env, every: 4000, settled: (d) => d === 3, load: async () => ++n }); q.start(); await w.go(0); assert.equal(q.get().data, 1); await w.go(20_000); assert.equal(n, 3, 'parou no resultado final'); assert.equal(q.get().at, 8000); assert.equal(w.timers.size, 0, 'nenhum temporizador esquecido');
});

test('C02 · duas falhas de 600 ms e mais uma no meio: último estado com hora, e volta em menos de dez segundos', async () => {
  const w = world(); let n = 0, bad = new Set([1, 2, 5]); const q = createLive({ env: w.env, every: 4000, settled: (d) => d === 'pronto', load: async () => { const k = ++n; await w.wait(600); if (bad.has(k)) throw new Error('Sem conexão'); return k >= 7 ? 'pronto' : 'lendo'; } });
  q.start(); await w.go(700); assert.deepEqual([q.get().data, q.get().error], [null, 'Sem conexão'], 'falha não é conclusão'); await w.go(4300); assert.equal(q.get().data, 'lendo'); assert.equal(q.get().error, ''); while (n < 5) await w.go(100); await w.go(700); const s = q.get(); assert.deepEqual([s.data, s.error], ['lendo', 'Sem conexão'], 'mantém o que já sabia'); assert.ok(s.at > 0 && s.at < w.env.now()); await w.go(10_000); assert.equal(q.get().data, 'pronto');
});

test('falha prolongada: espera cresce com teto; volta do serviço aparece em até dez segundos', async () => {
  const w = world(); let down = true, n = 0; const q = createLive({ env: w.env, every: 4000, load: async () => { n++; if (down) throw new Error('fora'); return 1; } }); q.start(); await w.go(600_000); assert.ok(n < 100, `${n} consultas em dez minutos fora do ar`); assert.ok(n > 60); down = false; await w.go(10_000); assert.equal(q.get().data, 1); assert.equal(q.get().error, '');
});

test('servidor que não responde: prazo encerra a espera, uma consulta por vez', async () => {
  const w = world(); let active = 0, peak = 0, n = 0; const q = createLive({ env: w.env, every: 4000, timeoutMs: 5000, load: () => new Promise(() => { n++; active++; peak = Math.max(peak, active); }) }); q.start(); void q.refresh(); void q.refresh(); await w.go(4900); assert.equal(n, 1, 'pedidos juntos viram um'); assert.equal(q.get().busy, true); await w.go(200); assert.match(q.get().error, /demorou/); assert.equal(q.get().busy, false);
});

test('aba em segundo plano não consulta; ao voltar, consulta uma vez mesmo com vários sinais', async () => {
  const w = world(); let n = 0; const q = createLive({ env: w.env, every: 4000, load: async () => ++n }); q.start(); await w.go(0); await w.hide(true); await w.go(120_000); assert.equal(n, 1); await w.hide(false); await w.signal(); await w.signal(); await w.go(0); assert.equal(n, 2); await w.go(4100); assert.equal(n, 3);
});

test('rede oscilando: sinal atrás de sinal não vira enxurrada de consultas', async () => {
  const w = world(); let n = 0; const q = createLive({ env: w.env, every: 4000, load: async () => { n++; throw new Error('fora'); } }); q.start(); for (let i = 0; i < 200; i++) { await w.signal(); await w.go(50); } assert.ok(n <= 12, `${n} consultas em dez segundos`);
});

test('resposta atrasada de outro contexto é descartada e os temporizadores são limpos', async () => {
  const w = world(); const q = createLive({ env: w.env, every: 1000, load: async () => { await w.wait(3000); return 'antigo'; } }); q.start(); await w.go(100); q.stop(); await w.go(10_000); assert.equal(q.get().data, null); assert.equal(w.signals.size, 0);
  const r = createLive({ env: w.env, load: async () => { await w.wait(3000); return 'consulta antiga'; } }); r.start(); await w.go(100); r.accept('resposta da gravação'); await w.go(10_000); assert.equal(r.get().data, 'resposta da gravação');
});

test('recusa definitiva não fica tentando sozinha; a pessoa ainda pode pedir', async () => {
  const w = world(); let n = 0, ok = false; const q = createLive({ env: w.env, every: 1000, load: async () => { n++; if (!ok) throw new Error('Lote não encontrado.'); return 1; } }); q.start(); await w.go(60_000); assert.equal(n, 1); assert.equal(q.get().fatal, true); await w.signal(); await w.go(5000); assert.equal(n, 1); ok = true; void q.refresh(); await w.go(0); assert.deepEqual([q.get().data, q.get().fatal], [1, false]);
});
