// Raccoglie gli aggiornamenti dalle fonti in sources.json e scrive data/feed.json.
// Gira su GitHub Actions ogni 6 ore. Nessuna AI: solo PubMed, RSS e regole fisse.
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

const ROOT = new URL('..', import.meta.url);
const OUT = new URL('data/feed.json', ROOT);
const PUBMED_DAYS = 21;   // finestra di ricerca su PubMed a ogni giro
const KEEP_DAYS = 90;     // quanto restano gli elementi in data/feed.json
const MAX_ITEMS = 1000;
const ARCHIVE_MONTHS = 24; // poi passano nei file mensili data/feed-AAAA-MM.json, tenuti per 2 anni
// Recupero una tantum del passato (Actions → "Aggiorna feed e pubblica" → backfill_days):
// cerca su PubMed per finestre mensili e tiene tutti gli episodi dei podcast nel periodo.
const BACKFILL_DAYS = Math.max(0, parseInt(process.env.BACKFILL_DAYS || '0', 10) || 0);
const MAX_PER_RSS = 40;
const HIGHLIGHT = 2;      // punteggio minimo per "In evidenza" (la riga blu a margine)
const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
const UA = 'reuma-feed/1.0 (lettore di feed personale; +https://github.com/marcovz00/reuma-feed)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, { json = false, tries = 3 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json;q=0.9, */*;q=0.8' },
        redirect: 'follow',
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return json ? await res.json() : await res.text();
    } catch (e) {
      last = e;
      if (/HTTP (40[134]|410)/.test(e.message)) break; // pagina assente o accesso negato: inutile riprovare
      await sleep(1500 * (i + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  stopNodes: ['*.ArticleTitle', '*.AbstractText', '*.description', '*.content:encoded', '*.summary', '*.content', '*.title'],
  isArray: (name) => ['PubmedArticle', 'AbstractText', 'PublicationType', 'Author', 'ArticleId', 'PubMedPubDate', 'item', 'entry'].includes(name),
});

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', deg: '°', plusmn: '±', times: '×', micro: 'µ', alpha: 'α', beta: 'β', gamma: 'γ', kappa: 'κ', ge: '≥', le: '≤' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch { return m; }
    }
    return ENT[e] ?? ENT[e.toLowerCase()] ?? m;
  });
}
const txt = (v) => (v == null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v));
// Toglie solo i tag HTML veri, così testi come "<n=20>" o "p<0.05" restano intatti.
const TAG = /<\/?(p|br|b|i|u|a|em|strong|span|div|ul|ol|li|img|sup|sub|h[1-6]|blockquote|figure|figcaption|table|tr|td|th|tbody|thead|hr|small|font|iframe|section|article|header|footer|nav|picture|source|video|audio|center|code|pre|[a-z]+:[a-z]+)\b[^>]*>/gi;
const strip = (s) =>
  s.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/li>|<\/div>/gi, '\n').replace(TAG, '');
