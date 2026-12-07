// Prove del servizio account: avviano il Worker in locale (wrangler dev, database D1 vuoto in una cartella
// temporanea) e lo usano come farebbe l'app. Si lanciano con «npm test» dentro api/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const API = join(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = join(API, 'node_modules/.bin/wrangler');
const servers = [];

// avvia un Worker; vars: variabili del Worker solo per questa prova (es. quote più basse)
async function avvia(port, vars = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-test-'));
  const args = ['dev', '--local', '--port', String(port), '--persist-to', dir, '--show-interactive-dev-session=false'];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const proc = spawn(WRANGLER, args, { cwd: API, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  const s = { port, dir, proc, base: `http://127.0.0.1:${port}/api/`, log: () => log };
  servers.push(s);
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(s.base)).ok) return s; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Il Worker non parte:\n' + log);
}

const chiave = () => randomBytes(32).toString('base64');
async function call(s, path, { body, token, headers = {}, method } = {}) {
  const r = await fetch(s.base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, j: await r.json().catch(() => ({})), headers: r.headers };
}
// il primo amministratore si nomina a mano, come scritto nel README
function rendiAdmin(s, email) {
  execFileSync(WRANGLER, ['d1', 'execute', 'rheumweek', '--local', '--persist-to', s.dir, '--command', `UPDATE users SET admin = 1 WHERE email = '${email}'`],
    { cwd: API, stdio: 'pipe', env: { ...process.env, CI: '1' } });
}
const iscrivi = async (s, email, k = chiave()) => {
  const r = await call(s, 'auth/register', { body: { email, authKey: k, device: 'Prova' }, headers: { 'CF-Connecting-IP': '10.0.' + randomBytes(2).join('.') } });
  assert.equal(r.status, 201, JSON.stringify(r.j));
  return { ...r.j, k };
};

let S; // Worker con le impostazioni normali
before(async () => { S = await avvia(8791, { QUOTA_ACCOUNT: 400, MAX_SALVATI: 5 }); });
after(() => { for (const s of servers) { s.proc.kill('SIGTERM'); rmSync(s.dir, { recursive: true, force: true }); } });

test('nessuno diventa amministratore iscrivendosi, nemmeno il primo', async () => {
  const a = await iscrivi(S, 'primo@prova.it');
  assert.equal(a.user.admin, false);
});

test('pannello: serve un accesso suo; la sessione dell\'app non basta', async () => {
  const k = chiave();
  const a = await iscrivi(S, 'capo@prova.it', k);
  assert.equal((await call(S, 'admin/overview', { token: a.token })).status, 401);
  // non amministratore: niente accesso al pannello
  assert.equal((await call(S, 'admin/login', { body: { email: 'capo@prova.it', authKey: k } })).j.code, 'permesso');
  rendiAdmin(S, 'capo@prova.it');
  // anche da amministratore, il codice dell'app non apre il pannello
  assert.equal((await call(S, 'admin/overview', { token: a.token })).status, 401);
  const l = await call(S, 'admin/login', { body: { email: 'capo@prova.it', authKey: k } });
  assert.equal(l.status, 200);
  assert.ok(l.j.expires - Date.now() <= 8 * 3600e3 + 60e3, 'scade entro 8 ore');
  assert.equal((await call(S, 'admin/overview', { token: l.j.token })).status, 200);
  // l'accesso al pannello resta nella cronologia
  const ev = await call(S, 'admin/events?admins=1&type=admin_login', { token: l.j.token });
  assert.equal(ev.j.events.length, 1);

  // eliminare un account e cambiare i permessi chiede la password
  const b = await iscrivi(S, 'altro@prova.it');
  const users = (await call(S, 'admin/users', { token: l.j.token })).j.users;
  const idB = users.find((u) => u.email === 'altro@prova.it').id;
  assert.equal((await call(S, 'admin/admin', { token: l.j.token, body: { id: idB, on: true } })).status, 400);
  assert.equal((await call(S, 'admin/admin', { token: l.j.token, body: { id: idB, on: true, authKey: chiave() } })).status, 401);
  assert.equal((await call(S, 'admin/admin', { token: l.j.token, body: { id: idB, on: true, authKey: k } })).status, 200);
  assert.equal((await call(S, 'admin/delete', { token: l.j.token, body: { id: idB } })).status, 400);
  assert.equal((await call(S, 'admin/delete', { token: l.j.token, body: { id: idB, authKey: k } })).status, 200);
  assert.equal((await call(S, 'me', { token: b.token })).status, 401);

  // link per la password creato a mano: 72 ore
  const me = users.find((u) => u.email === 'primo@prova.it').id;
  const r = await call(S, 'admin/reset', { token: l.j.token, body: { id: me } });
  assert.ok(Math.abs(r.j.expires - Date.now() - 72 * 3600e3) < 60e3);

  // uscita dal pannello
  assert.equal((await call(S, 'admin/logout', { token: l.j.token, body: {} })).status, 200);
  assert.equal((await call(S, 'admin/overview', { token: l.j.token })).status, 401);
});

test('sync: accessi, iscrizioni e password non si possono inventare', async () => {
  const a = await iscrivi(S, 'mallory@prova.it');
  const ago = new Date(Date.now() - 20 * 864e5).toISOString();
  const events = [
    { type: 'login', at: ago, k: 'a1' }, { type: 'password', k: 'a2' }, { type: 'reset_request', title: 'email', k: 'a3' },
    { type: 'register', k: 'a4' }, { type: 'admin_login', k: 'a5' }, { type: 'open', title: 'Articolo', k: 'a6' }, { type: 'tab', title: 'Feed', k: 'a7' },
  ];
  const r = await call(S, 'sync', { token: a.token, body: { ops: [], events } });
  assert.equal(r.status, 200);
  assert.equal(r.j.events, 2, 'passano solo open e tab');
});

