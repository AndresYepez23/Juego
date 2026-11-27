// Requires Node.js 22+ and an API token scoped to Workers Scripts Write.
import { readFile } from 'node:fs/promises';

const worker = 'juego-online';
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!/^[a-f0-9]{32}$/.test(account ?? '') || !token) {
  throw new Error('Define CLOUDFLARE_ACCOUNT_ID y CLOUDFLARE_API_TOKEN en tu entorno.');
}

const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts/' + worker;
const headers = { Authorization: 'Bearer ' + token };
const check = await fetch(url, { headers });
const metadata = { main_module: 'worker.mjs', compatibility_date: '2026-11-27' };
if (!check.ok) {
  const error = await check.json();
  if (check.status !== 404 || !error.errors?.some(e => e.code === 10007)) {
    throw new Error('No se pudo consultar el Worker (' + check.status + ').');
  }
  metadata.migrations = { new_tag: 'v1', new_sqlite_classes: ['GameRoom'] };
} else {
  await check.body?.cancel();
}

const body = new FormData();
body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
for (const file of ['worker.mjs', 'combat.mjs', 'route.mjs']) {
  const bytes = await readFile(new URL('../multiplayer/' + file, import.meta.url));
  body.append(file, new Blob([bytes], { type: 'application/javascript+module' }), file);
}
const response = await fetch(url, { method: 'PUT', headers, body });
const result = await response.json();
if (!response.ok || !result.success) {
  throw new Error('Falló el despliegue de ' + worker + ': ' + result.errors?.map(e => e.message).join(', '));
}
console.log('Worker desplegado: ' + worker);
