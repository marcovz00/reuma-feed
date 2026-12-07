// Prepara l'interfaccia dell'app nativa partendo dai file del sito.
//
//   node app/scripts/prepare-www.mjs                 → app/www (per "cap sync": la copia dentro l'APK)
//   node app/scripts/prepare-www.mjs --zip _site/app → anche il pacchetto per gli aggiornamenti automatici:
//                                                      _site/app/<id>.zip + _site/app/bundle.json
//
// L'app nativa usa lo stesso index.html del sito; qui si aggiunge solo capacitor.js (il ponte verso Android).
// I dati (feed, Highlights, archivio) non stanno nel pacchetto: l'app li scarica sempre dal sito.
import { readFile, writeFile, mkdir, rm, readdir, cp, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(APP, '..');
const WWW = join(APP, 'www');

const args = process.argv.slice(2);
const zipDir = args.includes('--zip') ? resolve(args[args.indexOf('--zip') + 1]) : null; // percorso assoluto: zip lavora dentro www

async function files(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p)));
    else out.push(p);
  }
  return out;
}

await rm(WWW, { recursive: true, force: true });
await mkdir(WWW, { recursive: true });

// index.html con il ponte nativo
let html = await readFile(join(ROOT, 'index.html'), 'utf8');
if (!html.includes('</head>')) throw new Error('index.html senza </head>');
html = html.replace('</head>', '<script src="capacitor.js"></script>\n</head>');
// build di prova: interfaccia diversa da quella del sito, così l'app prova subito l'aggiornamento automatico
if (process.env.RW_MARK_TEST) html = html.replace('</head>', '<!-- versione di prova -->\n</head>');
await writeFile(join(WWW, 'index.html'), html);

// runtime di Capacitor: da node_modules se c'è (e si aggiorna la copia in vendor/), altrimenti la copia in vendor/
const fromModules = join(APP, 'node_modules/@capacitor/core/dist/capacitor.js');
const vendored = join(APP, 'vendor/capacitor.js');
try {
  await stat(fromModules);
  await cp(fromModules, vendored);
} catch {}
await cp(vendored, join(WWW, 'capacitor.js'));

// script comuni all'app e al pannello (common.js): index.html li carica accanto a sé
await cp(join(ROOT, 'common.js'), join(WWW, 'common.js'));
await cp(join(ROOT, 'fonts'), join(WWW, 'fonts'), { recursive: true, filter: (p) => !p.endsWith('.txt') });
await cp(join(ROOT, 'icons'), join(WWW, 'icons'), { recursive: true });
await cp(join(ROOT, 'manifest.webmanifest'), join(WWW, 'manifest.webmanifest'));

// identificativo del pacchetto: cambia solo se cambia l'interfaccia (non quando arrivano nuovi dati)
const all = (await files(WWW)).map((p) => relative(WWW, p).split('\\').join('/')).sort();
const h = createHash('sha256');
for (const f of all) {
  h.update(f + '\0');
  h.update(await readFile(join(WWW, f)));
}
const id = h.digest('hex').slice(0, 16);
await writeFile(join(WWW, 'bundle.json'), JSON.stringify({ id }) + '\n');
console.log(`Interfaccia pronta in app/www — pacchetto ${id} (${all.length + 1} file)`);

if (zipDir) {
  await mkdir(zipDir, { recursive: true });
  const zipPath = join(zipDir, `${id}.zip`);
  await rm(zipPath, { force: true });
  execFileSync('zip', ['-X', '-r', '-q', zipPath, '.'], { cwd: WWW });
  const buf = await readFile(zipPath);
  const info = {
    id,
    file: `${id}.zip`,
    size: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
    builtAt: new Date().toISOString(),
  };
  await writeFile(join(zipDir, 'bundle.json'), JSON.stringify(info, null, 2) + '\n');
  console.log(`Pacchetto per gli aggiornamenti: ${zipPath} (${Math.round(buf.length / 1024)} KB)`);
}
