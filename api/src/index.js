/* =============================================================================
   NewsRheum — servizio account (Cloudflare Worker + D1)

   Che cosa fa
   - Account con email e password: chi accede ritrova salvati, autori seguiti,
     fonti scelte, filtro del feed e articoli già letti su ogni telefono e computer.
   - Tiene traccia dell'attività degli account (app aperta, sezioni, articoli aperti,
     salvati, ricerche, autori seguiti…) per il pannello sviluppatore (admin.html).
   - Fonti aggiunte dagli utenti: legge per l'app i feed RSS di siti e podcast (GET /api/feed),
     che il browser da solo non può leggere. Non salva niente.
   - Pannello sviluppatore: solo per gli account amministratori, con un accesso suo
     (POST /api/admin/login) che dura 8 ore; la sessione dell'app non apre il pannello.
     Nessun account diventa amministratore da solo: il primo si nomina a mano (vedi README).
   - Password dimenticata: chi la chiede dall'app riceve per email un link (valido 2 ore)
     che apre l'app e fa scegliere una password nuova. Finché le email non sono attive
     (vedi mandaEmail), la richiesta compare nel pannello, dove il link si crea a mano (72 ore).
   - Limiti: tentativi di accesso per rete ed email, scritture al giorno per account e in tutto
     (il piano gratuito di D1 ne consente 100.000 righe al giorno), letture dei feed per rete.

   Che cosa NON sa
   - La password: il dispositivo manda solo una «chiave di accesso» ricavata dalla
     password (PBKDF2, 300.000 passaggi); qui se ne conserva l'impronta con un sale.

   - Notifiche (Highlights del lunedì, articoli nuovi degli autori seguiti): vedi notifiche.js.

   Il database si prepara da solo alla prima richiesta (tabelle in SCHEMA).
   ========================================================================== */

import { SCHEMA_NOTIFICHE, notifiche, cronNotifiche, puliziaNotifiche } from './notifiche.js';

const GIORNO = 864e5;
const SESSIONE = 365 * GIORNO;               // sul telefono si resta dentro un anno (si rinnova usando l'app)
const SESSIONE_ADMIN = 8 * 3600e3;           // pannello sviluppatore: dopo 8 ore si rientra con la password
const RESET = 72 * 3600e3;                   // link per la password creato a mano dal pannello (lo mandi tu)
const RESET_EMAIL = 2 * 3600e3;              // link mandato da solo per email
const MAX_CORPO = 2.5e6;                     // una richiesta
const MAX_ITEM = 24000;                      // un articolo salvato
const MAX_PREFS = 64000;                     // preferenze
const MAX_OPS = 400, MAX_EVENTI = 400;       // per richiesta
const MAX_LETTI = 5000;                      // articoli letti tenuti per account (e al massimo in una richiesta)
const MAX_SALVATI = 3000;                    // articoli salvati per account
const GIORNI_EVENTI = 730;                   // l'attività si tiene due anni
// Scritture della sincronizzazione al giorno, in «righe»: un evento ne vale 5 (la riga e i suoi 4 indici),
// un articolo letto 2, un salvato 2 più una ogni 2.000 caratteri, le preferenze 1. Il tetto per tutti lascia
// metà delle 100.000 righe gratuite ad accessi, sessioni e notifiche, così restano in piedi anche se qualcuno
// esagera. Si cambiano con le variabili QUOTA_ACCOUNT e QUOTA_TOTALE del Worker.
const QUOTA_ACCOUNT = 10000, QUOTA_TOTALE = 50000;
// Attività che l'app può registrare. Accessi, iscrizioni, uscite e cambi di password li scrive solo il servizio.
const EVENTI_APP = new Set(['app', 'tab', 'open', 'abstract', 'listen', 'save', 'unsave', 'search', 'author_search', 'follow', 'unfollow',
  'filter', 'sources', 'source_add', 'source_remove', 'share_off', 'share_on', 'notify_on', 'notify_off']);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL, kdf INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, last_seen_at INTEGER, admin INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, device TEXT, created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS prefs (user_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS saved (
    user_id TEXT NOT NULL, item_id TEXT NOT NULL, item TEXT NOT NULL, saved_at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id))`,
  `CREATE TABLE IF NOT EXISTS reads (
    user_id TEXT NOT NULL, item_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id))`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, at INTEGER NOT NULL, type TEXT NOT NULL,
    item TEXT, title TEXT, data TEXT, device TEXT, k TEXT)`,
  `CREATE INDEX IF NOT EXISTS events_user_at ON events (user_id, at)`,
  // k: identificativo scelto dal dispositivo, così un evento inviato due volte (pagina chiusa durante l'invio) si registra una volta
  `CREATE UNIQUE INDEX IF NOT EXISTS events_k ON events (user_id, k)`,
  `CREATE INDEX IF NOT EXISTS events_at ON events (at)`,
  `CREATE INDEX IF NOT EXISTS events_type_at ON events (type, at)`,
  `CREATE TABLE IF NOT EXISTS resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
  // accessi al pannello sviluppatore: separati da quelli dell'app e brevi
  `CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
  ...SCHEMA_NOTIFICHE,
];
let pronto = null;
function prepara(env) {
  if (!pronto) pronto = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { pronto = null; throw e; });
  return pronto;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

class Errore extends Error {
  constructor(status, codice, messaggio) { super(messaggio); this.status = status; this.codice = codice; }
}
const json = (dati, status = 200) => new Response(JSON.stringify(dati), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS },
});

/* ---- piccoli strumenti ---- */
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const casuale = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64 = (buf) => { let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
const sha256 = async (testo) => hex(await crypto.subtle.digest('SHA-256', enc.encode(testo)));
function uguali(a, b) { // confronto a tempo costante
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const emailPulita = (e) => String(e || '').trim().toLowerCase();
const emailValida = (e) => e.length <= 254 && /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);
const stringa = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const idValido = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 300;
const ip = (request) => request.headers.get('CF-Connecting-IP') || 'sconosciuto';
function chiave(k) { // la «chiave di accesso» che manda il dispositivo: 32 byte in base64
  if (typeof k !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(k)) throw new Errore(400, 'dati', 'Dati di accesso non validi.');
  return k;
}
async function corpoJson(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_CORPO) throw new Errore(413, 'grande', 'Richiesta troppo grande.');
  const testo = await request.text();
  if (testo.length > MAX_CORPO) throw new Errore(413, 'grande', 'Richiesta troppo grande.');
  let d = null;
  try { d = JSON.parse(testo); } catch { d = null; }
  if (!d || typeof d !== 'object') throw new Errore(400, 'dati', 'Richiesta non valida.');
  return d;
}

