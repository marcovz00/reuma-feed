/* =============================================================================
   NewsRheum — chi può leggere: inviti, abbonamento su Google Play, dati protetti

   Con l'accesso «chiuso» (è così di base) NewsRheum si legge solo con un account che ha:
   - un invito: link creato dal pannello, vale 3 mesi dal giorno in cui la persona lo usa,
     senza carta di pagamento e senza rinnovo;
   - oppure un abbonamento attivo su Google Play;
   - oppure un periodo regalato dal pannello. Gli amministratori entrano sempre.
   Dal pannello si può riaprire a tutti (settings.closed = 0).

   I dati (feed, Highlights, archivio) non stanno più sul sito: li manda qui GitHub Actions
   (scripts/pubblica-dati.mjs), si tengono in KV e si danno solo a chi ha l'accesso
   (GET /api/data/<file>). GitHub si fa riconoscere con il suo token firmato (OIDC): non c'è
   nessuna password da creare o rinnovare.

   Google Play: l'app manda il codice dell'acquisto (POST /api/play), il servizio chiede a Google
   se l'abbonamento è valido e fino a quando, e lo ricontrolla da solo alle scadenze (cronPlay).
   Serve il segreto PLAY_SERVICE_ACCOUNT (vedi README): senza, gli abbonamenti restano spenti.
   ========================================================================== */