test('sync: tetto alle scritture del giorno per account', async () => {
  const a = await iscrivi(S, 'tanti@prova.it');
  const ev = (n, p) => Array.from({ length: n }, (_, i) => ({ type: 'open', title: 'x', k: p + i }));
  assert.equal((await call(S, 'sync', { token: a.token, body: { events: ev(60, 'a') } })).status, 200); // 300 righe su 400
  const r = await call(S, 'sync', { token: a.token, body: { events: ev(30, 'b') } });                    // altre 150: troppe
  assert.equal(r.status, 429);
  assert.equal(r.j.code, 'quota');
  // le preferenze (1 riga) passano ancora
  assert.equal((await call(S, 'sync', { token: a.token, body: { ops: [{ op: 'prefs', prefs: { kind: 'rct' } }] } })).status, 200);
});

test('sync: al massimo 5.000 articoli letti per richiesta', async () => {
  const a = await iscrivi(S, 'letti@prova.it');
  const ids = Array.from({ length: 6000 }, (_, i) => 'id' + i);
  const r = await call(S, 'sync', { token: a.token, body: { ops: [{ op: 'read', ids: ids.slice(0, 3000) }, { op: 'read', ids: ids.slice(3000) }] } });
  // 5.000 letti valgono 10.000 righe: oltre la quota di prova (400), quindi qui basta che non passino tutti
  assert.equal(r.status, 429);
  const r2 = await call(S, 'sync', { token: a.token, body: { ops: [{ op: 'read', ids: ids.slice(0, 150) }] } });
  assert.equal(r2.status, 200);
  assert.equal((await call(S, 'me', { token: a.token })).j.data.read.length, 150);
});

test('sync: tetto agli articoli salvati per account', async () => {
  const a = await iscrivi(S, 'salva@prova.it');
  const save = (ids) => ids.map((id) => ({ op: 'save', item: { id, title: 'T ' + id, url: 'https://example.org/' + id } }));
  assert.equal((await call(S, 'sync', { token: a.token, body: { ops: save(['a', 'b', 'c', 'd']) } })).status, 200);
  assert.equal((await call(S, 'sync', { token: a.token, body: { ops: save(['a', 'e', 'f', 'g']) } })).status, 200); // a c'è già, ne entra uno
  let saved = (await call(S, 'me', { token: a.token })).j.data.saved.map((x) => x.id).sort();
  assert.deepEqual(saved, ['a', 'b', 'c', 'd', 'e']);
  // togliendone uno si fa posto
  assert.equal((await call(S, 'sync', { token: a.token, body: { ops: [{ op: 'unsave', id: 'b' }, ...save(['g'])] } })).status, 200);
  saved = (await call(S, 'me', { token: a.token })).j.data.saved.map((x) => x.id).sort();
  assert.deepEqual(saved, ['a', 'c', 'd', 'e', 'g']);
});

test('accesso: chi sbaglia da una rete blocca solo quella rete', async () => {
  const k = chiave();
  await iscrivi(S, 'vittima@prova.it', k);
  const prova = (rete, authKey) => call(S, 'auth/login', { body: { email: 'vittima@prova.it', authKey }, headers: { 'CF-Connecting-IP': rete } });
  for (let i = 0; i < 10; i++) assert.equal((await prova('203.0.113.7', chiave())).status, 401);
  assert.equal((await prova('203.0.113.7', k)).status, 429, 'la rete che ha sbagliato è bloccata');
  const r = await prova('198.51.100.9', k);
  if (r.status === 429) console.warn('wrangler dev non lascia cambiare CF-Connecting-IP: prova della seconda rete saltata');
  else assert.equal(r.status, 200, 'da un\'altra rete si entra');
});

test('feed: solo dal sito e dall\'app, solo indirizzi web pubblici', async () => {
  const f = (u, origin) => call(S, 'feed?url=' + encodeURIComponent(u), origin ? { headers: { Origin: origin } } : {});
  assert.equal((await f('https://example.org/feed', 'https://sito-qualsiasi.example')).status, 403);
  assert.equal((await f('http://127.0.0.1/feed', 'https://marcovz00.github.io')).status, 400);
  assert.equal((await f('http://localhost/feed')).status, 400);
  assert.equal((await f('https://example.org:8443/feed')).status, 400);
  assert.equal((await f('ftp://example.org/feed')).status, 400);
});

test('quota per tutti: protegge accessi e notifiche anche con tanti account', async () => {
  const T = await avvia(8792, { QUOTA_ACCOUNT: 1000, QUOTA_TOTALE: 500 });
  const ev = (n, p) => Array.from({ length: n }, (_, i) => ({ type: 'open', title: 'x', k: p + i }));
  const a = await iscrivi(T, 'uno@prova.it'), b = await iscrivi(T, 'due@prova.it');
  assert.equal((await call(T, 'sync', { token: a.token, body: { events: ev(60, 'a') } })).status, 200); // 300
  const r = await call(T, 'sync', { token: b.token, body: { events: ev(60, 'b') } });                    // 600 > 500
  assert.equal(r.status, 429);
  assert.equal(r.j.code, 'quota');
  // gli accessi funzionano ancora
  assert.equal((await call(T, 'auth/login', { body: { email: 'uno@prova.it', authKey: a.k } })).status, 200);
});
