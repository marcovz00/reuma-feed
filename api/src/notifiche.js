/* =============================================================================
   NewsRheum — notifiche

   Due avvisi, che ogni dispositivo accende e spegne da sé (non serve l'account):
   - «Highlights»: il lunedì, appena escono i nuovi Highlights (digest.json),
     tra le 7 e le 22 (ora italiana).
   - «Autori seguiti»: ogni mattina dopo le 8, se su PubMed sono comparsi articoli nuovi degli
     autori che il dispositivo segue.

   Come arrivano
   - Browser e app installata dal sito (Web Push): il servizio manda la notifica al servizio push
     del browser (Google, Mozilla, Apple, Microsoft), cifrata (RFC 8291) e firmata con le chiavi
     VAPID (RFC 8292). Le chiavi le crea il servizio la prima volta e le tiene nel database.
   - App per Android: l'app chiede da sola, circa ogni ora, se ci sono notifiche (GET /api/notify/pending)
     e le mostra lei. Niente Firebase.

   Che cosa si conserva: un codice casuale del dispositivo, l'indirizzo push del browser e, se
   l'avviso sugli autori è acceso, gli autori seguiti. Spegnendo entrambi gli avvisi si cancella tutto.
   ========================================================================== */

export const SCHEMA_NOTIFICHE = [
  `CREATE TABLE IF NOT EXISTS notify_subs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, endpoint TEXT, p256dh TEXT, auth TEXT,
    highlights INTEGER NOT NULL DEFAULT 0, authors INTEGER NOT NULL DEFAULT 0, terms TEXT,
    sent_ids TEXT, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, sent_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS notify_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sub_id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS notify_queue_sub ON notify_queue (sub_id)`,
  // per ogni ricerca d'autore: il giorno dell'ultimo controllo e gli articoli già visti (ultimi 14 giorni)
  `CREATE TABLE IF NOT EXISTS notify_terms (term TEXT PRIMARY KEY, day TEXT NOT NULL, seen TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS notify_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
];

const GIORNO = 864e5;
const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
const SITO = 'https://marcovz00.github.io/reuma-feed/';
const MAX_TERMINI = 100;            // autori per dispositivo
const RICHIESTE = 45;               // richieste esterne per giro del cron (il piano gratuito ne consente 50)
const enc = new TextEncoder();

/* ---- base64url e byte ---- */
const b64u = (buf) => {
  let s = '';
  new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const da64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), (c) => c.charCodeAt(0));
const unisci = (...parti) => {
  const out = new Uint8Array(parti.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parti) { out.set(p, i); i += p.length; }
  return out;
};
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- chiavi VAPID: create la prima volta, poi sempre le stesse ---- */
let vapid = null;
export async function chiaviVapid(env) {
  if (vapid) return vapid;
  let r = await env.DB.prepare("SELECT v FROM notify_kv WHERE k = 'vapid'").first();
  if (!r) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const v = { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
    await env.DB.prepare("INSERT OR IGNORE INTO notify_kv (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(v)).run();
    r = await env.DB.prepare("SELECT v FROM notify_kv WHERE k = 'vapid'").first(); // se due richieste le creano insieme, vince la prima
  }
  const v = JSON.parse(r.v);
  vapid = { pub: v.pub, priv: await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  return vapid;
}

// firma VAPID per un servizio push (aud = origine dell'indirizzo push), valida 12 ore
export async function firmaVapid(v, aud, sub) {
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const s = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.priv, enc.encode(h + '.' + c));
  return h + '.' + c + '.' + b64u(s);
}

// cifratura del contenuto (RFC 8291, aes128gcm): solo il browser che si è iscritto può leggerlo
export async function cifra(p256dh, auth, testo) {
  const uaPub = da64u(p256dh), segreto = da64u(auth);
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const as = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const comune = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const hkdf = async (salt, ikm, info, n) => {
    const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, n * 8));
  };
  const ikm = await hkdf(segreto, comune, unisci(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const sale = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(sale, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(sale, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const chiave = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cifrato = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, chiave, unisci(enc.encode(testo), new Uint8Array([2]))));
  const testa = new Uint8Array(86);
  testa.set(sale, 0);
  new DataView(testa.buffer).setUint32(16, 4096);
  testa[20] = 65;
  testa.set(asPub, 21);
  return unisci(testa, cifrato);
}

/* ---- servizi push ammessi (così il servizio non manda richieste a indirizzi qualsiasi) ---- */
const SERVIZI = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
export function indirizzoPush(env, e) {
  let u;
  try { u = new URL(e); } catch { return null; }
  if (env.PUSH_PROVA && /^http:\/\/127\.0\.0\.1:\d+\//.test(u.href)) return u.href; // solo per le prove in locale
  return u.protocol === 'https:' && !u.username && SERVIZI.test(u.hostname) && u.href.length <= 1000 ? u.href : null;
}

/* ---- invio di una notifica Web Push: restituisce lo stato HTTP (0 se non è partita) ---- */
async function inviaWeb(env, s, dati, firme) {
  const v = await chiaviVapid(env);
  const aud = new URL(s.endpoint).origin;
  // «sub» della firma VAPID: un recapito del servizio (per i servizi push); di base l'indirizzo del sito
  if (!firme.has(aud)) firme.set(aud, firmaVapid(v, aud, env.VAPID_SUB || env.SITE || SITO));
  try {
    const r = await fetch(s.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `vapid t=${await firme.get(aud)}, k=${v.pub}`,
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        TTL: String(dati.ttl || 86400), Urgency: 'normal', Topic: dati.topic || 'newsrheum',
      },
      body: await cifra(s.p256dh, s.auth, JSON.stringify(dati)),
    });
    if (!r.ok) console.warn('Push', r.status, aud, (await r.text()).slice(0, 200));
    return r.status;
  } catch (e) { console.warn('Push non partita', aud, e?.message); return 0; }
}

/* ---- testi ---- */
const conferma = (hl, au) => ({
  title: 'Notifications on',
  body: (hl && au ? "You'll get a notification on Monday when the Highlights are out, and in the morning when an author you follow publishes."
    : hl ? "You'll get a notification on Monday when the new Highlights are out." : "You'll get a notification in the morning when an author you follow publishes an article.")
    + ' Choose them from Account → Notifications.',
  tag: 'newsrheum-attive', lang: 'en', link: hl ? 'week' : 'authors', topic: 'attive', ttl: 3600,
});

/* =============================== richieste dall'app =============================== */

const idValido = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
function termini(v) {
  if (!Array.isArray(v)) return [];
  const visti = new Set(), out = [];
  for (const a of v) {
    if (!a || typeof a.term !== 'string' || !a.term.trim() || a.term.length > 600 || visti.has(a.term)) continue;
    visti.add(a.term);
    const str = (x, n) => (typeof x === 'string' && x.length <= n ? x : undefined);
    const lista = (x, k, n) => (Array.isArray(x) ? x.filter((y) => typeof y === 'string' && y.length <= n).slice(-k) : undefined);
    const w = a.who && typeof a.who === 'object' ? a.who : null;
    out.push({
      term: a.term, label: typeof a.label === 'string' && a.label.trim() ? a.label.slice(0, 120) : a.term.slice(0, 60),
      // per riconoscere gli omonimi (vedi stessaPersona): nome cercato e profilo della persona seguita
      kind: str(a.kind, 10), last: str(a.last, 80), fore: str(a.fore, 80), init: str(a.init, 10), orcid: str(a.orcid, 20),
      ...(w ? { who: { ok: w.ok ? 1 : undefined, f: lista(w.f, 10, 80), o: lista(w.o, 10, 20), a: lista(w.a, 30, 40), nf: lista(w.nf, 20, 80), no: lista(w.no, 20, 20), na: lista(w.na, 60, 40), x: lista(w.x, 300, 30) } } : {}),
    });
    if (out.length >= MAX_TERMINI) break;
  }
  return out;
}

export function notifiche({ json, Errore, corpoJson, frena, ip }) {
  // POST /api/notify — accende, aggiorna o spegne gli avvisi del dispositivo
  async function iscrivi(request, env, ctx) {
    const d = await corpoJson(request);
    if (!idValido(d.id)) throw new Errore(400, 'dati', 'Invalid device.');
    const kind = d.kind === 'android' ? 'android' : d.kind === 'web' ? 'web' : null;
    if (!kind) throw new Errore(400, 'dati', 'Invalid request.');
    const hl = !!d.highlights, au = !!d.authors;
    const prima = await env.DB.prepare('SELECT id FROM notify_subs WHERE id = ?').bind(d.id).first();
    if (!hl && !au) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM notify_subs WHERE id = ?').bind(d.id),
        env.DB.prepare('DELETE FROM notify_queue WHERE sub_id = ?').bind(d.id),
      ]);
      return json({ ok: true, off: true });
    }
    if (!prima) await frena(env, 'ntf|' + ip(request), 30, 60); // al massimo 30 dispositivi nuovi all'ora per rete
    let endpoint = null, p256dh = null, auth = null;
    if (kind === 'web') {
      endpoint = indirizzoPush(env, d.sub?.endpoint);
      p256dh = typeof d.sub?.keys?.p256dh === 'string' ? d.sub.keys.p256dh : '';
      auth = typeof d.sub?.keys?.auth === 'string' ? d.sub.keys.auth : '';
      let ok = !!endpoint;
      try { ok = ok && da64u(p256dh).length === 65 && da64u(auth).length === 16; } catch { ok = false; }
      if (!ok) throw new Errore(400, 'push', 'This browser did not provide a valid notification address.');
    }
    const t = au ? JSON.stringify(termini(d.terms)) : null, ora = Date.now();
    await env.DB.prepare(`INSERT INTO notify_subs (id, kind, endpoint, p256dh, auth, highlights, authors, terms, created_at, seen_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
      ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth,
        highlights = excluded.highlights, authors = excluded.authors, terms = excluded.terms, seen_at = excluded.seen_at`)
      .bind(d.id, kind, endpoint, p256dh, auth, hl ? 1 : 0, au ? 1 : 0, t, ora).run();
    // la prima volta arriva subito una notifica di conferma: così si vede che funziona
    let pushStato = null;
    if (!prima) {
      const c = conferma(hl, au);
      if (kind === 'web') pushStato = await inviaWeb(env, { endpoint, p256dh, auth }, c, new Map());
      else await env.DB.prepare('INSERT INTO notify_queue (sub_id, at, data) VALUES (?, ?, ?)').bind(d.id, ora, JSON.stringify(c)).run();
    }
    return json({ ok: true, new: !prima, ...(pushStato != null ? { push: pushStato } : {}) });
  }

  // GET /api/notify/pending?id=… — l'app Android ritira le notifiche in coda
  async function ritira(env, url) {
    const id = url.searchParams.get('id') || '';
    if (!idValido(id)) throw new Errore(400, 'dati', 'Invalid device.');
    const s = await env.DB.prepare('SELECT kind FROM notify_subs WHERE id = ?').bind(id).first();
    if (!s) return json({ gone: true, items: [] }); // avvisi spenti (o dispositivo dimenticato): l'app smette di chiedere
    const r = await env.DB.prepare('SELECT id, data FROM notify_queue WHERE sub_id = ? ORDER BY id LIMIT 20').bind(id).all();
    const st = [env.DB.prepare('UPDATE notify_subs SET seen_at = ? WHERE id = ?').bind(Date.now(), id)];
    if (r.results.length) st.push(env.DB.prepare('DELETE FROM notify_queue WHERE sub_id = ? AND id <= ?').bind(id, r.results[r.results.length - 1].id));
    await env.DB.batch(st);
    const items = [];
    for (const x of r.results) { try { items.push(JSON.parse(x.data)); } catch {} }
    return json({ items });
  }

  async function instrada(request, env, ctx, url) {
    const p = url.pathname, m = request.method;
    if (m === 'GET' && p === '/api/notify/key') return json({ key: (await chiaviVapid(env)).pub });
    if (m === 'GET' && p === '/api/notify/pending') return ritira(env, url);
    if (m === 'POST' && p === '/api/notify') return iscrivi(request, env, ctx);
    return null;
  }

  return { instrada };
}

/* =============================== controlli periodici =============================== */

// ora e giorno in Italia (env.ORA_PROVA: solo per le prove)
function roma(env) {
  const t = env.ORA_PROVA ? new Date(env.ORA_PROVA) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(t).map((x) => [x.type, x.value]));
  return { ora: +p.hour, giorno: `${p.year}-${p.month}-${p.day}` };
}

async function scarica(conto, url) {
  if (conto.n <= 0) throw new Error('richieste finite per questo giro');
  conto.n--;
  const r = await fetch(url, { headers: { 'User-Agent': 'NewsRheum/1.0 (+https://marcovz00.github.io/reuma-feed/)' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} ha risposto ${r.status}`);
  return r.json();
}
async function scaricaTesto(conto, url) {
  if (conto.n <= 0) throw new Error('richieste finite per questo giro');
  conto.n--;
  const r = await fetch(url, { headers: { 'User-Agent': 'NewsRheum/1.0 (+https://marcovz00.github.io/reuma-feed/)' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} ha risposto ${r.status}`);
  return r.text();
}

// I nuovi Highlights: si confronta la settimana di digest.json con l'ultima annunciata
async function controllaHighlights(env) {
  const d = await env.DATI.get('digest.json', 'json'); // li manda qui GitHub Actions (vedi accesso.js)
  const sett = d?.period?.from;
  if (!sett || !d.items?.length) return 0;
  const r = await env.DB.prepare("SELECT v FROM notify_kv WHERE k = 'hl_week'").first();
  if (r?.v === sett) return 0;
  const st = [env.DB.prepare("INSERT OR REPLACE INTO notify_kv (k, v) VALUES ('hl_week', ?)").bind(sett)];
  if (r) { // la prima volta si prende nota della settimana attuale senza avvisare
    const intro = String(d.intro || '').replace(/\s+/g, ' ').trim();
    const dati = {
      title: "This week's Highlights", body: intro ? corto(intro, 220) : 'The most important rheumatology news of the week.',
      tag: 'newsrheum-highlights', link: 'week', topic: 'highlights', ttl: 3 * 86400, lang: 'en',
    };
    st.push(env.DB.prepare('INSERT INTO notify_queue (sub_id, at, data) SELECT id, ?, ? FROM notify_subs WHERE highlights = 1').bind(Date.now(), JSON.stringify(dati)));
  }
  await env.DB.batch(st);
  return r ? 1 : 0;
}

const pulisci = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n]))
  .replace(/\s+/g, ' ').trim();
const corto = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s);


/* ---- omonimi: la stessa regola dell'app (index.html, «Omonimi: il nome non basta»); se la cambi lì, cambiala qui ---- */
const GENERICHE = new Set(('and the for with from via of di de del della delle dei degli des der den und von van la le el los las et '
  + 'department departments dept division unit units section service servizio laboratory lab university universita universidad universite universitat universitario universitaria '
  + 'hospital hospitals ospedale ospedaliera ospedaliero azienda fondazione foundation irccs policlinico polyclinic medical medicine medicina sciences science school faculty college '
  + 'institute institut instituto istituto center centre centro research clinical clinic clinica clinics health healthcare care national general public internal translational experimental '
  + 'san santa santo saint italy italia italian usa united states kingdom france germany spain china japan netherlands switzerland austria belgium sweden denmark norway finland '
  + 'canada australia brazil india korea greece portugal poland turkey israel ireland mexico argentina electronic address').split(' '));
const minuscolo = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const semplice = (x) => minuscolo(x).replace(/[^a-z]/g, '');
const paroleAff = (aff) => [...new Set(minuscolo(String(aff || '').replace(/electronic address.*$/i, '').replace(/\S+@\S+/g, ' ')).split(/[^a-z]+/).filter((w) => w.length > 2 && !GENERICHE.has(w)))];
const nomeProprio = (fr) => semplice(String(fr || '').replace(/\./g, ' ').split(/\s+/).filter((w) => w.replace(/[^\p{L}]/gu, '').length > 1).join(' '));
function stessaPersona(p, x) {
  if (!p) return true;
  const o = x.orcid || '', fk = nomeProprio(x.foreRaw), w = paroleAff(x.aff);
  const conta = (l) => (l || []).reduce((n, v) => n + (w.includes(v) ? 1 : 0), 0);
  if (o && p.o?.includes(o)) return true;
  if (o && p.no?.includes(o)) return false;
  const pos = conta(p.a), neg = conta(p.na);
  if (pos > neg) return true;
  if (fk && p.nf?.includes(fk)) return false;
  if (fk && p.f?.length && !p.f.includes(fk)) return false;
  if (neg >= 2 && neg > pos) return false;
  if (o && p.o?.length) return false;
  return true;
}
const stessoNome = (a, x) => a.kind === 'orcid' ? x.orcid === a.orcid
  : a.kind === 'fau' ? x.last === a.last && (!a.fore || x.fore.startsWith(a.fore))
  : a.kind === 'au' ? x.last === a.last && (!a.init || x.init.startsWith(a.init))
  : true;
// autori di ogni articolo (PMID → elenco) dall'XML di PubMed
function autoriXml(xml) {
  const out = new Map();
  for (const [, art] of String(xml).matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)) {
    const pmid = /<PMID[^>]*>(\d+)<\/PMID>/.exec(art)?.[1];
    if (!pmid) continue;
    const lista = [];
    for (const [, au] of art.matchAll(/<Author\b[^>]*>([\s\S]*?)<\/Author>/g)) {
      const tag = (n) => pulisci(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`).exec(au)?.[1] || '');
      const lastRaw = tag('LastName'), foreRaw = tag('ForeName');
      const orc = /<Identifier[^>]*Source="ORCID"[^>]*>([^<]*)</.exec(au)?.[1] || '';
      lista.push({ last: semplice(lastRaw), fore: semplice(foreRaw), foreRaw, init: tag('Initials').toUpperCase(),
        orcid: (orc.match(/\d{4}-\d{4}-\d{4}-\d{3}[\dX]/i)?.[0] || '').toUpperCase(), aff: tag('Affiliation') });
    }
    out.set(pmid, lista);
  }
  return out;
}
// l'articolo è davvero della persona seguita? (senza dati, come per le app vecchie, si tiene)
const diLui = (a, id, autori) => {
  if (a.who?.x?.includes('pmid:' + id)) return false;
  if (!a.kind || !autori?.has(id)) return true;
  return autori.get(id).some((x) => stessoNome(a, x) && stessaPersona(a.who, x));
};