function clean(v, max) {
  let s = decode(strip(txt(v).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')));
  if (TAG.test(s)) s = decode(strip(s)); // HTML passato come testo con entità (&lt;p&gt;)
  TAG.lastIndex = 0;
  s = s.replace(/[ \t\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  if (max && s.length > max) s = s.slice(0, max).replace(/\s+\S*$/, '') + '…';
  return s;
}
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();
const isoDate = (y, m, d) => new Date(Date.UTC(+y, (+m || 1) - 1, +d || 1, 12)).toISOString();

// Regole fisse di priorità: tipo di studio, linee guida, regolatorio, peso della fonte.
function rank(title, types = [], weight = 0) {
  const T = title.toLowerCase();
  const P = types.map((t) => t.toLowerCase());
  const tags = new Set();
  let s = weight;
  // titoli che parlano di linee guida senza esserlo (studi che le "informano", survey Delphi, database…)
  const aboutGuideline =
    /\b(recommendations?|guidelines?|points to consider|classification criteria|consensus statement)\b/.test(T) &&
    !/\b(inform(s|ing)?|delphi|surveys?|database|cluster|adherence|implementation|uptake|concordance|validation)\b/.test(T);
  if (P.some((t) => t.includes('guideline') || t.includes('consensus')) || aboutGuideline) { s += 5; tags.add('Linea guida'); }
  if (P.includes('randomized controlled trial') || /\brandomi[sz]ed\b|placebo-controlled/.test(T)) { s += 3; tags.add('RCT'); }
  if (P.includes('clinical trial, phase iii') || /\bphase (3|iii)\b/.test(T)) { s += 2; tags.add('Fase 3'); }
  if (P.includes('meta-analysis') || /meta-analys[ie]s/.test(T)) { s += 3; tags.add('Meta-analisi'); }
  else if (P.includes('systematic review') || /systematic (literature )?review/.test(T)) { s += 2; tags.add('Revisione sistematica'); }
  if (/\b(fda|ema|aifa|approv(al|ed|es)|biosimilar)\b/.test(T)) { s += 2; tags.add('Regolatorio'); }
  if (/\b(eular|acr)\b/.test(T)) s += 1;
  if (P.includes('review') && !tags.size) tags.add('Review');
  if (P.some((t) => /editorial|comment|letter|news/.test(t))) s -= 3;
  if (/^(correction|erratum|corrigendum|retraction|reply|response to|volume index|issue information|table of contents|masthead)/.test(T)) s -= 6;
  return { score: s, tags: [...tags] };
}

// ---------- PubMed ----------
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '/');
async function pubmedIds(src, range) {
  const ids = [];
  for (let start = 0; ; start += 1000) {
    const when = range ? `&mindate=${range[0]}&maxdate=${range[1]}` : `&reldate=${PUBMED_DAYS}`;
    const max = range ? 1000 : 150;
    const es = await get(`${EUTILS}esearch.fcgi?db=pubmed&retmode=json&retmax=${max}&retstart=${start}&datetype=edat${when}&tool=reuma-feed&term=${encodeURIComponent(src.query)}`, { json: true });
    const list = es?.esearchresult?.idlist ?? [];
    ids.push(...list);
    if (!range || list.length < max) return ids;
    await sleep(400);
  }
}

async function fromPubmed(src) {
  let ids = [];
  if (BACKFILL_DAYS) {
    // finestre di un mese, dalla più vecchia a oggi
    const end = new Date();
    for (let a = new Date(end - BACKFILL_DAYS * 864e5); a < end; ) {
      const b = new Date(Math.min(+end, Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 1) - 864e5));
      ids.push(...(await pubmedIds(src, [ymd(a), ymd(b)])));
      a = new Date(+b + 864e5);
      await sleep(400);
    }
    ids = [...new Set(ids)];
  } else ids = await pubmedIds(src);
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    await sleep(400);
    const xml = await get(`${EUTILS}efetch.fcgi?db=pubmed&retmode=xml&tool=reuma-feed&id=${ids.slice(i, i + 100).join(',')}`);
    const doc = parser.parse(xml);
    for (const a of doc?.PubmedArticleSet?.PubmedArticle ?? []) {
      const it = pubmedItem(a, src);
      if (it) out.push(it);
    }
  }
  return out;
}

function pubmedItem(a, src) {
  const mc = a.MedlineCitation;
  const art = mc?.Article;
  if (!art) return null;
  const pmid = txt(mc.PMID);
  const title = clean(art.ArticleTitle);
  const types = (art.PublicationTypeList?.PublicationType ?? []).map(txt);
  if (!pmid || !title || types.some((t) => /published erratum/i.test(t))) return null;
  const abstract = (art.Abstract?.AbstractText ?? [])
    .map((x) => {
      const label = x && typeof x === 'object' ? x['@_Label'] : '';
      const t = clean(x);
      return label && t ? `${cap(label)}: ${t}` : t;
    })
    .filter(Boolean)
    .join('\n');
  const authors = (art.AuthorList?.Author ?? [])
    .map((au) => (au.CollectiveName ? clean(au.CollectiveName) : [txt(au.LastName), txt(au.Initials)].filter(Boolean).join(' ')))
    .filter(Boolean);
  const ids = a.PubmedData?.ArticleIdList?.ArticleId ?? [];
  const doi = txt(ids.find((x) => x?.['@_IdType'] === 'doi'));
  const hist = a.PubmedData?.History?.PubMedPubDate ?? [];
  const h = hist.find((x) => x['@_PubStatus'] === 'entrez') || hist.find((x) => x['@_PubStatus'] === 'pubmed');
  const journal = txt(art.Journal?.ISOAbbreviation) || txt(art.Journal?.Title);
  const { score, tags } = rank(title, types, src.weight);
  return {
    id: 'pmid:' + pmid,
    src: src.id,
    srcName: src.id === 'eular-acr' ? journal : src.short,
    kind: src.kind || 'rivista',
    title,
    authors: authors.length > 3 ? authors.slice(0, 3).join(', ') + ' et al.' : authors.join(', '),
    journal,
    date: h ? isoDate(txt(h.Year), txt(h.Month), txt(h.Day)) : null,
    url: doi ? 'https://doi.org/' + doi : `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    pubmed: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    summary: clean(abstract, 5000),
    types,
    tags,
    score,
  };
}

// ---------- RSS / Atom / podcast ----------
function parseFeed(xml) {
  const d = parser.parse(xml);
  if (d.rss?.channel) return d.rss.channel.item ?? [];
  if (d['rdf:RDF']) return d['rdf:RDF'].item ?? [];
  if (d.feed) return d.feed.entry ?? [];
  throw new Error('formato del feed non riconosciuto');
}

function linkOf(x) {
  const l = x.link;
  if (!l) return txt(x.guid);
  if (typeof l === 'string') return l;
  if (Array.isArray(l)) {
    const alt = l.find((k) => typeof k === 'object' && (k['@_rel'] ?? 'alternate') === 'alternate');
    return alt?.['@_href'] ?? txt(l[0]);
  }
  return l['@_href'] ?? txt(l);
}

function rssItem(x, src, kind) {
  const title = clean(x.title);
  if (!title) return null;
  const url = clean(linkOf(x));
  const guid = txt(x.guid) || url || title;
  const ds = txt(x.pubDate) || txt(x['dc:date']) || txt(x.published) || txt(x.updated);
  const dt = ds ? new Date(ds) : null;
  const enc = Array.isArray(x.enclosure) ? x.enclosure[0] : x.enclosure;
  const audio = enc?.['@_url'] && /audio|mpeg|mp3|m4a/i.test((enc['@_type'] || '') + enc['@_url']) ? enc['@_url'] : null;
  const summary = clean(x.description ?? x['content:encoded'] ?? x['itunes:summary'] ?? x.summary ?? x.content, 1000);
  const { score, tags } = rank(title, [], src.weight);
  return {
    id: src.id + ':' + hash(guid),
    src: src.id,
    srcName: src.short,
    kind,
    title,
    authors: '',
    journal: src.name,
    date: dt && !isNaN(dt) ? dt.toISOString() : null,
    url: url.startsWith('http') ? url : '',
    summary,
    audio,
    duration: txt(x['itunes:duration']),
    types: [],
    tags: kind === 'podcast' ? ['Podcast', ...tags] : tags,
    score,
  };
}

async function podcastUrl(src) {
  if (src.url) return src.url;
  const r = await get(`https://itunes.apple.com/search?media=podcast&entity=podcast&limit=15&term=${encodeURIComponent(src.search)}`, { json: true });
  const list = r?.results ?? [];
  const name = src.search.toLowerCase();
  const hit =
    list.find((p) => (p.collectionName || '').toLowerCase().includes(name) && (!src.author || (p.artistName || '').toLowerCase().includes(src.author.toLowerCase()))) ||
    list.find((p) => (p.collectionName || '').toLowerCase().includes(name));
  if (!hit?.feedUrl) throw new Error('podcast non trovato su Apple Podcasts');
  return hit.feedUrl;
}

// Siti senza feed (es. RheumNow): legge i link degli articoli dalla pagina pubblica delle notizie.
async function fromHtml(src) {
  const html = await get(src.html);
  const re = new RegExp(src.linkPattern);
  const seen = new Map();
  for (const m of html.matchAll(/<a\b[^>]*href="([^"#?]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = clean(m[2]);
    if (!re.test(m[1]) || title.length < 20) continue;
    const url = new URL(m[1], src.html).href;
    if (!seen.has(url)) seen.set(url, title);
  }
  if (!seen.size) throw new Error('nessun articolo trovato nella pagina');
  return [...seen].slice(0, MAX_PER_RSS).map(([url, title]) => {
    const { score, tags } = rank(title, [], src.weight);
    return { id: src.id + ':' + hash(url), src: src.id, srcName: src.short, kind: 'notizia', title, authors: '', journal: src.name, date: null, url, summary: '', types: [], tags, score };
  });
}

async function fromRss(src, kind) {
  if (src.html) return fromHtml(src);
  let raw;
  try {
    const url = kind === 'podcast' ? await podcastUrl(src) : src.url;
    raw = parseFeed(await get(url));
  } catch (e) {
    // feed che rifiuta i server di GitHub (es. Substack, HTTP 403): si usa l'elenco dei post tenuto nel repository
    if (!src.mirror) throw e;
    const m = JSON.parse(await readFile(new URL(src.mirror, ROOT), 'utf8'));
    raw = m.items.map((x) => ({ title: x.title, link: x.url, guid: x.url, pubDate: x.date, description: x.summary }));
    console.log(`  ${src.name}: ${e.message}, uso ${src.mirror}`);
  }
  const items = raw.map((x) => rssItem(x, src, kind)).filter(Boolean);
  items.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  if (BACKFILL_DAYS) {
    const from = new Date(Date.now() - BACKFILL_DAYS * 864e5).toISOString();
    return items.filter((it, i) => (it.date ? it.date >= from : i < MAX_PER_RSS));
  }
  return items.slice(0, MAX_PER_RSS);
}

// ---------- main ----------
const sources = JSON.parse(await readFile(new URL('sources.json', ROOT), 'utf8'));
let prev = { items: [] };
try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
const prevById = new Map((prev.items ?? []).map((i) => [i.id, i]));
const now = new Date().toISOString();
const status = [];
const byId = new Map();

function add(it) {
  const old = byId.get(it.id);
  if (!old) return byId.set(it.id, it);
  // stesso articolo trovato da due fonti (es. rivista + ricerca EULAR/ACR)
  old.score = Math.max(old.score, it.score);
  old.tags = [...new Set([...old.tags, ...it.tags])];
  if (it.kind === 'lineeguida') old.kind = 'lineeguida';
}

const jobs = [
  ...sources.pubmed.map((s) => ({ s, group: s.kind === 'lineeguida' ? 'Linee guida' : 'Riviste', run: () => fromPubmed(s) })),
  ...sources.rss.map((s) => ({ s, group: 'Notizie', run: () => fromRss(s, 'notizia') })),
  ...sources.podcasts.map((s) => ({ s, group: 'Podcast', run: () => fromRss(s, 'podcast') })),
];

for (const { s, group, run } of jobs) {
  try {
    const items = await run();
    items.forEach(add);
    status.push({ id: s.id, name: s.name, short: s.short, group, ok: true, count: items.length, checkedAt: now });
    console.log(`✔ ${s.name}: ${items.length}`);
  } catch (e) {
    // se una fonte non risponde, si tengono i suoi elementi del giro precedente
    for (const it of prevById.values()) if (it.src === s.id) add({ ...it });
    const old = (prev.sources ?? []).find((x) => x.id === s.id);
    status.push({ id: s.id, name: s.name, short: s.short, group, ok: false, error: String(e?.message || e), count: 0, lastOk: old?.ok ? old.checkedAt : old?.lastOk ?? null, checkedAt: now });
    console.log(`✘ ${s.name}: ${e?.message || e}`);
  }
}

// elementi vecchi ancora validi: restano anche se la fonte non li ripropone più
for (const it of prevById.values()) if (!byId.has(it.id)) byId.set(it.id, it);

// fonte appena aggiunta (o mai letta prima): i suoi post già usciti non contano come nuovi
const newSrc = new Set(status.map((s) => s.id).filter((id) => prev.sources && !prev.sources.some((p) => p.id === id && (p.ok || p.lastOk))));
// articoli scelti per gli Highlights: nel feed prendono il loro livello (1 blu, 2 rossa, 3 rossa spessa), deciso nel
// riepilogo dallo studio originale, così hanno la stessa riga a margine in tutte le sezioni dell'app
const HL = new Map();
for (const f of ['archive-' + (new Date().getUTCFullYear() - 1) + '.json', 'archive.json', 'digest.json']) {
  try {
    const j = JSON.parse(await readFile(new URL('data/' + f, ROOT), 'utf8'));
    for (const w of j.weeks ?? [j]) for (const x of w.items ?? []) if ([1, 2, 3].includes(+x.level) && x.id) HL.set(x.id, +x.level);
  } catch {}
}
const cutoff = Date.now() - KEEP_DAYS * 864e5;
const all = [...byId.values()]
  .map(({ hl: _old, ...it }) => {
    // nel recupero del passato un articolo "arriva" quando è uscito, così non risulta nuovo
    const firstSeen = prevById.get(it.id)?.firstSeen ?? it.firstSeen ?? ((BACKFILL_DAYS || newSrc.has(it.src)) && it.date && it.date < now ? it.date : now);
    const date = it.date ?? firstSeen;
    const hl = HL.get(it.id);
    return { ...it, firstSeen, date, ...(hl ? { hl } : {}), highlight: hl ? hl >= 1 : it.score >= HIGHLIGHT };
  })
  .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score);
const items = all.filter((it) => Date.parse(it.date) >= cutoff).slice(0, MAX_ITEMS);
const inFeed = new Set(items.map((it) => it.id));

// ---------- archivio mensile: quello che esce dal feed ----------
const DATA = new URL('data/', ROOT);
await mkdir(DATA, { recursive: true });
const d0 = new Date();
const oldest = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() - ARCHIVE_MONTHS + 1, 1)).toISOString().slice(0, 7);
const monthFile = (m) => new URL(`feed-${m}.json`, DATA);
const leaving = new Map();
for (const it of all) {
  if (inFeed.has(it.id)) continue;
  const m = it.date.slice(0, 7);
  if (m < oldest) continue;
  if (!leaving.has(m)) leaving.set(m, []);
  leaving.get(m).push(it);
}
for (const [m, list] of leaving) {
  let old = [];
  try { old = JSON.parse(await readFile(monthFile(m), 'utf8')).items ?? []; } catch {}
  const merged = new Map(old.map((it) => [it.id, it]));
  for (const it of list) merged.set(it.id, { ...it, firstSeen: merged.get(it.id)?.firstSeen ?? it.firstSeen });
  const out = [...merged.values()].sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score);
  await writeFile(monthFile(m), JSON.stringify({ month: m, items: out }));
}
const months = [];
for (const f of (await readdir(DATA)).sort().reverse()) {
  const m = f.match(/^feed-(\d{4}-\d{2})\.json$/)?.[1];
  if (!m) continue;
  if (m < oldest) { await rm(monthFile(m)); continue; }
  try { months.push({ m, n: JSON.parse(await readFile(monthFile(m), 'utf8')).items.length }); } catch {}
}

await writeFile(OUT, JSON.stringify({ generatedAt: now, sources: status, months, items }));
console.log(`Totale: ${items.length} elementi, ${items.filter((i) => i.highlight).length} in evidenza, ${items.filter((i) => i.hl).length} negli Highlights; archivio: ${months.map((x) => `${x.m} (${x.n})`).join(', ') || 'vuoto'}`);