/* ---- tentativi: al massimo `max` ogni `minuti` per chiave ---- */
async function frena(env, k, max, minuti) {
  const ora = Date.now();
  const r = await env.DB.prepare('SELECT n, reset_at FROM attempts WHERE k = ?').bind(k).first();
  if (r && r.reset_at > ora && r.n >= max) {
    throw new Errore(429, 'troppi', 'Troppi tentativi: riprova tra ' + Math.max(1, Math.ceil((r.reset_at - ora) / 60000)) + ' minuti.');
  }
  if (!r || r.reset_at <= ora) await env.DB.prepare('INSERT OR REPLACE INTO attempts (k, n, reset_at) VALUES (?, 1, ?)').bind(k, ora + minuti * 60000).run();
  else await env.DB.prepare('UPDATE attempts SET n = n + 1 WHERE k = ?').bind(k).run();
}
const sblocca = (env, k) => env.DB.prepare('DELETE FROM attempts WHERE k = ?').bind(k).run();
// tentativi di accesso: per rete ed email (chi sbaglia blocca solo sé stesso) e per email in tutto
// (tante reti insieme); dopo l'accesso riuscito si azzera solo il conto della propria rete
async function frenaAccesso(env, request, email) {
  await frena(env, 'ip|' + ip(request), 40, 15);
  await frena(env, 'em|' + email + '|' + ip(request), 10, 15);
  await frena(env, 'em|' + email, 50, 15);
}
const sbloccaAccesso = (env, request, email) => sblocca(env, 'em|' + email + '|' + ip(request));

/* ---- scritture al giorno (vedi QUOTA_ACCOUNT): si controllano insieme e poi si contano ---- */
async function quota(env, userId, righe) {
  if (righe <= 0) return;
  const ora = Date.now(), giorno = ora + GIORNO;
  const maxA = Number(env.QUOTA_ACCOUNT) || QUOTA_ACCOUNT, maxT = Number(env.QUOTA_TOTALE) || QUOTA_TOTALE;
  const kA = 'qa|' + userId, kT = 'qt';
  const [a, t] = await env.DB.batch([kA, kT].map((k) => env.DB.prepare('SELECT n, reset_at FROM attempts WHERE k = ?').bind(k)));
  const usate = (r) => (r.results[0] && r.results[0].reset_at > ora ? r.results[0].n : null);
  const ua = usate(a), ut = usate(t);
  if ((ut ?? 0) + righe > maxT) {
    console.warn('Quota del giorno raggiunta per tutti', ut, righe);
    throw new Errore(429, 'quota', 'Il servizio ha raggiunto il limite di oggi: le modifiche restano sul dispositivo e partono più tardi, da sole.');
  }
  if ((ua ?? 0) + righe > maxA) throw new Errore(429, 'quota', 'Oggi hai fatto moltissime modifiche: le altre restano sul dispositivo e partono più tardi, da sole.');
  const conta = (k, usato) => (usato == null
    ? env.DB.prepare('INSERT OR REPLACE INTO attempts (k, n, reset_at) VALUES (?, ?, ?)').bind(k, righe, giorno)
    : env.DB.prepare('UPDATE attempts SET n = n + ? WHERE k = ?').bind(righe, k));
  await env.DB.batch([conta(kA, ua), conta(kT, ut)]);
}

/* ---- sessioni ---- */
async function nuovaSessione(env, userId, device) {
  const token = hex(casuale(32)), ora = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, device, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, stringa(device, 60) || 'Dispositivo', ora, ora, ora + SESSIONE).run();
  return token;
}
async function chiSei(request, env, ctx) {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!m) throw new Errore(401, 'accesso', 'Accedi al tuo account.');
  const th = await sha256(m[1]);
  const s = await env.DB.prepare(
    'SELECT s.user_id, s.device, s.expires_at, s.last_used_at, u.email, u.admin, u.blocked FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
  ).bind(th).first();
  if (!s || s.expires_at < Date.now()) throw new Errore(401, 'accesso', 'Sessione scaduta: accedi di nuovo.');
  if (s.blocked) throw new Errore(403, 'sospeso', 'Questo account è sospeso.');
  const ora = Date.now();
  if (ora - s.last_used_at > 120e3) { // ultimo accesso (al massimo una scrittura ogni 2 minuti)
    const agg = env.DB.batch([
      env.DB.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE token_hash = ?').bind(ora, ora + SESSIONE, th),
      env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(ora, s.user_id),
    ]);
    if (ctx?.waitUntil) ctx.waitUntil(agg.catch(() => {})); else await agg;
  }
  return { id: s.user_id, email: s.email, admin: !!s.admin, device: s.device, tokenHash: th };
}
const pubblico = (u) => ({ email: u.email, admin: !!u.admin });

/* attività registrata dal servizio (accesso, iscrizione, password…) */
const evento = (env, userId, type, device, title = null) =>
  env.DB.prepare('INSERT INTO events (user_id, at, type, title, device) VALUES (?, ?, ?, ?, ?)').bind(userId, Date.now(), type, title, device || null);

/* ---- email (Resend) ----
   Si attivano da sole quando su Cloudflare, nelle impostazioni del Worker, ci sono:
   RESEND_API_KEY (segreto) e MAIL_FROM, per esempio «NewsRheum <noreply@tuodominio.it>».
   MAIL_REPLY_TO (facoltativo): dove arrivano le risposte. Senza, non parte nessuna email. */
