// Servidor de desenvolvimento para ensaio de tela: não recarrega a página quando um arquivo muda e usa cache próprio por porta.
// Uso: node scripts/dev-stable.mjs 3060
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

// Sem configuração real: endereço fictício, para a página inicial e o login abrirem sem falar com serviço nenhum.
process.env.VITE_SUPABASE_URL ??= 'https://e2e-teste.supabase.co';
process.env.VITE_SUPABASE_ANON_KEY ??= 'anon-e2e';
const port = Number(process.argv[2] || 3060);
const server = await createServer({ cacheDir: join(tmpdir(), `pp-vite-${port}`), clearScreen: false, server: { host: '127.0.0.1', port, strictPort: true, watch: null, hmr: false } });
await server.listen();
server.printUrls();
