// Prepara il sito da pubblicare in _site/ (lo usa il workflow «Aggiorna feed e pubblica»):
//   1. copia i file del sito;
//   2. controlla che tutti gli script siano JavaScript valido: se no si ferma, e resta online il sito di
//      prima (anche le app Android, che si aggiornano da qui, restano sulla versione di prima);
//   3. aggiunge a ogni pagina una Content-Security-Policy: il browser esegue solo gli script del sito
//      (quelli dentro la pagina riconosciuti dalla loro impronta) e si collega solo ai servizi elencati.
//      Se un giorno entrasse nella pagina un testo malevolo (per esempio da un feed), non potrebbe né
//      girare né mandare altrove il codice d'accesso dell'account.
//
// Se aggiungi un servizio esterno a cui l'app si collega (fetch), aggiungilo a CONNETTE qui sotto; se è solo
// un link da aprire, a SOLO_LINK. Il controllo al punto 2 si ferma se trova un indirizzo che non è in nessuna
// delle due liste, così non si rompe niente di nascosto.
import { readFile, writeFile, mkdir, rm, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url);
const OUT = new URL('_site/', ROOT);

const FILE = ['index.html', 'common.js', 'manifest.webmanifest', 'sw.js', 'scarica.html', 'admin.html', 'privacy.html'];
const CARTELLE = ['icons', 'data', 'fonts'];

const API = 'https://rheumweek.marco-vanzanelli00.workers.dev';
const PUBMED = 'https://eutils.ncbi.nlm.nih.gov';
// servizi a cui ogni pagina si collega (oltre al sito stesso)
const CONNETTE = {
  'index.html': [API, PUBMED],
  'admin.html': [API],
  'scarica.html': [],
  'privacy.html': [],
};
// indirizzi che compaiono negli script solo come link o come indirizzo del sito
const SOLO_LINK = ['https://marcovz00.github.io', 'https://pubmed.ncbi.nlm.nih.gov', 'https://doi.org', 'https://github.com', 'https://www.garanteprivacy.it'];

const errori = [];
const scriptsIn = (html) => [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
function controlla(nome, codice) {
  try { new vm.Script(codice, { filename: nome }); } catch (e) { errori.push(`${nome}: ${e.message}`); }
}
const sha = (s) => "'sha256-" + createHash('sha256').update(s, 'utf8').digest('base64') + "'";

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
for (const f of FILE) await cp(new URL(f, ROOT), new URL(f, OUT));
for (const c of CARTELLE) await cp(new URL(c + '/', ROOT), new URL(c + '/', OUT), { recursive: true });

// script esterni
for (const f of ['common.js', 'sw.js']) controlla(f, await readFile(new URL(f, ROOT), 'utf8'));
const comune = await readFile(new URL('common.js', ROOT), 'utf8');

for (const [pagina, servizi] of Object.entries(CONNETTE)) {
  let html = await readFile(new URL(pagina, ROOT), 'utf8');
  const inline = scriptsIn(html);
  inline.forEach((s, i) => controlla(`${pagina} (script ${i + 1})`, s));

  // ogni indirizzo https negli script deve essere un servizio elencato o un link
  const usati = new Set();
  for (const s of [...inline, ...(html.includes('src="common.js"') ? [comune] : [])]) {
    for (const [u] of s.matchAll(/https:\/\/[a-z0-9.-]+/gi)) usati.add(new URL(u).origin);
  }
  for (const o of usati) {
    if (!servizi.includes(o) && !SOLO_LINK.includes(o)) errori.push(`${pagina}: l'indirizzo ${o} non è né in CONNETTE né in SOLO_LINK (scripts/sito.mjs)`);
  }

  const csp = [
    "default-src 'self'",
    `script-src ${["'self'", ...inline.map(sha)].join(' ')}`,
    inline.length || html.includes('<script src=') ? '' : "script-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    pagina === 'index.html' ? 'media-src https:' : '', // podcast
    "font-src 'self'",
    `connect-src ${["'self'", ...servizi].join(' ')}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].filter(Boolean)
    // una pagina senza script: niente script-src 'self'
    .filter((d, i, all) => !(d.startsWith("script-src 'self'") && all.includes("script-src 'none'")))
    .join('; ');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  if (!/<meta charset="utf-8">/i.test(html)) errori.push(`${pagina}: manca <meta charset="utf-8"> (la policy va subito dopo)`);
  html = html.replace(/<meta charset="utf-8">/i, (m) => m + '\n' + meta);
  await writeFile(new URL(pagina, OUT), html);
}

if (errori.length) {
  console.error('Il sito NON si pubblica:\n- ' + errori.join('\n- '));
  process.exit(1);
}
console.log('Sito pronto in _site/ (script controllati, Content-Security-Policy aggiunta)');