const emailAttive = (env) => !!(env.RESEND_API_KEY && env.MAIL_FROM);
async function mandaEmail(env, { to, subject, text, html }) {
  if (!emailAttive(env)) return false;
  try {
    const r = await fetch(env.RESEND_URL || 'https://api.resend.com/emails', { // RESEND_URL: solo per le prove
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text, html, ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}) }),
    });
    if (!r.ok) { console.error('Email non partita', r.status, (await r.text()).slice(0, 300)); return false; }
    return true;
  } catch (e) { console.error('Email non partita', e?.message); return false; }
}
const sito = (env) => env.SITE || 'https://marcovz00.github.io/reuma-feed/';
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// email semplice nello stile dell'app: testo, un pulsante, una riga in fondo
function emailHtml(titolo, paragrafi, bottone, link, piede) {
  return `<!DOCTYPE html><html lang="it"><body style="margin:0;padding:24px 12px;background:#f3f5f9;font-family:Helvetica,Arial,sans-serif;color:#1e2a4a">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;padding:28px 26px">
<div style="font:600 22px Georgia,serif;margin-bottom:18px"><span style="display:inline-block;width:4px;height:20px;background:#d7312a;border-radius:2px;vertical-align:-3px;margin-right:10px"></span>NewsRheum</div>
<h1 style="font:500 24px/1.25 Georgia,serif;margin:0 0 14px">${escHtml(titolo)}</h1>
${paragrafi.map((p) => `<p style="font-size:16px;line-height:1.55;margin:0 0 14px;color:#38415a">${p}</p>`).join('')}
${bottone ? `<p style="margin:22px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#1e2a4a;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:24px">${escHtml(bottone)}</a></p>` : ''}
<p style="font-size:13px;line-height:1.5;color:#5e6573;margin:20px 0 0">${piede}</p>
</div></body></html>`;
}
async function emailReset(env, email, token, scade) {
  const link = sito(env) + '#reset=' + token;
  const quando = new Date(scade).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return mandaEmail(env, {
    to: email, subject: 'NewsRheum: scegli una password nuova',
    text: `Ciao,

hai chiesto di scegliere una password nuova per NewsRheum. Apri questo link (vale fino al ${quando} e si usa una volta sola):

${link}

Se non l'hai chiesto tu, ignora questa email: la password resta quella di prima.
`,
    html: emailHtml('Scegli una password nuova', ['Hai chiesto di scegliere una password nuova per il tuo account NewsRheum.', `Il link vale fino al ${escHtml(quando)} e si usa una volta sola.`],
      'Scegli la password', link, 'Se non l\'hai chiesto tu, ignora questa email: la password resta quella di prima.'),
  });
}
async function emailBenvenuto(env, email) {
  const link = sito(env);
  return mandaEmail(env, {
    to: email, subject: 'Benvenuto in NewsRheum',
    text: `Ciao,

il tuo account NewsRheum è pronto. Da ora salvati, autori seguiti e fonti scelte ti seguono su ogni telefono e computer: basta accedere con questa email.

${link}

Informativa privacy: ${link}privacy.html
`,
    html: emailHtml('Il tuo account è pronto', ['Da ora salvati, autori seguiti e fonti scelte ti seguono su ogni telefono e computer: basta accedere con questa email.', 'Ogni lunedì trovi negli Highlights le notizie più importanti della settimana in reumatologia.'],
      'Apri NewsRheum', link, `Hai ricevuto questa email perché hai creato un account NewsRheum. <a href="${escHtml(link)}privacy.html" style="color:#2d5bd7">Informativa privacy</a>`),
  });
}

/* tutto quello che l'app deve ritrovare dopo l'accesso */
async function datiUtente(env, userId) {
  const [s, p, r] = await env.DB.batch([
    env.DB.prepare('SELECT item FROM saved WHERE user_id = ? ORDER BY saved_at DESC').bind(userId),
    env.DB.prepare('SELECT data, updated_at FROM prefs WHERE user_id = ?').bind(userId),
    env.DB.prepare('SELECT item_id FROM reads WHERE user_id = ? ORDER BY at DESC LIMIT ?').bind(userId, MAX_LETTI),
  ]);
  const saved = [];
  for (const x of s.results) { try { saved.push(JSON.parse(x.item)); } catch {} }
  let prefs = null;
  try { prefs = p.results[0] ? JSON.parse(p.results[0].data) : null; } catch {}
  return { saved, prefs, read: r.results.map((x) => x.item_id), at: Date.now() };
}

/* =============================== account =============================== */

async function registra(request, env, ctx) {
  const d = await corpoJson(request);
  const email = emailPulita(d.email);
  if (!emailValida(email)) throw new Errore(400, 'email', 'Scrivi un indirizzo email valido.');
  const k = chiave(d.authKey);
  await frena(env, 'reg|' + ip(request), 10, 60);
  if (await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) {
    throw new Errore(409, 'esiste', 'Esiste già un account con questa email: accedi.');
  }
  // nessuno diventa amministratore da solo: con un database nuovo chiunque potrebbe iscriversi per primo
  // (anche con la tua email, che il servizio non verifica). Il primo amministratore si nomina a mano (README).
  const id = hex(casuale(12)), ora = Date.now(), sale = b64(casuale(16));
  try {
    await env.DB.prepare('INSERT INTO users (id, email, salt, hash, kdf, created_at, last_seen_at, admin) VALUES (?, ?, ?, ?, 1, ?, ?, 0)')
      .bind(id, email, sale, await sha256(sale + k), ora, ora).run();
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) throw new Errore(409, 'esiste', 'Esiste già un account con questa email: accedi.');
    throw e;
  }
  const device = stringa(d.device, 60);
  const token = await nuovaSessione(env, id, device);
  await evento(env, id, 'register', device).run();
  if (emailAttive(env)) ctx?.waitUntil?.(emailBenvenuto(env, email));
  return json({ token, user: { email, admin: false }, data: await datiUtente(env, id) }, 201);
}

// email e password giuste (con i limiti ai tentativi): restituisce l'account
async function controllaCredenziali(request, env, d) {
  const email = emailPulita(d.email);
  if (!emailValida(email)) throw new Errore(400, 'email', 'Scrivi un indirizzo email valido.');
  const k = chiave(d.authKey);
  await frenaAccesso(env, request, email);
  const u = await env.DB.prepare('SELECT id, email, salt, hash, admin, blocked FROM users WHERE email = ?').bind(email).first();
  if (!u || !uguali(await sha256(u.salt + k), u.hash)) throw new Errore(401, 'credenziali', 'Email o password non corrette.');
  if (u.blocked) throw new Errore(403, 'sospeso', 'Questo account è sospeso.');
  await sbloccaAccesso(env, request, email);
  return u;
}

async function accedi(request, env) {
  const d = await corpoJson(request);
  const u = await controllaCredenziali(request, env, d);
  const device = stringa(d.device, 60);
  const token = await nuovaSessione(env, u.id, device);
  await env.DB.batch([evento(env, u.id, 'login', device), env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(Date.now(), u.id)]);
  return json({ token, user: pubblico(u), data: await datiUtente(env, u.id) });
}

async function esci(request, env) {
  const io = await chiSei(request, env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(io.tokenHash),
    evento(env, io.id, 'logout', io.device),
  ]);
  return json({ ok: true });
}

async function verificaPassword(env, userId, k) {
  const u = await env.DB.prepare('SELECT salt, hash FROM users WHERE id = ?').bind(userId).first();
  if (!u || !uguali(await sha256(u.salt + k), u.hash)) throw new Errore(401, 'credenziali', 'La password attuale non è corretta.');
}

async function cambiaPassword(request, env) {
  const io = await chiSei(request, env);
  const d = await corpoJson(request);
  const vecchia = chiave(d.authKey), nuova = chiave(d.newAuthKey);
  await frena(env, 'pw|' + io.id, 10, 15);
  await verificaPassword(env, io.id, vecchia);
  const sale = b64(casuale(16));
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?').bind(sale, await sha256(sale + nuova), io.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(io.id, io.tokenHash), // esce dagli altri dispositivi
    env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ?').bind(io.id), // e dal pannello
    evento(env, io.id, 'password', io.device),
  ]);
  await sblocca(env, 'pw|' + io.id);
  return json({ ok: true });
}

