# RheumWeek

App per il telefono con gli aggiornamenti più importanti in reumatologia.

- **Feed automatico (codice, senza AI).** `scripts/fetch.mjs` gira su GitHub Actions ogni 6 ore: legge le riviste da PubMed, le linee guida EULAR/ACR, le notizie e i podcast via RSS, assegna la priorità con regole fisse e scrive `data/feed.json`. Il feed tiene gli ultimi 90 giorni; quello che esce passa nei file mensili `data/feed-AAAA-MM.json` (tenuti 2 anni), che l'app carica in fondo al feed con «Mostra <mese>». Per recuperare il passato: Actions → *Aggiorna feed e pubblica* → *Run workflow* con `backfill_days` (es. 400).
- **Riepilogo settimanale (Claude).** Ogni lunedì Claude sceglie le notizie principali e scrive `data/digest.json` in italiano, seguendo `DIGEST.md`.
- **App.** `index.html` è una web app installabile (schermata Home), funziona anche offline con l'ultimo feed scaricato. Pubblicata con GitHub Pages. Su Android c'è anche l'app vera (vedi sotto).
- **Design.** Stile "Margine": una rivista letta con la matita in mano. L'importanza è una riga a matita nel margine sinistro, in tre livelli dal punteggio di `rank()`: blu sottile (2–3), rossa sottile (4, cioè "In evidenza"), rossa spessa (5 e più). Negli Highlights c'è una tacca per notizia con lo stesso colore. Logo: tre righe, due blu e una rossa corta. Font in `fonts/` (Spectral e Atkinson Hyperlegible Next, licenza OFL), serviti dall'app così funzionano anche offline.

## App per Android

RheumWeek è anche un'app vera per Android, nella cartella `app/` (Capacitor 8). Si scarica da
[scarica.html](https://marcovz00.github.io/reuma-feed/scarica.html), che spiega anche come portare
nell'app i salvati e gli autori seguiti nel browser.

- **Stessa interfaccia del sito.** L'app usa `index.html`; i dati (feed, Highlights, archivio) li scarica
  sempre dal sito e ne tiene una copia per quando non c'è rete.
- **Si aggiorna da sola.** Il workflow del sito pubblica l'interfaccia come pacchetto (`app/<id>.zip` +
  `app/bundle.json`, preparati da `app/scripts/prepare-www.mjs`). L'app lo scarica in sottofondo e lo
  applica quando la si riapre; se la versione nuova non parte entro 10 secondi, torna da sola a quella
  di prima. Quindi per cambiare l'app basta cambiare `index.html`, come sempre.
- **APK nuovo solo quando cambia la parte nativa** (cartella `app/`). Il workflow *App Android*
  costruisce l'APK firmato e l'AAB per il Play Store, pubblica una release su GitHub e ripubblica il
  sito: `app/android.json` dice all'app che c'è una versione nuova, e l'app mostra l'avviso per scaricarla.
  Si può anche lanciare a mano: Actions → *App Android* → Run workflow (con «prova» si ha anche una
  prova su emulatore con screenshot).
- **Firma.** La chiave sta nei secrets del repository: `RW_KEYSTORE_BASE64` (il file della chiave in
  base64) e `RW_KEYSTORE_PASSWORD`. Non va mai cambiata: gli aggiornamenti si installano solo se firmati
  con la stessa chiave. Senza secrets il workflow costruisce solo una versione di prova.
- **Play Store e App Store (più avanti).** Per il Play Store si carica l'AAB (artifact
  `rheumweek-android` del workflow) con un account sviluppatore Google. Per l'App Store servono un
  account Apple Developer e la parte iOS (`npx cap add ios`, da costruire su un Mac o con GitHub
  Actions su macOS). Su iPhone, per ora, si usa dal sito con «Aggiungi alla schermata Home».

## Modificare le fonti

Tutte le fonti sono in `sources.json`:

- rivista → voce in `pubmed` con l'abbreviazione PubMed, es. `"\"J Rheumatol\"[ta]"`;
- sito di notizie → voce in `rss` con l'indirizzo del feed;
- podcast → voce in `podcasts` con `url` del feed, oppure `search` (nome su Apple Podcasts) e `author`.

Il punteggio "In evidenza" è nella funzione `rank()` di `scripts/fetch.mjs`.

## Aggiornare a mano

GitHub → Actions → "Aggiorna feed e pubblica" → Run workflow.