// Gli autori seguiti: una ricerca PubMed per autore al giorno (dopo le 8), articoli comparsi negli ultimi 4 giorni
async function controllaAutori(env, conto, giorno) {
  const subs = (await env.DB.prepare('SELECT id, terms, sent_ids FROM notify_subs WHERE authors = 1 AND terms IS NOT NULL').all()).results;
  if (!subs.length) return 0;
  const tutti = new Set();
  for (const s of subs) { try { for (const a of JSON.parse(s.terms)) tutti.add(a.term); } catch {} }
  const stato = new Map((await env.DB.prepare('SELECT term, day, seen FROM notify_terms').all()).results.map((x) => [x.term, x]));
  const daFare = [...tutti].filter((t) => stato.get(t)?.day !== giorno);
  if (!daFare.length) return 0;
  const EU = env.EUTILS || EUTILS, ora = Date.now(), nuovi = new Map(), st = [];
  for (const term of daFare) {
    if (conto.n <= 2) break; // il resto al prossimo giro (ne restano per i titoli e per l'invio)
    let ids;
    try {
      const j = await scarica(conto, `${EU}esearch.fcgi?db=pubmed&retmode=json&retmax=40&datetype=edat&reldate=4&tool=reuma-feed&term=${encodeURIComponent(term)}`);
      ids = j?.esearchresult?.idlist || [];
    } catch (e) { console.warn('PubMed', e.message); break; }
    const prima = stato.get(term);
    let visti = {};
    try { visti = prima ? JSON.parse(prima.seen) : {}; } catch {}
    const nuoviQui = prima ? ids.filter((id) => !(id in visti)) : []; // la prima volta solo nota, nessun avviso
    for (const id of ids) visti[id] ??= ora;
    for (const [id, t] of Object.entries(visti)) if (ora - t > 14 * GIORNO) delete visti[id];
    st.push(env.DB.prepare('INSERT OR REPLACE INTO notify_terms (term, day, seen) VALUES (?, ?, ?)').bind(term, giorno, JSON.stringify(visti)));
    if (nuoviQui.length) nuovi.set(term, nuoviQui);
    await pausa(350); // PubMed: al massimo 3 richieste al secondo
  }
  // titoli degli articoli nuovi
  const ids = [...new Set([...nuovi.values()].flat())].slice(0, 200), info = new Map();
  if (ids.length) {
    try {
      const j = await scarica(conto, `${EU}esummary.fcgi?db=pubmed&retmode=json&tool=reuma-feed&id=${ids.join(',')}`);
      for (const id of ids) { const x = j?.result?.[id]; if (x?.title) info.set(id, { title: pulisci(x.title).replace(/\.$/, ''), source: pulisci(x.source) }); }
    } catch (e) { console.warn('PubMed esummary', e.message); }
  }
  // autori con nome, ORCID e affiliazione, per non avvisare sugli articoli degli omonimi (se serve e se restano richieste)
  let autori = null;
  if (ids.length && conto.n > 1 && subs.some((s) => s.terms?.includes('"kind"'))) {
    try { autori = autoriXml(await scaricaTesto(conto, `${EU}efetch.fcgi?db=pubmed&retmode=xml&tool=reuma-feed&id=${ids.join(',')}`)); } catch (e) { console.warn('PubMed efetch', e.message); }
  }
  // una notifica per dispositivo con gli articoli nuovi dei suoi autori (mai lo stesso articolo due volte)
  let n = 0;
  for (const s of subs) {
    let lista = [], mandati = {};
    try { lista = JSON.parse(s.terms); } catch {}
    try { mandati = s.sent_ids ? JSON.parse(s.sent_ids) : {}; } catch {}
    const art = new Map(); // pmid → autori seguiti che lo firmano
    for (const a of lista) for (const id of nuovi.get(a.term) || []) {
      if (id in mandati || !info.has(id) || !diLui(a, id, autori)) continue;
      if (!art.has(id)) art.set(id, []);
      art.get(id).push(a.label);
    }
    if (!art.size) continue;
    for (const [id, t] of Object.entries(mandati)) if (ora - t > 21 * GIORNO) delete mandati[id];
    for (const id of art.keys()) mandati[id] = ora;
    const lst = [...art.keys()], primo = info.get(lst[0]);
    const chi = [...new Set([...art.values()].flat())];
    const nomi = chi.length <= 2 ? chi.join(' and ') : `${chi.slice(0, 2).join(', ')} and others`;
    const dati = lst.length === 1
      ? { title: `New article by ${nomi}`, body: corto(primo.title + (primo.source ? ' · ' + primo.source : ''), 200) }
      : { title: chi.length === 1 ? `${lst.length} new articles by ${chi[0]}` : `${lst.length} new articles by your authors`,
        body: corto((chi.length === 1 ? '' : nomi + ': ') + primo.title, 200) };
    Object.assign(dati, { tag: 'newsrheum-autori', link: 'authors', topic: 'autori', ttl: 86400, lang: 'en' });
    st.push(
      env.DB.prepare('INSERT INTO notify_queue (sub_id, at, data) VALUES (?, ?, ?)').bind(s.id, ora, JSON.stringify(dati)),
      env.DB.prepare('UPDATE notify_subs SET sent_ids = ? WHERE id = ?').bind(JSON.stringify(mandati), s.id),
    );
    n++;
  }
  if (st.length) await env.DB.batch(st);
  return n;
}