async function cancellaTutto(env, userId) {
  await env.DB.batch(['sessions', 'admin_sessions', 'prefs', 'saved', 'reads', 'events', 'resets'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
    .concat(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId)));
}
async function eliminaAccount(request, env) {
  const io = await chiSei(request, env);
  const d = await corpoJson(request);
  await frena(env, 'pw|' + io.id, 10, 15);
  await verificaPassword(env, io.id, chiave(d.authKey));
  if (io.admin) {
    const altri = await env.DB.prepare('SELECT COUNT(*) n FROM users WHERE admin = 1 AND id <> ?').bind(io.id).first();
    if (!altri.n) throw new Errore(409, 'ultimo', "Sei l'unico amministratore: l'account non si può eliminare.");
  }
  await cancellaTutto(env, io.id);
  return json({ ok: true });
}

/* ---- password nuova con il link creato dal pannello ---- */
async function resetValido(env, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new Errore(400, 'link', 'Link non valido.');
  const r = await env.DB.prepare('SELECT r.user_id, r.expires_at, u.email, u.admin, u.blocked FROM resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?')
    .bind(await sha256(token)).first();
  if (!r || r.expires_at < Date.now()) throw new Errore(410, 'link', 'Il link è scaduto o è già stato usato: chiedine uno nuovo.');
  if (r.blocked) throw new Errore(403, 'sospeso', 'Questo account è sospeso.');
  return r;
}
// «Password dimenticata?»: con le email attive parte da solo il link; altrimenti la richiesta
// compare nel pannello, dove il link si crea a mano. La risposta è sempre la stessa, così non
// si scopre quali email hanno un account.
// durata: 2 ore se il link parte da solo per email, 72 se lo crei a mano dal pannello e lo mandi tu
async function nuovoReset(env, userId, durata = RESET) {
  const token = hex(casuale(32)), ora = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM resets WHERE user_id = ?').bind(userId),
    env.DB.prepare('INSERT INTO resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(token), userId, ora, ora + durata),
  ]);
  return { token, expires: ora + durata };
}
async function resetRichiesta(request, env, ctx) {
  const d = await corpoJson(request);
  const email = emailPulita(d.email);
  if (!emailValida(email)) throw new Errore(400, 'email', 'Scrivi un indirizzo email valido.');
  await frena(env, 'rq|' + ip(request), 5, 60);
  const u = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND blocked = 0').bind(email).first();
  if (u) {
    // al massimo una richiesta ogni 10 minuti e tre al giorno per account
    const r = await env.DB.prepare("SELECT COUNT(*) n, MAX(at) ultima FROM events WHERE user_id = ? AND type = 'reset_request' AND at > ?").bind(u.id, Date.now() - GIORNO).first();
    if (r.n < 3 && (!r.ultima || Date.now() - r.ultima > 10 * 60e3)) {
      const device = stringa(d.device, 60);
      if (emailAttive(env)) {
        const { token, expires } = await nuovoReset(env, u.id, RESET_EMAIL);
        const invio = emailReset(env, email, token, expires).then((ok) => evento(env, u.id, 'reset_request', device, ok ? 'email' : 'email non partita').run());
        ctx?.waitUntil ? ctx.waitUntil(invio) : await invio;
      } else await evento(env, u.id, 'reset_request', device).run();
    }
  }
  return json({ ok: true, email: emailAttive(env) });
}
async function resetControlla(request, env) {
  const d = await corpoJson(request);
  await frena(env, 'rs|' + ip(request), 30, 15);
  const r = await resetValido(env, d.token);
  return json({ email: r.email });
}
async function resetUsa(request, env) {
  const d = await corpoJson(request);
  await frena(env, 'rs|' + ip(request), 30, 15);
  const r = await resetValido(env, d.token);
  const sale = b64(casuale(16)), device = stringa(d.device, 60);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET salt = ?, hash = ?, last_seen_at = ? WHERE id = ?').bind(sale, await sha256(sale + chiave(d.authKey)), Date.now(), r.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(r.user_id),
    env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ?').bind(r.user_id),
    env.DB.prepare('DELETE FROM resets WHERE user_id = ?').bind(r.user_id),
    evento(env, r.user_id, 'reset', device),
  ]);
  await sblocca(env, 'em|' + r.email);
  await sblocca(env, 'em|' + r.email + '|' + ip(request));
  const token = await nuovaSessione(env, r.user_id, device);
  return json({ token, user: pubblico(r), data: await datiUtente(env, r.user_id) });
}

/* =============================== dati =============================== */

