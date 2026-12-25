# NewsRheum

Prima si chiamava NewsRheum (e prima ancora Reuma Feed): i nomi tecnici (servizio `rheumweek` su Cloudflare, database,
`io.github.marcovz00.rheumweek` per Android, schema `rheumweek://`) restano quelli, così account e app installate continuano a funzionare.

App per il telefono con gli aggiornamenti più importanti in reumatologia.

- **Feed automatico (codice, senza AI).** `scripts/fetch.mjs` gira su GitHub Actions ogni 6 ore: legge le riviste da PubMed, le linee guida EULAR/ACR, le notizie e i podcast via RSS, assegna la priorità con regole fisse e scrive `data/feed.json`. Il feed tiene gli ultimi 90 giorni; quello che esce passa nei file mensili `data/feed-AAAA-MM.json` (tenuti 2 anni), che l'app carica in fondo al feed con «Mostra <mese>». Per recuperare il passato: Actions → *Aggiorna feed e pubblica* → *Run workflow* con `backfill_days` (es. 400).
- **Riepilogo settimanale (Claude).** Ogni lunedì Claude sceglie le notizie principali e scrive `data/digest.json` in inglese, seguendo `DIGEST.md`. Anche l'archivio dei Highlights (dal 2014) è stato tradotto in inglese.
- **App.** `index.html` è una web app installabile (schermata Home), funziona anche offline con l'ultimo feed scaricato. Pubblicata con GitHub Pages. Su Android c'è anche l'app vera (vedi sotto).
- **Lingua.** Dal 19 dicembre 2026 l'app è in inglese: interfaccia, messaggi del servizio, notifiche, email, `scarica.html` e `privacy.html`. Restano in italiano il pannello sviluppatore (`admin.html`), i nomi interni nei dati (gruppi delle fonti, tag, `kind`: l'app li traduce solo quando li mostra) e i nomi delle categorie di notifica nelle impostazioni di Android (in `Controllo.java`, cambiano solo con un APK nuovo). Nella ricerca del feed si possono ancora usare parole italiane (dizionario `SYN`).
- **Fonti aggiunte da te.** Dal menu *Fonti* («Aggiungi una fonte») ognuno può aggiungere una rivista (cercata nel catalogo NLM; i suoi articoli degli ultimi 90 giorni arrivano da PubMed) oppure un sito o un podcast (indirizzo del sito o del feed RSS, letto passando dal Worker in `api/`, rotta `GET /api/feed`). Le scarica il dispositivo, ogni 3 ore; con l'account sono uguali su ogni dispositivo. Una fonte per tutti si aggiunge invece in `sources.json`.
- **Autori.** La pagina mostra tutti gli articoli degli autori seguiti dal più recente (da PubMed, 40 alla volta); gli ovali in alto filtrano per autore e sono ordinati secondo quanto leggi di ognuno (articoli aperti, abstract, salvati, tempo sugli articoli; i punti si dimezzano ogni 60 giorni, restano sul dispositivo). Gli autori si cercano anche per nome e cognome in qualsiasi ordine. Gli omonimi si distinguono con un profilo per ogni autore seguito (nome proprio completo, ORCID, parole dell'affiliazione di chi segui e degli omonimi): nasce quando lo scegli tra le persone trovate, quando nella sua pagina indichi quale segui tra più persone con lo stesso nome, e con «È un omonimo» su un articolo. La stessa regola filtra le notifiche (`api/src/notifiche.js`).
- **Segnalibro.** Highlights, Feed (uno per ogni filtro) e Autori (tutti insieme e uno per autore) ricordano dove hai smesso di scorrere, anche a app chiusa: nella lista resta la riga «You left off here» e il pulsante «Where you left off» ci riporta, caricando i mesi precedenti o riaprendo la settimana dell'archivio se serve. Il punto è l'articolo, non i pixel, quindi gli articoli nuovi in cima non lo spostano. Resta sul dispositivo (`rf_marks`); le regole sono nel commento sopra `BM` in `index.html`. Quando l'app si ridisegna in sottofondo, `steady()` tiene fermo il punto che stai leggendo e le settimane aperte dell'archivio restano aperte.
- **PDF.** Accanto a «PubMed» compare «PDF» quando l'articolo ha un PDF libero (Feed, Autori, ricerche, Salvati). Lo chiede il dispositivo, solo per gli articoli che arrivano sullo schermo: prima Unpaywall (dal DOI) per il PDF sul sito della rivista, poi Europe PMC (`HAS_PDF`, copia in PubMed Central), infine altri archivi. Per A&R, ARD, EULAR Rheumatology Open e Lancet, se l'articolo è libero ma Unpaywall non ha l'indirizzo del PDF, lo ricava `pdfGuess()`. Le risposte restano in `rf_pdf`; un «non c'è» si ricontrolla dopo 2 giorni, una copia fuori dalla rivista dopo 14. Le bozze (submittedVersion) non contano.
- **Design.** Stile "Margine": una rivista letta con la matita in mano. L'importanza è una riga a matita nel margine sinistro, in tre livelli dal punteggio di `rank()`: blu sottile (2–3), rossa sottile (4), rossa spessa (5 e più); il filtro "Highlights" del feed (prima «In evidenza», poi «Notable») mostra tutti gli articoli con una riga, blu o rossa. Un articolo scelto per gli Highlights ha invece, in tutte le sezioni, il livello deciso nel riepilogo (`level`, dallo studio originale): `scripts/fetch.mjs` lo scrive nel feed come `hl`. Negli Highlights c'è una tacca per notizia con lo stesso colore. Logo «R.»: la riga rossa a margine, la R di Spectral (in tracciato, così non dipende dal carattere) e il pallino blu, come l'abbreviazione di una rivista. La R viene da `fonts/spectral-latin-600.woff2`. Font in `fonts/` (Spectral e Atkinson Hyperlegible Next, licenza OFL), serviti dall'app così funzionano anche offline.

## App per Android

NewsRheum è anche un'app vera per Android, nella cartella `app/` (Capacitor 8). Si scarica da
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

## Notifiche

Due avvisi, **accesi di default** su ogni dispositivo e senza account: **i nuovi Highlights del lunedì** e
**gli articoli nuovi degli autori seguiti**. Il permesso del sistema si chiede da sé una volta (nell'app
Android poco dopo l'apertura, nel browser al primo tocco). Si spengono, e si sceglie di quali autori
ricevere gli avvisi, dal menu **Account → Notifiche** (c'è anche senza account, sotto il modulo di
accesso). Toccando la notifica l'app si apre sulla sezione giusta.

- **Servizio** (`api/src/notifiche.js`, nello stesso Worker): il cron gira ogni 15 minuti. Il lunedì
  (7–22, ora di Roma) vede se `data/digest.json` è nuovo e mette in coda l'avviso; ogni mattina (8–21)
  cerca su PubMed gli articoli nuovi di ogni autore seguito (una ricerca al giorno per autore, condivisa
  da tutti) e manda una notifica per dispositivo. Il primo controllo fa solo da punto di partenza.
- **Browser e app web**: Web Push standard (chiavi VAPID create dal Worker e tenute in D1, contenuto
  cifrato), ricevuto da `sw.js`. Su iPhone e iPad funziona solo con NewsRheum aggiunta alla schermata Home.
- **App Android**: niente Firebase. Il plugin nativo `Notifiche` (`NotifichePlugin.java`) chiede il
  permesso; `Controllo.java` (JobScheduler, circa ogni ora, solo con la rete) chiede al Worker le
  notifiche in coda (`GET /api/notify/pending`) e le mostra. Serve l'APK con il plugin: con un APK più
  vecchio il menu Notifiche dice di aggiornare l'app.
- **Dispositivi**: ognuno ha un codice casuale; spegnendo tutto si cancella dal servizio. Il pannello
  sviluppatore mostra quanti dispositivi hanno le notifiche accese.

## Account e pannello sviluppatore

Chi vuole può creare un account (email e password) dal pulsante in alto a destra: salvati, autori
seguiti, fonti scelte, filtro del feed e articoli letti diventano uguali su ogni telefono e computer.
Senza account l'app funziona come prima, con i dati solo sul dispositivo.

- **Servizio.** Cartella `api/`: un Cloudflare Worker (`rheumweek`, all'indirizzo
  `rheumweek.marco-vanzanelli00.workers.dev`) con un database D1 (`rheumweek`, solo Unione Europea).
  Si pubblica da solo su Cloudflare (Workers Builds) quando cambia la cartella `api/` su `main`.
  Le tabelle si creano da sole alla prima richiesta; ogni notte si puliscono sessioni scadute e
  attività più vecchia di due anni.
- **Password.** Non arriva mai al servizio: il dispositivo ne ricava una chiave (PBKDF2, 300.000
  passaggi) e il servizio ne tiene solo l'impronta con un sale. Dopo 10 tentativi sbagliati in
  15 minuti l'accesso a quell'email si blocca per 15 minuti.
- **Sincronizzazione.** Ogni modifica va in una coda sul dispositivo e parte appena c'è rete, quindi
  funziona anche offline. Al primo accesso, i salvati già presenti sul dispositivo si aggiungono
  all'account. Uscendo, i dati spariscono dal dispositivo ma restano nell'account.
- **Attività.** Solo per chi ha un account: aperture dell'app, sezioni, articoli aperti, abstract,
  salvati, ricerche, autori seguiti, filtri e fonti. Si spegne da Account → «Condividi l'attività»
  (accessi e cambi di password restano registrati per sicurezza).
- **Informativa privacy:** `privacy.html`, collegata dal modulo di iscrizione e dall'Account. Se cambia
  qualcosa nei dati raccolti, va aggiornata insieme alla data in cima.
- **Pannello sviluppatore** (`admin.html`, link anche dall'Account se sei amministratore): persone
  attive al giorno, iscrizioni, articoli più aperti e salvati, ricerche, autori seguiti, dispositivi,
  elenco degli account con la cronologia di ciascuno. Il **primo account creato è l'amministratore**;
  dal pannello se ne possono aggiungere altri, sospendere o eliminare account.
- **Password dimenticata.** Dall'app si chiede un link (vale 72 ore, una volta). Con le email
  automatiche attive arriva da solo; altrimenti la richiesta compare in cima al pannello, dove
  «Crea il link» lo prepara e «Manda per email» apre la mail già scritta.

### Attivare le email automatiche (Resend)

Il codice è già pronto: password nuova mandata da sola ed email di benvenuto. Si accende così:

1. Scegli il dominio da cui partono le email (per esempio `newsrheum.com`).
2. Crea un account gratuito su [resend.com](https://resend.com) (3.000 email al mese, 100 al giorno),
   aggiungi il dominio in **Domains** e inserisci i record DNS che Resend indica (se il dominio è su
   Cloudflare, Resend può aggiungerli da solo).
3. In Resend crea una chiave in **API Keys** con permesso «Sending access».
4. Su Cloudflare: Workers → `rheumweek` → Settings → Variables and secrets → **Add**:
   - `RESEND_API_KEY`, tipo *Secret*, con la chiave di Resend;
   - `MAIL_FROM`, tipo *Text*, per esempio `NewsRheum <noreply@newsrheum.com>`;
   - facoltativo `MAIL_REPLY_TO`, l'indirizzo dove arrivano le risposte.
5. Fatto: dal pannello sviluppatore i link per la password partono da soli e lo dice accanto a ogni
  richiesta. Senza queste impostazioni tutto funziona come prima, a mano.

## Modificare le fonti

Tutte le fonti sono in `sources.json`:

- rivista → voce in `pubmed` con l'abbreviazione PubMed, es. `"\"J Rheumatol\"[ta]"`;
- sito di notizie → voce in `rss` con l'indirizzo del feed;
- podcast → voce in `podcasts` con `url` del feed, oppure `search` (nome su Apple Podcasts) e `author`.

Il punteggio "In evidenza" è nella funzione `rank()` di `scripts/fetch.mjs`.

## Aggiornare a mano

GitHub → Actions → "Aggiorna feed e pubblica" → Run workflow.