// Invia ai browser le notifiche in coda (quelle per Android aspettano che l'app passi a ritirarle)
async function inviaCoda(env, conto) {
  if (conto.n <= 0) return 0;
  const r = await env.DB.prepare(`SELECT q.id, q.sub_id, q.data, q.tries, s.endpoint, s.p256dh, s.auth FROM notify_queue q
    JOIN notify_subs s ON s.id = q.sub_id WHERE s.kind = 'web' ORDER BY q.id LIMIT ?`).bind(conto.n).all();
  const firme = new Map(), via = [], riprova = [], spenti = new Set(), arrivati = new Set();
  for (const x of r.results) {
    if (spenti.has(x.sub_id)) continue;
    conto.n--;
    let dati;
    try { dati = JSON.parse(x.data); } catch { via.push(x.id); continue; }
    const st = await inviaWeb(env, x, dati, firme);
    if (st >= 200 && st < 300) { via.push(x.id); arrivati.add(x.sub_id); }
    else if (st === 404 || st === 410) spenti.add(x.sub_id); // il browser ha tolto l'iscrizione
    else if (x.tries >= 5 || st === 400 || st === 413) via.push(x.id);
    else riprova.push(x.id); // servizio push occupato o rete: si riprova al prossimo giro
  }
  const b = [], J = JSON.stringify;
  if (via.length) b.push(env.DB.prepare('DELETE FROM notify_queue WHERE id IN (SELECT value FROM json_each(?))').bind(J(via)));
  if (riprova.length) b.push(env.DB.prepare('UPDATE notify_queue SET tries = tries + 1 WHERE id IN (SELECT value FROM json_each(?))').bind(J(riprova)));
  if (arrivati.size) b.push(env.DB.prepare('UPDATE notify_subs SET sent_at = ? WHERE id IN (SELECT value FROM json_each(?))').bind(Date.now(), J([...arrivati])));
  if (spenti.size) b.push(
    env.DB.prepare('DELETE FROM notify_queue WHERE sub_id IN (SELECT value FROM json_each(?))').bind(J([...spenti])),
    env.DB.prepare('DELETE FROM notify_subs WHERE id IN (SELECT value FROM json_each(?))').bind(J([...spenti])),
  );
  if (b.length) await env.DB.batch(b);
  return arrivati.size;
}