// Solo i campi che servono per mostrare l'articolo
const CAMPI = ['id', 'src', 'kind', 'srcName', 'title', 'authors', 'aff', 'date', 'firstSeen', 'url', 'pubmed', 'summary', 'tags', 'types', 'score', 'highlight', 'audio', 'duration'];
function articolo(it) {
  if (!it || typeof it !== 'object' || !idValido(it.id)) return null;
  const x = {};
  for (const k of CAMPI) if (it[k] != null) x[k] = it[k];
  const s = JSON.stringify(x);
  return s.length <= MAX_ITEM ? s : null;
}
function preferenze(p) {
  if (!p || typeof p !== 'object') return null;
  const x = {};
  if (Array.isArray(p.authors)) x.authors = p.authors.filter((a) => a && typeof a === 'object' && typeof a.term === 'string').slice(0, 300);
  if (Array.isArray(p.srcOff)) x.srcOff = p.srcOff.filter((s) => typeof s === 'string' && s.length <= 80).slice(0, 300);
  if (typeof p.kind === 'string' && p.kind.length <= 30) x.kind = p.kind;
  if (typeof p.share === 'boolean') x.share = p.share; // condivide l'attività (falso: l'app non la manda)
  if (Array.isArray(p.mySrc)) x.mySrc = p.mySrc.filter(fonteValida).slice(0, 60).map((f) => ({
    id: f.id, type: f.type, name: f.name, short: typeof f.short === 'string' ? f.short.slice(0, 80) : f.name.slice(0, 80),
    kind: ['rivista', 'notizia', 'podcast'].includes(f.kind) ? f.kind : f.type === 'pubmed' ? 'rivista' : 'notizia',
    ...(f.type === 'pubmed' ? { query: f.query } : { url: f.url }),
  }));
  const s = JSON.stringify(x);
  return s.length <= MAX_PREFS ? s : null;
}
// fonte aggiunta dall'utente: una rivista (ricerca PubMed) oppure un sito o un podcast (indirizzo del feed)
const fonteValida = (f) => !!f && typeof f === 'object' && typeof f.id === 'string' && f.id.length <= 40
  && typeof f.name === 'string' && f.name.length > 0 && f.name.length <= 200
  && (f.type === 'pubmed' ? typeof f.query === 'string' && f.query.length <= 300
    : f.type === 'rss' && typeof f.url === 'string' && f.url.length <= 1000 && /^https?:\/\//i.test(f.url));
const quando = (v, ora) => { const t = Date.parse(v); return Number.isFinite(t) ? Math.min(ora, Math.max(ora - 30 * GIORNO, t)) : ora; };

// L'app manda le modifiche (ops) e l'attività (events) in coda, anche dopo un periodo offline.
async function sincronizza(request, env, ctx) {
  const io = await chiSei(request, env, ctx);
  const d = await corpoJson(request);
  const ora = Date.now();
  const ops = Array.isArray(d.ops) ? d.ops.slice(0, MAX_OPS) : [];
  const evs = Array.isArray(d.events) ? d.events.slice(0, MAX_EVENTI) : [];

  // per ogni articolo conta solo l'ultima operazione (salva o togli), nell'ordine in cui sono avvenute
  const ultimo = new Map(), letti = new Set();
  let prefs = null;
  for (const o of ops) {
    if (!o || typeof o !== 'object') continue;
    if (o.op === 'save') { const s = articolo(o.item); if (s) ultimo.set(o.item.id, { s, at: quando(o.at, ora) }); }
    else if (o.op === 'unsave' && idValido(o.id)) ultimo.set(o.id, null);
    else if (o.op === 'read' && Array.isArray(o.ids)) for (const id of o.ids.slice(0, MAX_LETTI)) { if (letti.size < MAX_LETTI && idValido(id)) letti.add(id); }
    else if (o.op === 'prefs') { const s = preferenze(o.prefs); if (s) prefs = s; }
  }
  let salva = [];
  const togli = [];
  for (const [id, v] of ultimo) v ? salva.push({ id, item: v.s, at: v.at }) : togli.push(id);
  if (salva.length) { // al massimo MAX_SALVATI per account: oltre, gli articoli nuovi restano solo sul dispositivo
    const c = await env.DB.prepare('SELECT COUNT(*) n FROM saved WHERE user_id = ?').bind(io.id).first();
    const posto = Math.max(0, (Number(env.MAX_SALVATI) || MAX_SALVATI) - (c?.n || 0) + togli.length);
    if (salva.length > posto) {
      const gia = new Set((await env.DB.prepare('SELECT item_id FROM saved WHERE user_id = ?1 AND item_id IN (SELECT value FROM json_each(?2))')
        .bind(io.id, JSON.stringify(salva.map((x) => x.id))).all()).results.map((x) => x.item_id));
      let nuovi = 0;
      salva = salva.filter((x) => gia.has(x.id) || ++nuovi <= posto);
    }
  }

  const eventi = [];
  for (const e of evs) {
    // solo l'attività dell'app: accessi, iscrizioni e password li registra il servizio, non si possono inventare
    if (!e || typeof e !== 'object' || typeof e.type !== 'string' || !EVENTI_APP.has(e.type)) continue;
    eventi.push({
      at: quando(e.at, ora), type: e.type,
      item: stringa(e.item, 300), title: stringa(e.title, 300), k: stringa(e.k, 40),
      data: e.data && typeof e.data === 'object' ? JSON.stringify(e.data).slice(0, 1000) : null,
    });
  }

  // righe che si scriveranno (vedi QUOTA_ACCOUNT); i togli non contano: liberano spazio
  await quota(env, io.id, eventi.length * 5 + letti.size * 2 + (prefs ? 1 : 0)
    + salva.reduce((n, x) => n + 2 + Math.floor(x.item.length / 2000), 0));

  const st = [];
  if (salva.length) st.push(env.DB.prepare(
    `INSERT INTO saved (user_id, item_id, item, saved_at)
     SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.item'), json_extract(value, '$.at') FROM json_each(?2) WHERE true
     ON CONFLICT (user_id, item_id) DO UPDATE SET item = excluded.item`).bind(io.id, JSON.stringify(salva)));
  if (togli.length) st.push(env.DB.prepare('DELETE FROM saved WHERE user_id = ?1 AND item_id IN (SELECT value FROM json_each(?2))').bind(io.id, JSON.stringify(togli)));
  if (letti.size) {
    st.push(env.DB.prepare('INSERT OR IGNORE INTO reads (user_id, item_id, at) SELECT ?1, value, ?2 FROM json_each(?3)').bind(io.id, ora, JSON.stringify([...letti])));
    if (letti.size > 50 || Math.random() < 0.05) st.push(env.DB.prepare( // tiene solo gli ultimi MAX_LETTI
      'DELETE FROM reads WHERE user_id = ?1 AND item_id NOT IN (SELECT item_id FROM reads WHERE user_id = ?1 ORDER BY at DESC LIMIT ?2)').bind(io.id, MAX_LETTI));
  }
  if (prefs) st.push(env.DB.prepare(
    'INSERT INTO prefs (user_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').bind(io.id, prefs, ora));
  if (eventi.length) st.push(env.DB.prepare(
    `INSERT OR IGNORE INTO events (user_id, at, type, item, title, data, device, k)
     SELECT ?1, json_extract(value, '$.at'), json_extract(value, '$.type'), json_extract(value, '$.item'), json_extract(value, '$.title'), json_extract(value, '$.data'), ?2, json_extract(value, '$.k')
     FROM json_each(?3)`).bind(io.id, io.device, JSON.stringify(eventi)));
  if (st.length) await env.DB.batch(st);
  return json({ ok: true, ops: ops.length, events: eventi.length, at: ora });
}

/* =============================== pannello sviluppatore =============================== */

// Il pannello ha un accesso suo, che dura SESSIONE_ADMIN: la sessione lunga dell'app non basta,
// così un codice d'accesso rubato dall'app non apre i dati di tutti.
async function accediAdmin(request, env) {
  const d = await corpoJson(request);
  const u = await controllaCredenziali(request, env, d);
  if (!u.admin) throw new Errore(403, 'permesso', 'Questo account non è amministratore.');
  const token = hex(casuale(32)), ora = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO admin_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(token), u.id, ora, ora + SESSIONE_ADMIN),
    evento(env, u.id, 'admin_login', 'Pannello sviluppatore'),
  ]);
  return json({ token, user: pubblico(u), expires: ora + SESSIONE_ADMIN });
}
async function admin(request, env) {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!m) throw new Errore(401, 'accesso', 'Accedi al pannello.');
  const th = await sha256(m[1]);
  const s = await env.DB.prepare('SELECT a.user_id, a.expires_at, u.email, u.admin, u.blocked FROM admin_sessions a JOIN users u ON u.id = a.user_id WHERE a.token_hash = ?')
    .bind(th).first();
  if (!s || s.expires_at < Date.now()) throw new Errore(401, 'accesso', 'Accesso al pannello scaduto: accedi di nuovo.');
  if (s.blocked) throw new Errore(403, 'sospeso', 'Questo account è sospeso.');
  if (!s.admin) throw new Errore(403, 'permesso', 'Solo gli amministratori possono aprire il pannello.');
  return { id: s.user_id, email: s.email, admin: true, tokenHash: th };
}
async function esciAdmin(request, env) {
  const io = await admin(request, env);
  await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(io.tokenHash).run();
  return json({ ok: true });
}
// per le azioni che non si possono annullare (eliminare un account, dare o togliere i permessi) si riscrive la password
async function confermaPassword(env, io, d) {
  await frena(env, 'pw|' + io.id, 10, 15);
  await verificaPassword(env, io.id, chiave(d.authKey));
}
const numero = (v, min, max, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

async function panoramica(request, env, url) {
  await admin(request, env);
  const giorni = numero(url.searchParams.get('days'), 1, 365, 30);
  const tz = numero(url.searchParams.get('tz'), -840, 840, 0) * 60e3; // differenza dal tempo universale, in millisecondi
  const tutti = url.searchParams.get('admins') === '1';
  const ora = Date.now(), da = ora - giorni * GIORNO;
  const oggi = Math.floor((ora + tz) / GIORNO) * GIORNO - tz;
  const fuori = (col) => (tutti ? '' : ` AND ${col} NOT IN (SELECT id FROM users WHERE admin = 1)`);
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b);
  const [tot, attivi, iscritti, tipi, aperti, salvati, ricerche, autori, dispositivi, sezioni, richieste, notif] = await env.DB.batch([
    q(`SELECT COUNT(*) totale, COALESCE(SUM(created_at >= ?1), 0) nuovi, COALESCE(SUM(last_seen_at >= ?2), 0) oggi,
       COALESCE(SUM(last_seen_at >= ?3), 0) settimana, COALESCE(SUM(last_seen_at >= ?4), 0) mese, COALESCE(SUM(blocked), 0) sospesi
       FROM users WHERE 1 ${tutti ? '' : 'AND admin = 0'}`, da, oggi, ora - 7 * GIORNO, ora - 30 * GIORNO),
    q(`SELECT CAST((at + ?1) / 86400000 AS INTEGER) d, COUNT(DISTINCT user_id) u, COUNT(*) n FROM events WHERE at >= ?2 ${fuori('user_id')} GROUP BY d ORDER BY d`, tz, da),
    q(`SELECT CAST((created_at + ?1) / 86400000 AS INTEGER) d, COUNT(*) n FROM users WHERE created_at >= ?2 ${tutti ? '' : 'AND admin = 0'} GROUP BY d ORDER BY d`, tz, da),
    q(`SELECT type, COUNT(*) n, COUNT(DISTINCT user_id) u FROM events WHERE at >= ?1 ${fuori('user_id')} GROUP BY type ORDER BY n DESC`, da),
    q(`SELECT COALESCE(item, title) art, MAX(title) title, MAX(json_extract(data, '$.src')) src, MAX(json_extract(data, '$.url')) url, COUNT(*) n, COUNT(DISTINCT user_id) u
       FROM events WHERE type = 'open' AND at >= ?1 ${fuori('user_id')} GROUP BY art ORDER BY u DESC, n DESC LIMIT 15`, da),
    q(`SELECT item_id, MAX(json_extract(item, '$.title')) title, MAX(json_extract(item, '$.srcName')) src, MAX(COALESCE(json_extract(item, '$.url'), json_extract(item, '$.pubmed'))) url, COUNT(*) n
       FROM saved WHERE 1 ${fuori('user_id')} GROUP BY item_id ORDER BY n DESC, MAX(saved_at) DESC LIMIT 15`),
    q(`SELECT type, lower(trim(title)) q, COUNT(*) n, COUNT(DISTINCT user_id) u FROM events WHERE type IN ('search', 'author_search') AND at >= ?1 AND title IS NOT NULL ${fuori('user_id')}
       GROUP BY q, type ORDER BY u DESC, n DESC LIMIT 15`, da),
    q(`SELECT MAX(json_extract(j.value, '$.label')) label, COUNT(*) n FROM prefs p, json_each(p.data, '$.authors') j
       WHERE 1 ${fuori('p.user_id')} GROUP BY lower(json_extract(j.value, '$.term')) ORDER BY n DESC LIMIT 15`),
    q(`SELECT COALESCE(device, 'Dispositivo') device, COUNT(DISTINCT user_id) u FROM sessions WHERE last_used_at >= ?1 ${fuori('user_id')} GROUP BY device ORDER BY u DESC`, da),
    q(`SELECT title tab, COUNT(*) n, COUNT(DISTINCT user_id) u FROM events WHERE type = 'tab' AND at >= ?1 ${fuori('user_id')} GROUP BY title ORDER BY n DESC`, da),
    // richieste di password nuova degli ultimi 14 giorni, se dopo la persona non è riuscita a entrare
    q(`SELECT e.user_id, u.email, MAX(e.at) at, MAX(e.title) esito FROM events e JOIN users u ON u.id = e.user_id
       WHERE e.type = 'reset_request' AND e.at >= ?1
       AND NOT EXISTS (SELECT 1 FROM events r WHERE r.user_id = e.user_id AND r.type IN ('login', 'reset') AND r.at > e.at)
       GROUP BY e.user_id ORDER BY at DESC`, ora - 14 * GIORNO),
    // dispositivi con le notifiche accese (non legati agli account)
    q(`SELECT kind, COUNT(*) n, COALESCE(SUM(highlights), 0) highlights, COALESCE(SUM(authors), 0) authors FROM notify_subs GROUP BY kind`),
  ]);
  return json({
    days: giorni, from: da, tz: tz / 60e3,
    totals: tot.results[0], active: attivi.results, signups: iscritti.results, types: tipi.results,
    opened: aperti.results, saved: salvati.results, searches: ricerche.results, authors: autori.results,
    devices: dispositivi.results, tabs: sezioni.results, requests: richieste.results, mail: emailAttive(env), notify: notif.results,
  });
}

