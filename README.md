# Reuma Feed

App per il telefono con gli aggiornamenti più importanti in reumatologia.

- **Feed automatico (codice, senza AI).** `scripts/fetch.mjs` gira su GitHub Actions ogni 6 ore: legge le riviste da PubMed, le linee guida EULAR/ACR, le notizie e i podcast via RSS, assegna la priorità con regole fisse e scrive `data/feed.json`. Il feed tiene gli ultimi 90 giorni; quello che esce passa nei file mensili `data/feed-AAAA-MM.json` (tenuti 2 anni), che l'app carica in fondo al feed con «Mostra <mese>». Per recuperare il passato: Actions → *Aggiorna feed e pubblica* → *Run workflow* con `backfill_days` (es. 400).
- **Riepilogo settimanale (Claude).** Ogni lunedì Claude sceglie le notizie principali e scrive `data/digest.json` in italiano, seguendo `DIGEST.md`.
- **App.** `index.html` è una web app installabile (schermata Home), funziona anche offline con l'ultimo feed scaricato. Pubblicata con GitHub Pages.
- **Design.** Idea della termografia: i colori caldi compaiono solo dove una cosa conta (barretta a margine in base al punteggio di `rank()`, "In evidenza", testata della settimana con una macchia per notizia). Font in `fonts/` (Newsreader e Schibsted Grotesk, licenza OFL), serviti dall'app stessa così funzionano anche offline.

## Modificare le fonti

Tutte le fonti sono in `sources.json`:

- rivista → voce in `pubmed` con l'abbreviazione PubMed, es. `"\"J Rheumatol\"[ta]"`;
- sito di notizie → voce in `rss` con l'indirizzo del feed;
- podcast → voce in `podcasts` con `url` del feed, oppure `search` (nome su Apple Podcasts) e `author`.

Il punteggio "In evidenza" è nella funzione `rank()` di `scripts/fetch.mjs`.

## Aggiornare a mano

GitHub → Actions → "Aggiorna feed e pubblica" → Run workflow.