export const SCHEMA_ACCESSO = [
  `CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  // free_*: periodo gratis (invito o regalo); play_*: abbonamento su Google Play
  `CREATE TABLE IF NOT EXISTS access (
    user_id TEXT PRIMARY KEY, free_until INTEGER NOT NULL DEFAULT 0, free_why TEXT,
    play_until INTEGER NOT NULL DEFAULT 0, play_state TEXT, play_renews INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS invites (
    code TEXT PRIMARY KEY, note TEXT, months INTEGER NOT NULL, max_uses INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, expires_at INTEGER, revoked INTEGER NOT NULL DEFAULT 0)`,
  // ogni account usa un link una volta sola; se l'account viene eliminato la riga resta senza nome, così il link non torna libero
  `CREATE TABLE IF NOT EXISTS invite_uses (
    code TEXT NOT NULL, user_id TEXT NOT NULL, at INTEGER NOT NULL, free_until INTEGER NOT NULL, PRIMARY KEY (code, user_id))`,
  `CREATE INDEX IF NOT EXISTS invite_uses_user ON invite_uses (user_id)`,
  `CREATE TABLE IF NOT EXISTS play_subs (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL, state TEXT, until INTEGER NOT NULL DEFAULT 0, renews INTEGER NOT NULL DEFAULT 0,
    test INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, next_check INTEGER)`,
  `CREATE INDEX IF NOT EXISTS play_subs_user ON play_subs (user_id)`,
  `CREATE INDEX IF NOT EXISTS play_subs_next ON play_subs (next_check)`,
];

const GIORNO = 864e5, ORA = 36e5;
export const MESI_INVITO = 3;                       // accesso gratis di chi usa un invito
const SEMPRE = Date.UTC(2100, 0, 1);                // regalo «senza scadenza»
const FILE = /^(feed|digest|archive|feed-\d{4}-\d{2}|archive-\d{4})\.json$/;
const MAX_FILE = 8e6;
const enc = new TextEncoder(), dec = new TextDecoder();
const da64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* ---- impostazioni: accesso chiuso o aperto, app già su Google Play ---- */
let imp = null, impAt = 0;
export async function impostazioni(env) {
  if (imp && Date.now() - impAt < 20e3) return imp;
  const r = await env.DB.prepare('SELECT k, v FROM settings').all();
  const m = Object.fromEntries(r.results.map((x) => [x.k, x.v]));
  imp = { chiuso: m.closed !== '0', play: m.play === '1' };
  impAt = Date.now();
  return imp;
}
const imposta = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').bind(k, v);

/* ---- l'accesso di un account: può leggere? perché, e fino a quando? ----
   a: riga di «access» unita a users.admin (campi che possono mancare). */
export function valuta(i, a, ora = Date.now()) {
  const libero = a?.free_until || 0, play = a?.play_until || 0, st = a?.play_state || '';
  // chi si rinnova ha un giorno in più: il tempo di sapere da Google che il pagamento è andato bene
  const pagato = (st === 'attivo' || st === 'tolleranza') ? play + GIORNO > ora : st === 'disdetto' && play > ora;
  let why = '', until = null;
  if (a?.admin) why = 'admin';
  else if (pagato && (st !== 'disdetto' || play >= libero)) { why = 'play'; until = play; }
  else if (libero > ora) { why = a.free_why || 'invite'; until = libero >= SEMPRE ? null : libero; }
  else if (pagato) { why = 'play'; until = play; }
  else if (!i.chiuso) why = 'open';
  return {
    closed: i.chiuso, store: i.play, ok: !!why, why, until,
    // com'era finito, per dirlo nella schermata di accesso
    ended: why ? null : Math.max(libero >= SEMPRE ? 0 : libero, play) || null,
    play: st ? { state: st, until: play, renews: !!a.play_renews } : null,
  };
}
export const CAMPI_ACCESSO = 'a.free_until, a.free_why, a.play_until, a.play_state, a.play_renews';
export async function accessoDi(env, userId) {
  const r = await env.DB.prepare(`SELECT u.admin, ${CAMPI_ACCESSO} FROM users u LEFT JOIN access a ON a.user_id = u.id WHERE u.id = ?`).bind(userId).first();
  return valuta(await impostazioni(env), r);
}

/* ---- inviti ---- */
// stesso giorno del mese, tre mesi dopo (dal 30 novembre al 28 febbraio), fino alla sera
export function piuMesi(t, n) {
  const d = new Date(t), g = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(Math.min(g, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  d.setUTCHours(21, 59, 59, 0);
  return d.getTime();
}
const ALFABETO = '23456789ABCDEFGHJKMNPQRSTVWXYZ'; // senza 0/O, 1/I/L, U: si legge anche al telefono
function codiceNuovo() {
  let s = '';
  while (s.length < 10) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 240 && s.length < 10) s += ALFABETO[b % 30];
  return s;
}
export const codicePulito = (c) => String(c || '').toUpperCase().replace(/^.*INVITE=/, '').replace(/[^0-9A-Z]/g, '').slice(0, 20);

const maschera = (e) => String(e || '').replace(/^(.{1,2})[^@]*/, '$1•••');

export function accesso({ json, Errore, corpoJson, frena, ip, chiSei, admin, evento, CORS }) {
  /* -------------------- lettura protetta -------------------- */

  // chi legge deve avere l'accesso; con NewsRheum aperto a tutti non serve nemmeno l'account
  async function serveAccesso(request, env, ctx) {
    if (!(await impostazioni(env)).chiuso) return;
    const io = await chiSei(request, env, ctx);
    if (!io.access.ok) throw Object.assign(new Errore(402, 'scaduto', 'Your access to NewsRheum has ended.'), { extra: { access: io.access } });
  }

  // GET /api/data/<file>: feed, Highlights, archivio
  async function leggiDati(request, env, ctx, nome) {
    if (!FILE.test(nome)) throw new Errore(404, 'assente', 'Address not found.');
    await serveAccesso(request, env, ctx);
    const { value, metadata } = await env.DATI.getWithMetadata(nome, { type: 'stream', cacheTtl: 60 });
    if (!value) throw new Errore(404, 'assente', 'This file is not available yet.');
    const tag = `"${metadata?.sha || 'x'}"`;
    const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-cache', ETag: tag, ...CORS };
    if ((request.headers.get('If-None-Match') || '').replace(/^W\//, '') === tag) { value.cancel().catch(() => {}); return new Response(null, { status: 304, headers: h }); }
    return new Response(value, { headers: h });
  }

  // GET /api/preview: l'assaggio che vede chi non ha ancora l'accesso (il primo Highlight intero, degli altri solo il titolo)
  async function anteprima(env) {
    const d = await env.DATI.get('digest.json', { type: 'json', cacheTtl: 300 });
    const items = Array.isArray(d?.items) ? d.items : [];
    return new Response(JSON.stringify({
      period: d?.period || null, intro: d?.intro || '',
      first: items[0] ? { level: items[0].level, title: items[0].title, why: items[0].why, summary: items[0].summary, source: items[0].source, original: items[0].original } : null,
      others: items.slice(1).map((x) => ({ level: x.level, title: x.title, source: x.source })),
    }), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...CORS } });
  }

  /* -------------------- dati in arrivo da GitHub Actions -------------------- */

  // Il workflow del repository si presenta con un token firmato da GitHub (OIDC): si controllano firma,
  // scadenza, destinatario, repository e ramo. GH_ISS: solo per le prove.
  let chiavi = null, chiaviAt = 0;
  async function daGitHub(request, env) {
    const no = () => new Errore(401, 'github', 'Not authorised.');
    const [h, p, s] = (/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(request.headers.get('Authorization') || '')?.[1] || '').split('.');
    if (!s) throw no();
    let testa, c;
    try { testa = JSON.parse(dec.decode(da64u(h))); c = JSON.parse(dec.decode(da64u(p))); } catch { throw no(); }
    const iss = env.GH_ISS || 'https://token.actions.githubusercontent.com', ora = Date.now() / 1000;
    if (testa.alg !== 'RS256' || c.iss !== iss || c.aud !== 'newsrheum' || !(c.exp > ora) || (c.nbf || 0) > ora + 60) throw no();
    if (!String(env.DATI_REPO || '').split(/\s+/).includes(c.repository) || c.ref !== 'refs/heads/main') throw no();
    const nota = chiavi?.some((k) => k.kid === testa.kid);
    if (Date.now() - chiaviAt > (nota ? GIORNO : 60e3)) { // chiave mai vista: si riscarica l'elenco, al massimo una volta al minuto
      const r = await fetch(iss + '/.well-known/jwks', { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Errore(503, 'github', 'GitHub keys not available.');
      chiavi = (await r.json()).keys || []; chiaviAt = Date.now();
    }
    const k = chiavi.find((x) => x.kid === testa.kid);
    if (!k) throw no();
    const pub = await crypto.subtle.importKey('jwk', { kty: k.kty, n: k.n, e: k.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pub, da64u(s), enc.encode(h + '.' + p))) throw no();
  }
  const elencoDati = async (env) => Object.fromEntries((await env.DATI.list()).keys.map((k) => [k.name, k.metadata || {}]));
  async function mandaElenco(request, env) { await daGitHub(request, env); return json({ files: await elencoDati(env) }); }
  async function riceviDati(request, env, nome) {
    if (!FILE.test(nome)) throw new Errore(404, 'assente', 'Address not found.');
    await daGitHub(request, env);
    const sha = request.headers.get('X-Sha') || '';
    if (!/^[0-9a-f]{16,64}$/.test(sha) || !(+request.headers.get('Content-Length') > 0 && +request.headers.get('Content-Length') <= MAX_FILE)) throw new Errore(400, 'dati', 'Invalid request.');
    await env.DATI.put(nome, request.body, { metadata: { sha, at: Date.now() } });
    return json({ ok: true });
  }

  /* -------------------- inviti -------------------- */

  async function invitoValido(env, code) {
    const i = code ? await env.DB.prepare('SELECT i.*, (SELECT COUNT(*) FROM invite_uses u WHERE u.code = i.code) uses FROM invites i WHERE i.code = ?').bind(code).first() : null;
    if (!i) throw new Errore(404, 'invito', 'This invitation does not exist: check the link you received.');
    if (i.revoked) throw new Errore(410, 'invito', 'This invitation is no longer valid.');
    if (i.expires_at && i.expires_at < Date.now()) throw new Errore(410, 'invito', 'This invitation has expired: ask for a new one.');
    if (i.uses >= i.max_uses) throw new Errore(410, 'invito', 'This invitation has already been used.');
    return i;
  }
  async function riscatta(env, userId, code, device) {
    if (code && await env.DB.prepare('SELECT 1 FROM invite_uses WHERE code = ? AND user_id = ?').bind(code, userId).first()) throw new Errore(409, 'gia', 'You have already used this invitation.');
    const i = await invitoValido(env, code), ora = Date.now(), fino = piuMesi(ora, i.months);
    // le condizioni si ricontrollano dentro la scrittura: due persone insieme non usano lo stesso posto
    const [uso] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO invite_uses (code, user_id, at, free_until)
        SELECT i.code, ?2, ?3, ?4 FROM invites i WHERE i.code = ?1 AND i.revoked = 0
          AND (SELECT COUNT(*) FROM invite_uses u WHERE u.code = i.code) < i.max_uses
          AND NOT EXISTS (SELECT 1 FROM invite_uses u WHERE u.code = i.code AND u.user_id = ?2)`).bind(code, userId, ora, fino),
      env.DB.prepare(`INSERT INTO access (user_id, free_until, free_why, updated_at)
        SELECT user_id, free_until, 'invite', at FROM invite_uses WHERE user_id = ?1 AND at = ?2
        ON CONFLICT (user_id) DO UPDATE SET free_why = CASE WHEN excluded.free_until > free_until THEN 'invite' ELSE free_why END,
          free_until = MAX(free_until, excluded.free_until), updated_at = excluded.updated_at`).bind(userId, ora),
    ]);
    if (!uso.meta.changes) throw new Errore(410, 'invito', 'This invitation has already been used.');
    await evento(env, userId, 'invite', device, i.note || code).run();
  }
  // GET /api/invite?code=…: l'invito è buono?
  async function guardaInvito(request, env, url) {
    await frena(env, 'inv|' + ip(request), 80, 15);
    const i = await invitoValido(env, codicePulito(url.searchParams.get('code')));
    return json({ ok: true, months: i.months });
  }
  // POST /api/invite: chi ha già un account usa l'invito
  async function usaInvito(request, env, ctx) {
    const io = await chiSei(request, env, ctx), d = await corpoJson(request);
    await frena(env, 'inv|' + ip(request), 80, 15);
    if (io.access.why === 'admin') throw new Errore(409, 'gia', 'You are an administrator: you do not need an invitation.');
    if (io.access.why === 'play') throw new Errore(409, 'gia', 'You already have a subscription: you do not need an invitation.');
    // i mesi gratis non si sommano: il link si può usare quando il periodo in corso è finito
    if (io.access.why === 'invite' || io.access.why === 'gift') throw new Errore(409, 'gia', 'You already have free access: you can use this invitation when it ends.');
    await riscatta(env, io.id, codicePulito(d.code), io.device);
    return json({ ok: true, access: await accessoDi(env, io.id) });
  }

  /* -------------------- pannello -------------------- */

  async function pannello(request, env) {
    await admin(request, env);
    const [i, inv, feed] = await Promise.all([
      impostazioni(env),
      env.DB.prepare(`SELECT i.code, i.note, i.months, i.max_uses, i.created_at, i.expires_at, i.revoked,
          (SELECT COUNT(*) FROM invite_uses u WHERE u.code = i.code) uses,
          (SELECT json_group_array(json_object('id', u.user_id, 'email', x.email, 'at', u.at, 'until', u.free_until)) FROM invite_uses u LEFT JOIN users x ON x.id = u.user_id WHERE u.code = i.code) who
        FROM invites i ORDER BY i.created_at DESC LIMIT 300`).all(),
      env.DATI.getWithMetadata('feed.json', { type: 'stream' }).catch(() => null),
    ]);
    feed?.value?.cancel().catch(() => {});
    return json({
      closed: i.chiuso, store: i.play, months: MESI_INVITO, playReady: !!env.PLAY_SERVICE_ACCOUNT, dataAt: feed?.metadata?.at || null,
      invites: inv.results.map((x) => ({ ...x, who: JSON.parse(x.who || '[]') })),
    });
  }
  async function creaInvito(request, env) {
    await admin(request, env);
    const d = await corpoJson(request);
    const n = (v, min, max, def) => { const x = parseInt(v, 10); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : def; };
    const giorni = n(d.days, 0, 365, 30), code = codiceNuovo(), ora = Date.now();
    const i = { code, note: String(d.note || '').trim().slice(0, 120) || null, months: MESI_INVITO, max_uses: n(d.uses, 1, 500, 1), created_at: ora, expires_at: giorni ? ora + giorni * GIORNO : null };
    await env.DB.prepare('INSERT INTO invites (code, note, months, max_uses, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(i.code, i.note, i.months, i.max_uses, i.created_at, i.expires_at).run();
    return json({ ...i, revoked: 0, uses: 0, who: [] }, 201);
  }
  // annullato: il link smette di funzionare; chi l'ha già usato tiene i suoi mesi
  async function annullaInvito(request, env) {
    await admin(request, env);
    const d = await corpoJson(request);
    const r = await env.DB.prepare('UPDATE invites SET revoked = ? WHERE code = ?').bind(d.on ? 1 : 0, String(d.code || '')).run();
    if (!r.meta.changes) throw new Errore(404, 'assente', 'Invito non trovato.');
    return json({ ok: true });
  }
  async function cambiaAccesso(request, env) {
    await admin(request, env);
    const d = await corpoJson(request), st = [], ora = Date.now();
    if (typeof d.closed === 'boolean') {
      st.push(imposta(env, 'closed', d.closed ? '1' : '0'));
      // chiudendo, chi ha già un account e non ha mai avuto un periodo gratis riceve gli stessi 3 mesi di un invito
      if (d.closed && d.gift) st.push(env.DB.prepare(`INSERT INTO access (user_id, free_until, free_why, updated_at)
        SELECT id, ?1, 'gift', ?2 FROM users WHERE admin = 0
        ON CONFLICT (user_id) DO UPDATE SET free_until = excluded.free_until, free_why = 'gift', updated_at = excluded.updated_at WHERE free_until = 0`).bind(piuMesi(ora, MESI_INVITO), ora));
    }
    if (typeof d.store === 'boolean') st.push(imposta(env, 'play', d.store ? '1' : '0'));
    if (st.length) await env.DB.batch(st);
    imp = null;
    return pannello(request, env);
  }
  // accesso gratis a un account: months = 3 (si aggiunge a quello che ha), -1 senza scadenza, 0 tolto
  async function regala(request, env) {
    await admin(request, env);
    const d = await corpoJson(request), id = String(d.id || ''), ora = Date.now();
    const u = await env.DB.prepare('SELECT u.id, a.free_until FROM users u LEFT JOIN access a ON a.user_id = u.id WHERE u.id = ?').bind(id).first();
    if (!u) throw new Errore(404, 'assente', 'Account non trovato.');
    const m = Number(d.months), da = u.free_until >= SEMPRE ? ora : Math.max(ora, u.free_until || 0);
    const fino = m === -1 ? SEMPRE : m > 0 && m <= 24 ? piuMesi(da, m) : 0;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO access (user_id, free_until, free_why, updated_at) VALUES (?1, ?2, 'gift', ?3)
        ON CONFLICT (user_id) DO UPDATE SET free_until = excluded.free_until, free_why = 'gift', updated_at = excluded.updated_at`).bind(id, fino, ora),
      evento(env, id, 'gift', null, m === -1 ? 'senza scadenza' : fino ? `+${m} mesi` : 'tolto'),
    ]);
    return json({ ok: true, access: await accessoDi(env, id) });
  }

  /* -------------------- Google Play -------------------- */

  // POST /api/play { token }: l'app ha un abbonamento (appena comprato o già attivo sul telefono)
  async function acquisto(request, env, ctx) {
    const io = await chiSei(request, env, ctx), d = await corpoJson(request), token = String(d.token || '');
    if (!/^[\w.~:-]{16,2000}$/.test(token)) throw new Errore(400, 'dati', 'Invalid purchase.');
    if (!env.PLAY_SERVICE_ACCOUNT) throw new Errore(503, 'play', 'Subscriptions are not available yet.');
    await frena(env, 'play|' + io.id, 30, 60);
    const gia = await env.DB.prepare('SELECT p.user_id, u.email FROM play_subs p JOIN users u ON u.id = p.user_id WHERE p.token = ?').bind(token).first();
    if (gia && gia.user_id !== io.id) throw new Errore(409, 'altro', `This subscription belongs to another NewsRheum account (${maschera(gia.email)}): sign in with that one.`);
    let s;
    try { s = await aggiornaPlay(env, token, io.id); } catch (e) {
      console.error('Google Play', e?.message);
      throw new Errore(502, 'play', 'Google Play is not responding: your purchase is safe, try again in a few minutes.');
    }
    if (!s) throw new Errore(400, 'play', 'Google Play does not recognise this purchase.');
    if (!gia && VALGONO.has(s.state)) await evento(env, io.id, 'subscribe', io.device, s.test ? 'acquisto di prova' : null).run();
    return json({ ok: true, access: await accessoDi(env, io.id) });
  }

  /* -------------------- ingresso -------------------- */

  async function instrada(request, env, ctx, url) {
    const p = url.pathname, m = request.method, file = p.startsWith('/api/data/') ? p.slice(10) : null;
    if (m === 'GET') {
      if (file) return leggiDati(request, env, ctx, file);
      if (p === '/api/data') return mandaElenco(request, env);
      if (p === '/api/preview') return anteprima(env);
      if (p === '/api/invite') return guardaInvito(request, env, url);
      if (p === '/api/admin/access') return pannello(request, env);
    }
    if (m === 'PUT' && file) return riceviDati(request, env, file);
    if (m === 'POST') {
      if (p === '/api/invite') return usaInvito(request, env, ctx);
      if (p === '/api/play') return acquisto(request, env, ctx);
      if (p === '/api/admin/access') return cambiaAccesso(request, env);
      if (p === '/api/admin/invite') return creaInvito(request, env);
      if (p === '/api/admin/invite/revoke') return annullaInvito(request, env);
      if (p === '/api/admin/gift') return regala(request, env);
    }
    return null;
  }

  return { instrada, serveAccesso, invitoValido, riscatta };
}

// quando si elimina un account: via accesso e acquisti; l'invito resta «usato», ma senza sapere da chi
export const eliminaAccesso = (env, userId) => [
  env.DB.prepare('DELETE FROM access WHERE user_id = ?').bind(userId),
  env.DB.prepare('DELETE FROM play_subs WHERE user_id = ?').bind(userId),
  env.DB.prepare("UPDATE invite_uses SET user_id = 'x' || lower(hex(randomblob(12))) WHERE user_id = ?").bind(userId),
];

/* =============================== Google Play: abbonamenti =============================== */

const STATI = {
  SUBSCRIPTION_STATE_ACTIVE: 'attivo', SUBSCRIPTION_STATE_IN_GRACE_PERIOD: 'tolleranza', SUBSCRIPTION_STATE_CANCELED: 'disdetto',
  SUBSCRIPTION_STATE_ON_HOLD: 'sospeso', SUBSCRIPTION_STATE_PAUSED: 'pausa', SUBSCRIPTION_STATE_PENDING: 'attesa',
};
const VALGONO = new Set(['attivo', 'tolleranza', 'disdetto']);
const PLAY = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';

// permesso di Google per leggere gli acquisti (account di servizio, vale un'ora)
let gtok = null;
async function tokenGoogle(env) {
  if (gtok && gtok.exp > Date.now() + 60e3) return gtok.t;
  const c = JSON.parse(env.PLAY_SERVICE_ACCOUNT), ora = Math.floor(Date.now() / 1000), aud = 'https://oauth2.googleapis.com/token';
  const k = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(c.private_key.replace(/-----[^-]+-----|\s+/g, '')), (x) => x.charCodeAt(0)),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const parte = (o) => b64u(enc.encode(JSON.stringify(o)));
  const corpo = parte({ alg: 'RS256', typ: 'JWT' }) + '.' + parte({ iss: c.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud, iat: ora, exp: ora + 3600 });
  const firma = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', k, enc.encode(corpo)));
  const r = await fetch(env.GOOGLE_TOKEN || aud, { // GOOGLE_TOKEN e PLAY_API: solo per le prove
    method: 'POST', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: corpo + '.' + firma }),
  });
  if (!r.ok) throw new Error('accesso a Google: ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  gtok = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return gtok.t;
}
async function chiediPlay(env, percorso, opz = {}) {
  return fetch((env.PLAY_API || PLAY) + env.PLAY_PACKAGE + '/purchases/' + percorso, {
    ...opz, signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + await tokenGoogle(env), ...(opz.body ? { 'Content-Type': 'application/json' } : {}) },
  });
}

// quando ricontrollare: alla scadenza, e comunque ogni giorno (disdette, rimborsi)
function prossimo(state, until, ora) {
  if (state === 'attivo' || state === 'disdetto') return Math.min(ora + GIORNO, Math.max(until + 10 * 60e3, ora + ORA));
  if (state === 'tolleranza') return ora + 6 * ORA;
  if (state === 'sospeso' || state === 'pausa') return ora + 12 * ORA;
  if (state === 'attesa') return ora + ORA;
  return null;
}

// Chiede a Google com'è messo l'abbonamento e aggiorna l'accesso dell'account. null: Google non lo conosce.
export async function aggiornaPlay(env, token, userId) {
  const ora = Date.now();
  const r = await chiediPlay(env, 'subscriptionsv2/tokens/' + encodeURIComponent(token));
  let s;
  if (r.ok) {
    const j = await r.json(), riga = (j.lineItems || []).find((x) => x.productId === env.PLAY_PRODUCT);
    if (!riga) return null; // un acquisto di qualcos'altro
    const until = Date.parse(riga.expiryTime) || 0;
    s = { state: STATI[j.subscriptionState] || 'finito', until, renews: !!riga.autoRenewingPlan?.autoRenewEnabled, test: !!j.testPurchase };
    if (VALGONO.has(s.state) && until < ora - GIORNO) s.state = 'finito';
    // conferma a Google: senza, dopo tre giorni l'acquisto viene rimborsato
    if (VALGONO.has(s.state) && j.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING') {
      const a = await chiediPlay(env, `subscriptions/${encodeURIComponent(env.PLAY_PRODUCT)}/tokens/${encodeURIComponent(token)}:acknowledge`, { method: 'POST', body: '{}' });
      if (!a.ok) throw new Error('conferma acquisto: ' + a.status + ' ' + (await a.text()).slice(0, 200));
    }
    if (j.linkedPurchaseToken) await env.DB.prepare('DELETE FROM play_subs WHERE token = ? AND user_id = ?').bind(j.linkedPurchaseToken, userId).run(); // abbonamento sostituito da questo
  } else if (r.status === 400 || r.status === 404) return null;
  else if (r.status === 410) s = { state: 'finito', until: 0, renews: false, test: false }; // finito da più di 60 giorni
  else throw new Error('Google Play: ' + r.status + ' ' + (await r.text()).slice(0, 200));

  await env.DB.batch([
    env.DB.prepare(`INSERT INTO play_subs (token, user_id, state, until, renews, test, created_at, next_check) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, state = excluded.state, until = excluded.until, renews = excluded.renews, test = excluded.test, next_check = excluded.next_check`)
      .bind(token, userId, s.state, s.until, s.renews ? 1 : 0, s.test ? 1 : 0, ora, prossimo(s.state, s.until, ora)),
    // per l'account conta l'abbonamento migliore (di solito ce n'è uno)
    env.DB.prepare(`INSERT INTO access (user_id, play_until, play_state, play_renews, updated_at)
      SELECT user_id, until, state, renews, ?2 FROM play_subs WHERE user_id = ?1 ORDER BY state IN ('attivo', 'tolleranza', 'disdetto') DESC, until DESC LIMIT 1
      ON CONFLICT (user_id) DO UPDATE SET play_until = excluded.play_until, play_state = excluded.play_state, play_renews = excluded.play_renews, updated_at = excluded.updated_at`).bind(userId, ora),
  ]);
  return s;
}

// ogni 15 minuti: gli abbonamenti da ricontrollare. Restituisce quante richieste ha fatto (il giro ne ha poche, vedi notifiche.js)
export async function cronPlay(env) {
  if (!env.PLAY_SERVICE_ACCOUNT) return 0;
  const r = (await env.DB.prepare('SELECT token, user_id FROM play_subs WHERE next_check IS NOT NULL AND next_check <= ? ORDER BY next_check LIMIT 5').bind(Date.now()).all()).results;
  for (const x of r) {
    try {
      if (!await aggiornaPlay(env, x.token, x.user_id)) await env.DB.prepare('UPDATE play_subs SET next_check = NULL WHERE token = ?').bind(x.token).run();
    } catch (e) {
      console.warn('Google Play', e?.message);
      await env.DB.prepare('UPDATE play_subs SET next_check = ? WHERE token = ?').bind(Date.now() + ORA, x.token).run(); // si riprova tra un'ora
    }
  }
  return r.length ? 1 + r.length * 2 : 0;
}