async function utenti(request, env) {
  await admin(request, env);
  const da = Date.now() - 30 * GIORNO;
  const r = await env.DB.prepare(`SELECT u.id, u.email, u.created_at, u.last_seen_at, u.admin, u.blocked,
      (SELECT COUNT(*) FROM saved s WHERE s.user_id = u.id) salvati,
      (SELECT json_array_length(p.data, '$.authors') FROM prefs p WHERE p.user_id = u.id) autori,
      (SELECT COUNT(*) FROM events e WHERE e.user_id = u.id AND e.at >= ?1) eventi,
      (SELECT COUNT(*) FROM events e WHERE e.user_id = u.id AND e.type = 'open' AND e.at >= ?1) aperti,
      (SELECT x.device FROM sessions x WHERE x.user_id = u.id ORDER BY x.last_used_at DESC LIMIT 1) device
    FROM users u ORDER BY COALESCE(u.last_seen_at, u.created_at) DESC LIMIT 2000`).bind(da).all();
  return json({ users: r.results });
}

async function utente(request, env, url) {
  await admin(request, env);
  const id = url.searchParams.get('id') || '';
  const q = (sql) => env.DB.prepare(sql).bind(id);
  const [u, sess, sal, pref, letti, tipi] = await env.DB.batch([
    q('SELECT id, email, created_at, last_seen_at, admin, blocked FROM users WHERE id = ?'),
    env.DB.prepare('SELECT device, created_at, last_used_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC').bind(id, Date.now()),
    q(`SELECT item_id, json_extract(item, '$.title') title, json_extract(item, '$.srcName') src,
       COALESCE(json_extract(item, '$.url'), json_extract(item, '$.pubmed')) url, saved_at FROM saved WHERE user_id = ? ORDER BY saved_at DESC LIMIT 300`),
    q('SELECT data, updated_at FROM prefs WHERE user_id = ?'),
    q('SELECT COUNT(*) n FROM reads WHERE user_id = ?'),
    q('SELECT type, COUNT(*) n, MAX(at) last FROM events WHERE user_id = ? GROUP BY type ORDER BY n DESC'),
  ]);
  if (!u.results[0]) throw new Errore(404, 'assente', 'Account non trovato.');
  let prefs = null;
  try { prefs = pref.results[0] ? JSON.parse(pref.results[0].data) : null; } catch {}
  return json({ user: u.results[0], sessions: sess.results, saved: sal.results, prefs, reads: letti.results[0].n, types: tipi.results });
}