// ogni 15 minuti (vedi wrangler.jsonc)
export async function cronNotifiche(env, usate = 0) { // usate: richieste già fatte in questo giro (Google Play)
  const { ora, giorno } = roma(env);
  const conto = { n: (env.RICHIESTE_PROVA ? +env.RICHIESTE_PROVA : RICHIESTE) - usate };
  const esito = { highlights: 0, autori: 0, inviate: 0 };
  if (ora >= 7 && ora < 22) {
    try { esito.highlights = await controllaHighlights(env); } catch (e) { console.warn('Highlights', e.message); }
  }
  if (ora >= 8 && ora < 21) {
    try { esito.autori = await controllaAutori(env, conto, giorno); } catch (e) { console.warn('Autori', e.message); }
  }
  try { esito.inviate = await inviaCoda(env, conto); } catch (e) { console.warn('Coda', e.message); }
  return esito;
}

// pulizia notturna: code vecchie, dispositivi spariti
export async function puliziaNotifiche(env) {
  const ora = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM notify_queue WHERE at < ?').bind(ora - 3 * GIORNO),
    // app Android che non chiede più da 60 giorni (disinstallata); browser non aperto da un anno
    env.DB.prepare("DELETE FROM notify_subs WHERE (kind = 'android' AND seen_at < ?) OR (kind = 'web' AND seen_at < ?)").bind(ora - 60 * GIORNO, ora - 365 * GIORNO),
    env.DB.prepare('DELETE FROM notify_queue WHERE sub_id NOT IN (SELECT id FROM notify_subs)'),
    env.DB.prepare('DELETE FROM notify_terms WHERE day < ?').bind(new Date(ora - 30 * GIORNO).toISOString().slice(0, 10)),
  ]);
}
