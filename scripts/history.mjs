import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';

import { createHash } from 'node:crypto';

// Una tantum: candidati per gli Highlights delle settimane passate del 2026 (riviste via PubMed).
const ROOT = new URL('..', import.meta.url);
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


// ---------- storico ----------
// anni da elaborare (si cambia qui e si ripubblica il file per rilanciare il workflow)
const YEARS = (process.env.HIST_YEARS || '2019 2018 2017 2016 2015').split(/\s+/).filter(Boolean);
const PER_WEEK = 24;
const sources = JSON.parse(await readFile(new URL('sources.json', ROOT), 'utf8'));
const day = (iso) => iso.slice(0, 10);

async function year(Y) {
  const FROM = `${Y}/01/01`, TO = `${Y}/12/31`;
  const OUT = `history/candidates-${Y}.json`;
  const byId = new Map();
  for (const src of sources.pubmed) {
    const es = await get(`${EUTILS}esearch.fcgi?db=pubmed&retmode=json&retmax=10000&datetype=edat&mindate=${FROM}&maxdate=${TO}&tool=reuma-feed&term=${encodeURIComponent(src.query)}`, { json: true });
    const ids = es?.esearchresult?.idlist ?? [];
    console.log(`${Y} ${src.name}: ${ids.length}`);
    for (let i = 0; i < ids.length; i += 200) {
      await sleep(400);
      const xml = await get(`${EUTILS}efetch.fcgi?db=pubmed&retmode=xml&tool=reuma-feed&id=${ids.slice(i, i + 200).join(',')}`);
      for (const a of parser.parse(xml)?.PubmedArticleSet?.PubmedArticle ?? []) {
        const it = pubmedItem(a, src);
        if (!it) continue;
        const old = byId.get(it.id);
        if (!old) { byId.set(it.id, it); continue; }
        old.score = Math.max(old.score, it.score);
        old.tags = [...new Set([...old.tags, ...it.tags])];
        if (it.kind === 'lineeguida') old.kind = 'lineeguida';
      }
    }
  }
  const START = new Date(`${Y}-01-01T12:00:00Z`);
  const END = new Date(`${Y}-12-31T12:00:00Z`);
  // settimane da lunedì a domenica, tagliate all'inizio e alla fine dell'anno
  function weekOf(iso) {
    const d = new Date(day(iso) + 'T12:00:00Z');
    let mon = new Date(d); mon.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    let sun = new Date(mon); sun.setUTCDate(mon.getUTCDate() + 6);
    if (mon < START) mon = START;
    if (sun > END) sun = END;
    return [day(mon.toISOString()), day(sun.toISOString())];
  }
  const weeks = new Map();
  for (const it of byId.values()) {
    if (!it.date || it.score < 0) continue;
    if ((it.types || []).some((t) => /editorial|comment|letter|news|published erratum/i.test(t))) continue;
    const d = new Date(day(it.date) + 'T12:00:00Z');
    if (d < START || d > END) continue;
    const [from, to] = weekOf(it.date);
    if (!weeks.has(from)) weeks.set(from, { from, to, total: 0, items: [] });
    const w = weeks.get(from);
    w.total++;
    w.items.push({ id: it.id, srcName: it.srcName, journal: it.journal, title: it.title, types: it.types, tags: it.tags, score: it.score, date: day(it.date), url: it.url, abstract: it.summary });
  }
  const out = [...weeks.values()].sort((a, b) => a.from.localeCompare(b.from)).map((w) => ({
    ...w,
    items: w.items.sort((a, b) => b.score - a.score || (b.abstract.length > 0) - (a.abstract.length > 0)).slice(0, PER_WEEK),
  }));
  await mkdir(new URL('history/', ROOT), { recursive: true });
  await writeFile(new URL(OUT, ROOT), JSON.stringify({ generatedAt: new Date().toISOString(), weeks: out }));
  console.log(`${Y} settimane: ${out.length}, articoli: ${byId.size}`);
}

for (const Y of YEARS) await year(Y);