async function attivita(request, env, url) {
  await admin(request, env);
  const p = url.searchParams;
  const limit = numero(p.get('limit'), 1, 500, 150);
  const prima = numero(p.get('before'), 0, 9e15, Date.now() + 1);
  const user = p.get('user') || null, type = p.get('type') || null;
  const tutti = p.get('admins') === '1' || !!user;
  const r = await env.DB.prepare(`SELECT e.id, e.user_id, e.at, e.type, e.item, e.title, e.data, e.device, u.email
    FROM events e LEFT JOIN users u ON u.id = e.user_id
    WHERE e.at < ?1 AND (?2 IS NULL OR e.user_id = ?2) AND (?3 IS NULL OR e.type = ?3) ${tutti ? '' : 'AND COALESCE(u.admin, 0) = 0'}
    ORDER BY e.at DESC, e.id DESC LIMIT ?4`).bind(prima, user, type, limit).all();
  return json({ events: r.results, more: r.results.length === limit });
}

async function adminReset(request, env) {
  await admin(request, env);
  const d = await corpoJson(request);
  const u = await env.DB.prepare('SELECT id, email FROM users WHERE id = ?').bind(String(d.id || '')).first();
  if (!u) throw new Errore(404, 'assente', 'Account non trovato.');
  const perEmail = !!d.send && emailAttive(env);
  const { token, expires } = await nuovoReset(env, u.id, perEmail ? RESET_EMAIL : RESET);
  const mandata = perEmail ? await emailReset(env, u.email, token, expires) : false;
  return json({ token, email: u.email, expires, sent: mandata, mail: emailAttive(env) });
}

async function adminSospendi(request, env) {
  const io = await admin(request, env);
  const d = await corpoJson(request);
  const id = String(d.id || '');
  if (id === io.id) throw new Errore(409, 'tu', 'Non puoi sospendere il tuo account.');
  const on = d.on ? 1 : 0;
  const st = [env.DB.prepare('UPDATE users SET blocked = ? WHERE id = ?').bind(on, id)];
  if (on) st.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id), env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ?').bind(id));
  await env.DB.batch(st);
  return json({ ok: true });
}

async function adminAmministratore(request, env) {
  const io = await admin(request, env);
  const d = await corpoJson(request);
  const id = String(d.id || '');
  if (id === io.id) throw new Errore(409, 'tu', 'Non puoi cambiare i tuoi permessi.');
  await confermaPassword(env, io, d);
  const st = [env.DB.prepare('UPDATE users SET admin = ? WHERE id = ?').bind(d.on ? 1 : 0, id)];
  if (!d.on) st.push(env.DB.prepare('DELETE FROM admin_sessions WHERE user_id = ?').bind(id));
  await env.DB.batch(st);
  return json({ ok: true });
}

async function adminElimina(request, env) {
  const io = await admin(request, env);
  const d = await corpoJson(request);
  const id = String(d.id || '');
  if (id === io.id) throw new Errore(409, 'tu', 'Il tuo account si elimina dall\'app.');
  await confermaPassword(env, io, d);
  await cancellaTutto(env, id);
  return json({ ok: true });
}

