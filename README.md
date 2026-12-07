# NewsRheum

Prima si chiamava NewsRheum (e prima ancora Reuma Feed): i nomi tecnici (servizio `rheumweek` su Cloudflare, database,
`io.github.marcovz00.rheumweek` per Android, schema `rheumweek://`) restano quelli, così account e app installate continuano a funzionare.

App per il telefono con gli aggiornamenti più importanti in reumatologia.

- **Feed automatico (codice, senza AI).** `scripts/fetch.mjs` gira su GitHub Actions ogni 6 ore: legge le riviste da PubMed, le linee guida EULAR/ACR, le notizie e i podcast via RSS, assegna la priorità con regole fisse e scrive `data/feed.json`. Il feed tiene gli ultimi 90 giorni; quello che esce passa nei file mensili `data/feed-AAAA-MM.json` (tenuti 2 anni), che l'app carica in fondo al feed con «Mostra <mese>». Per recuperare il passato: Actions → *Aggiorna feed e pubblica* → *Run workflow* con `backfill_days` (es. 400).
- **Riepilogo settimanale (Claude).** Ogni lunedì Claude sceglie le notizie principali e scrive `data/digest.json` in inglese, seguendo `DIGEST.md`. Anche l'archivio dei Highlights (dal 2014) è stato tradotto in inglese.
- **App.** `index.html` è una web app installabile (schermata Home), funziona anche offline con l'ultimo feed scaricato. Pubblicata con GitHub Pages. Su Android c'è anche l'app vera (vedi sotto).
- **Fonti aggiunte da te.** Dal menu *Fonti* («Aggiungi una fonte») ognuno può aggiungere una rivista (cercata nel catalogo NLM; i suoi articoli degli ultimi 90 giorni arrivano da PubMed) oppure un sito o un podcast (indirizzo del sito o del feed RSS, letto passando dal Worker in `api/`, rotta `GET /api/feed`). Le scarica il dispositivo, ogni 3 ore; con l'account sono uguali su ogni dispositivo. Una fonte per tutti si aggiunge invece in `sources.json`.
- **Autori.** La pagina mostra tutti gli articoli degli autori seguiti dal più recente (da PubMed, 40 alla volta); gli ovali in alto filtrano per autore e sono ordinati secondo quanto leggi di ognuno (articoli aperti, abstract, salvati, tempo sugli articoli; i punti si dimezzano ogni 60 giorni, restano sul dispositivo). Gli autori si cercano anche per nome e cognome in qualsiasi ordine.
- **Design.** Stile "Margine": una rivista letta con la matita in mano. L'importanza è una riga a matita nel margine sinistro, in tre livelli dal punteggio di `rank()`: blu sottile (2–3), rossa sottile (4, cioè "In evidenza"), rossa spessa (5 e più). Negli Highlights c'è una tacca per notizia con lo stesso colore. Logo «R.»: la riga rossa a margine, la R di Spectral (in tracciato, così non dipende dal carattere) e il pallino blu, come l'abbreviazione di una rivista. La R viene da `fonts/spectral-latin-600.woff2`. Font in `fonts/` (Spectral e Atkinson Hyperlegible Next, licenza OFL), serviti dall'app così funzionano anche offline.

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
  **Tienine una copia fuori da GitHub** (file della chiave e password, per esempio in un gestore di
  password): i secrets di GitHub non si possono rileggere, e senza la chiave le app installate non si
  aggiornano più. Quando arriverà il Play Store, conviene attivare la firma gestita da Google (Play App Signing).
- **Chi può cambiare l'app.** Ogni modifica a `main` arriva in pochi minuti al sito e a tutte le app
  installate: l'account GitHub è la chiave di tutto. Va protetto con l'autenticazione a due fattori
  (meglio una passkey). Prima di pubblicare, `scripts/sito.mjs` controlla che gli script siano validi:
  se non lo sono il workflow si ferma e restano online sito e app di prima.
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
- **Prove.** `cd api && npm test` avvia il Worker in locale con un database vuoto e prova iscrizione,
  accesso, pannello, sincronizzazione e limiti. Su GitHub girano da sole a ogni modifica di `api/`
  (workflow *Prove del servizio account*): Cloudflare pubblica comunque, quindi se la prova fallisce
  va sistemato subito.
- **Password.** Non arriva mai al servizio: il dispositivo ne ricava una chiave (PBKDF2, 300.000
  passaggi) e il servizio ne tiene solo l'impronta con un sale. Dopo 10 tentativi sbagliati in
  15 minuti dalla stessa rete, l'accesso a quell'email da quella rete si blocca per 15 minuti; dopo 50
  da reti diverse, da ovunque. Così chi prova password a caso non può chiudere fuori il titolare.
  La funzione che ricava la chiave sta in `common.js`, condiviso da app e pannello: non va duplicata.
