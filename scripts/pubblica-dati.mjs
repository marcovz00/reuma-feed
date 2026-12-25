// Manda al servizio NewsRheum (Cloudflare, cartella api/) i dati dell'app: feed, Highlights, archivio, mesi precedenti.
// Il servizio li dà solo a chi ha l'accesso (vedi api/src/accesso.js): sul sito non ci sono più.
//
// Gira su GitHub Actions dopo ogni aggiornamento e manda solo i file cambiati. Si fa riconoscere con il token
// che GitHub firma per il workflow (OIDC, permesso «id-token: write»): non ci sono password da creare o rinnovare.
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const API = process.env.NEWSRHEUM_API || 'https://rheumweek.marco-vanzanelli00.workers.dev/api/';
const PAUSA = +(process.env.NEWSRHEUM_PAUSA || 30e3), TENTATIVI = 9; // dopo un push il servizio ci mette un paio di minuti ad aggiornarsi
const FILE = /^(feed|digest|archive|feed-\d{4}-\d{2}|archive-\d{4})\.json$/;

let tok = null, tokAt = 0;
async function token() {
  if (process.env.NEWSRHEUM_TOKEN) return process.env.NEWSRHEUM_TOKEN; // solo per le prove
  if (tok && Date.now() - tokAt < 120e3) return tok; // vale pochi minuti
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: chiave } = process.env;
  if (!url) throw new Error('Manca il token di GitHub: questo script gira nel workflow «Aggiorna feed e pubblica».');
  const r = await fetch(url + '&audience=newsrheum', { headers: { Authorization: 'bearer ' + chiave } });
  if (!r.ok) throw new Error('Token di GitHub: ' + r.status);
  tok = (await r.json()).value; tokAt = Date.now();
  return tok;
}
async function chiama(percorso, opz = {}) {
  for (let i = 1; ; i++) {
    const t = await token();
    let r = null, perche = '';
    try { r = await fetch(API + percorso, { ...opz, headers: { ...opz.headers, Authorization: 'Bearer ' + t } }); } catch (e) { perche = e.message; }
    if (r?.ok) return r.json();
    if (r) perche = `${r.status} ${(await r.text()).slice(0, 200)}`;
    if (r?.status === 400 || r?.status === 401 || i >= TENTATIVI) throw new Error(`${percorso}: ${perche}`); // 400 e 401 non passano riprovando
    console.log(`${percorso}: ${perche} — riprovo tra ${PAUSA / 1000} secondi`);
    await new Promise((ok) => setTimeout(ok, PAUSA));
  }
}

const { files: presenti } = await chiama('data');
let mandati = 0, errori = 0;
for (const nome of (await readdir('data')).filter((f) => FILE.test(f)).sort()) {
  let corpo;
  try { corpo = JSON.stringify(JSON.parse(await readFile('data/' + nome, 'utf8'))); } catch (e) { console.error(`::error::${nome} non è un JSON valido: ${e.message}`); errori++; continue; }
  const sha = createHash('sha256').update(corpo).digest('hex').slice(0, 32);
  if (presenti[nome]?.sha === sha) continue;
  await chiama('data/' + nome, { method: 'PUT', body: corpo, headers: { 'Content-Type': 'application/json', 'X-Sha': sha } });
  console.log(`${nome}: mandato (${Math.round(corpo.length / 1024)} KB)`);
  mandati++;
}
console.log(mandati ? `${mandati} file mandati al servizio` : 'Nessun file cambiato');
process.exitCode = errori ? 1 : 0;