/* ================= fonti aggiunte dagli utenti: siti e podcast ================= */
// Il browser non può leggere i feed RSS di altri siti (CORS): l'app li legge passando da qui.
// Restituisce solo feed RSS/Atom (non pagine qualsiasi); se riceve la pagina di un sito cerca il feed
// che la pagina indica (<link rel="alternate" type="application/rss+xml">). Nulla viene salvato:
// la risposta resta 30 minuti nella cache di Cloudflare.
// Lo usano solo il sito e l'app: le pagine di altri siti non possono servirsene come proxy (CORS).
// Chi lo chiama da fuori da un browser (curl e simili) resta comunque sotto il limite per rete.
const ORIGINI = ['https://marcovz00.github.io', 'https://localhost', 'capacitor://localhost'];
const MAX_FEED = 5e6;
const LETTURE_ORA = 300;                     // feed scaricati per rete in un'ora (le risposte già in cache non contano)
const eFeed = (t) => /^﻿?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*|<\?[^>]*\?>\s*|<!DOCTYPE[^>]*>\s*)*<(rss|feed|rdf:RDF)[\s>]/i.test(t.slice(0, 20000));
// solo indirizzi web pubblici, con nome (niente indirizzi IP, localhost o porte particolari)
function indirizzoFeed(v, base) {
  let u;
  try { u = new URL(v, base); } catch { throw new Errore(400, 'indirizzo', 'Indirizzo non valido.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port || !/\.[a-z]{2,}$/i.test(u.hostname)) {
    throw new Errore(400, 'indirizzo', 'Indirizzo non valido.');
  }
  return u;
}
async function scaricaFeed(href) {
  let r, url = href;
  for (let salti = 0; ; salti++) { // i rinvii (redirect) si seguono a mano, controllando ogni indirizzo
    try {
      r = await fetch(url, {
        redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsRheum/1.0; +https://marcovz00.github.io/reuma-feed/)', Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5' },
      });
    } catch { throw new Errore(502, 'sito', 'Il sito non risponde: controlla l\'indirizzo o riprova più tardi.'); }
    if (![301, 302, 303, 307, 308].includes(r.status)) break;
    const dove = r.headers.get('Location');
    if (!dove || salti >= 4) throw new Errore(502, 'sito', 'Il sito rimanda troppe volte a un altro indirizzo.');
    url = indirizzoFeed(dove, url).href;
  }
  if (!r.ok) throw new Errore(502, 'sito', `Il sito ha risposto con un errore (${r.status}).`);
  if (+(r.headers.get('content-length') || 0) > MAX_FEED) throw new Errore(413, 'grande', 'Questa pagina è troppo grande.');
  const text = await r.text();
  if (text.length > MAX_FEED) throw new Errore(413, 'grande', 'Questa pagina è troppo grande.');
  return { url, text };
}
function trovaFeed(html, base) {
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']?[^"'>]*alternate/i.test(tag) || !/\btype\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
    const h = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const v = h && (h[1] || h[2] || h[3]).replace(/&amp;/g, '&');
    if (v) { try { return new URL(v, base).href; } catch {} }
  }
  return null;
}
async function leggiFeed(request, env, url, ctx) {
  const origine = request.headers.get('Origin');
  if (origine && !ORIGINI.includes(origine)) throw new Errore(403, 'origine', 'Questo servizio legge i feed solo per NewsRheum.');
  const dest = indirizzoFeed(url.searchParams.get('url') || '');
  // la risposta resta 30 minuti nella cache di Cloudflare, senza intestazioni CORS: si aggiungono a ogni
  // richiesta, perché il sito e l'app hanno origini diverse
  const cors = { 'Access-Control-Allow-Origin': origine || ORIGINI[0], Vary: 'Origin' };
  const conCors = (res) => new Response(res.body, { status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors } });
  const chiave = new Request('https://feed.rheumweek.cache/?u=' + encodeURIComponent(dest.href));
  const cache = caches.default;
  const vecchia = await cache.match(chiave);
  if (vecchia) return conCors(vecchia);
  await prepara(env);
  await frena(env, 'fd|' + ip(request), Number(env.LETTURE_ORA) || LETTURE_ORA, 60);
  let r = await scaricaFeed(dest.href);
  if (!eFeed(r.text)) {
    const altro = trovaFeed(r.text, r.url);
    if (!altro) throw new Errore(422, 'nofeed', 'In questa pagina non trovo un feed RSS. Prova con l\'indirizzo del feed (spesso finisce con /feed o /rss).');
    r = await scaricaFeed(indirizzoFeed(altro).href);
    if (!eFeed(r.text)) throw new Errore(422, 'nofeed', 'L\'indirizzo del feed indicato dal sito non contiene un feed RSS.');
  }
  const risposta = new Response(JSON.stringify({ url: r.url, xml: r.text }), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=1800' },
  });
  ctx.waitUntil(cache.put(chiave, risposta.clone()));
  return conCors(risposta);
}

/* =============================== ingresso =============================== */

const NOTIFICHE = notifiche({ json, Errore, corpoJson, frena, ip });

async function instrada(request, env, ctx) {
  const url = new URL(request.url), p = url.pathname, m = request.method;
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (p === '/' || p === '/api' || p === '/api/') return json({ ok: true, servizio: 'NewsRheum' });
  if (m === 'GET' && p === '/api/feed') return leggiFeed(request, env, url, ctx); // il database solo per il limite, se non è in cache
  await prepara(env);
  if (p.startsWith('/api/notify')) { const r = await NOTIFICHE.instrada(request, env, ctx, url); if (r) return r; }

  if (m === 'GET') {
    if (p === '/api/stato') return json({ ok: true, servizio: 'NewsRheum' });
    if (p === '/api/me') { const io = await chiSei(request, env, ctx); return json({ user: pubblico(io), data: await datiUtente(env, io.id) }); }
    if (p === '/api/admin/overview') return panoramica(request, env, url);
    if (p === '/api/admin/users') return utenti(request, env);
    if (p === '/api/admin/user') return utente(request, env, url);
    if (p === '/api/admin/events') return attivita(request, env, url);
  }
  if (m === 'POST') {
    if (p === '/api/auth/register') return registra(request, env, ctx);
    if (p === '/api/auth/login') return accedi(request, env);
    if (p === '/api/auth/logout') return esci(request, env);
    if (p === '/api/auth/password') return cambiaPassword(request, env);
    if (p === '/api/auth/reset/request') return resetRichiesta(request, env, ctx);
    if (p === '/api/auth/reset/check') return resetControlla(request, env);
    if (p === '/api/auth/reset') return resetUsa(request, env);
    if (p === '/api/account/delete') return eliminaAccount(request, env);
    if (p === '/api/sync') return sincronizza(request, env, ctx);
    if (p === '/api/admin/login') return accediAdmin(request, env);
    if (p === '/api/admin/logout') return esciAdmin(request, env);
    if (p === '/api/admin/reset') return adminReset(request, env);
    if (p === '/api/admin/block') return adminSospendi(request, env);
    if (p === '/api/admin/admin') return adminAmministratore(request, env);
    if (p === '/api/admin/delete') return adminElimina(request, env);
  }
  throw new Errore(404, 'assente', 'Indirizzo non trovato.');
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await instrada(request, env, ctx);
    } catch (e) {
      if (e instanceof Errore) return json({ error: e.message, code: e.codice }, e.status);
      console.error('NewsRheum', e?.stack || e);
      return json({ error: 'Il servizio ha avuto un problema: riprova tra poco.', code: 'interno' }, 500);
    }
  },
  // ogni 15 minuti: notifiche (notifiche.js); alle 3 di notte (ora UTC) anche la pulizia:
  // via sessioni e link scaduti, attività più vecchia di due anni, code e dispositivi spariti
  async scheduled(event, env) {
    await prepara(env);
    const t = new Date(event?.scheduledTime || Date.now());
    // a ogni giro: via i conteggi dei tentativi scaduti, che contengono l'indirizzo IP (così non resta
    // più di un'ora e un quarto)
    await env.DB.prepare('DELETE FROM attempts WHERE reset_at < ?').bind(Date.now()).run().catch((e) => console.warn('Pulizia tentativi', e?.message));
    if (t.getUTCHours() === 3 && t.getUTCMinutes() < 15) {
      const ora = Date.now();
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(ora),
        env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(ora),
        env.DB.prepare('DELETE FROM resets WHERE expires_at < ?').bind(ora),
        env.DB.prepare('DELETE FROM events WHERE at < ?').bind(ora - GIORNI_EVENTI * GIORNO),
      ]);
      await puliziaNotifiche(env).catch((e) => console.warn('Pulizia notifiche', e?.message));
    }
    const esito = await cronNotifiche(env);
    if (esito.highlights || esito.autori || esito.inviate) console.log('Notifiche', JSON.stringify(esito));
  },
};