- **Sincronizzazione.** Ogni modifica va in una coda sul dispositivo e parte appena c'è rete, quindi
  funziona anche offline. Al primo accesso, i salvati già presenti sul dispositivo si aggiungono
  all'account. Uscendo, i dati spariscono dal dispositivo ma restano nell'account.
- **Limiti** (`api/src/index.js`). Il piano gratuito di D1 consente 100.000 righe scritte al giorno per
  tutto il servizio: la sincronizzazione ne può usare al massimo 10.000 al giorno per account e 50.000
  in tutto (variabili `QUOTA_ACCOUNT` e `QUOTA_TOTALE` del Worker), così accessi e notifiche restano in
  piedi anche se qualcuno esagera. Oltre, le modifiche restano sul dispositivo e partono più tardi.
  Al massimo 3.000 salvati per account. La lettura dei feed delle fonti aggiunte (`/api/feed`) risponde
  solo al sito e all'app, solo per indirizzi web pubblici, e al massimo 300 volte all'ora per rete.
- **Attività.** Solo per chi ha un account: aperture dell'app, sezioni, articoli aperti, abstract,
  salvati, ricerche, autori seguiti, filtri e fonti. Si spegne da Account → «Condividi l'attività»
  (accessi e cambi di password restano registrati per sicurezza). L'app può registrare solo i tipi di
  attività previsti (`EVENTI_APP`): accessi, iscrizioni e password li scrive soltanto il servizio.
- **Informativa privacy:** `privacy.html`, collegata dal modulo di iscrizione e dall'Account. Se cambia
  qualcosa nei dati raccolti, va aggiornata insieme alla data in cima.
- **Pannello sviluppatore** (`admin.html`, link anche dall'Account se sei amministratore): persone
  attive al giorno, iscrizioni, articoli più aperti e salvati, ricerche, autori seguiti, dispositivi,
  elenco degli account con la cronologia di ciascuno. Ha un **accesso suo**, con email e password, che
  dura 8 ore e vale solo nella scheda aperta (la sessione dell'app non basta). Dal pannello si possono
  aggiungere altri amministratori, sospendere o eliminare account; per dare o togliere i permessi e per
  eliminare un account si riscrive la propria password.
- **Primo amministratore.** Nessun account diventa amministratore da solo (il servizio non verifica le
  email: con un database nuovo chiunque potrebbe iscriversi per primo, anche con la tua). Se il database
  ricomincia da zero, dopo esserti iscritto dall'app scrivi in Cloudflare → D1 → `rheumweek` → Console:
  `UPDATE users SET admin = 1 WHERE email = 'la-tua-email';`
- **Password dimenticata.** Dall'app si chiede un link (si usa una volta). Con le email automatiche
  attive arriva da solo e vale 2 ore; altrimenti la richiesta compare in cima al pannello, dove
  «Crea il link» lo prepara (vale 72 ore) e «Manda per email» apre la mail già scritta.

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

## Sicurezza del sito

- **Content-Security-Policy.** `scripts/sito.mjs` (lo usa il workflow per preparare `_site/`) aggiunge a
  ogni pagina una policy: il browser esegue solo gli script del sito e si collega solo ai servizi
  elencati in `CONNETTE` (il Worker e PubMed). Se l'app deve collegarsi a un servizio nuovo, va aggiunto
  lì; un link da aprire va in `SOLO_LINK`. Lo script si ferma se trova un indirizzo che non è in nessuna
  delle due liste. Nell'app Android la policy non c'è (Capacitor aggiunge i suoi script nella pagina).
- **Pagine sullo stesso indirizzo.** Tutti i repository pubblicati come `marcovz00.github.io/<nome>`
  condividono lo stesso spazio del browser (localStorage), quindi anche il codice d'accesso
  dell'account. Altri siti meglio pubblicarli altrove, o NewsRheum su un dominio suo.
- **PubMed.** Facoltativi ma consigliati: un recapito (`NCBI_EMAIL`) e una chiave API gratuita
  dell'account NCBI (`NCBI_API_KEY`, 10 richieste al secondo invece di 3). Su GitHub: Settings →
  Secrets and variables → Actions (`NCBI_EMAIL` come variabile, `NCBI_API_KEY` come secret); su
  Cloudflare: Worker `rheumweek` → Settings → Variables and secrets (la chiave come *Secret*).

## Modificare le fonti

Tutte le fonti sono in `sources.json`:

- rivista → voce in `pubmed` con l'abbreviazione PubMed, es. `"\"J Rheumatol\"[ta]"`;
- sito di notizie → voce in `rss` con l'indirizzo del feed;
- podcast → voce in `podcasts` con `url` del feed, oppure `search` (nome su Apple Podcasts) e `author`.

Il punteggio "In evidenza" è nella funzione `rank()` di `scripts/fetch.mjs`.

## Aggiornare a mano

GitHub → Actions → "Aggiorna feed e pubblica" → Run workflow.
