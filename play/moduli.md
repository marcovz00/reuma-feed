# Risposte ai moduli di Play Console

Valgono per l'app com'è al 25 dicembre 2026. Se cambia quello che l'app raccoglie o fa, vanno aggiornate insieme a `privacy.html`.

## Account sviluppatore
- Tipo: Organizzazione (le app di salute si pubblicano solo da lì). Serve il numero D-U-N-S, con nome e indirizzo uguali a quelli del profilo pagamenti e del certificato di partita IVA.
- Nome sviluppatore: Marco Vanzanelli. Sito: https://marcovz00.github.io/reuma-feed/ (se Google chiede di verificarlo: Search Console, codice da mettere nella testata di `index.html`).
- Email e telefono dello sviluppatore si vedono su Google Play.

## Scheda e categoria
- Categoria: Notizie e riviste. Contatti: marco.vanzanelli00@gmail.com, sito qui sopra.
- Norme sulla privacy: https://marcovz00.github.io/reuma-feed/privacy.html

## Contenuti dell'app
- **Annunci:** no.
- **Accesso all'app:** limitato. Dare a Google un account di prova con accesso gratis senza scadenza (dal pannello), con email e password.
- **Pubblico:** dai 18 anni in su.
- **Classificazione (IARC):** riferimento, notizie o istruzione. Tutto «no», tranne: si possono comprare beni digitali.
- **App per la salute:** Medical → *Medical reference and education*. Non è un dispositivo medico.
- **Notizie e riviste:** è un'app di notizie; aggregatore: sì (quasi tutto viene da fonti esterne, e gli Highlights sono scritti con l'AI). Contatti: https://marcovz00.github.io/reuma-feed/about.html#contact, raggiungibile anche nell'app («About and contact»). Editore: la stessa persona dell'account; tipo: commerciale/privato. Temi: istruzione e ricerca, scienza e tecnologia, professionale.
- **App governative:** no. **Funzioni finanziarie:** nessuna.

## Sicurezza dei dati
- Raccoglie dati: sì. Li condivide: no. Cifrati in transito: sì. Account con email e password.
- Cancellazione dell'account: nell'app (Account → Delete account) e da https://marcovz00.github.io/reuma-feed/privacy.html#delete

| Dato | Obbligatorio | A cosa serve |
| --- | --- | --- |
| Email | sì | gestione dell'account |
| ID utente | sì | gestione dell'account |
| Cronologia acquisti (stato dell'abbonamento) | solo chi si abbona | funzioni dell'app |
| Interazioni con l'app | sì | analisi |
| Cronologia delle ricerche nell'app | sì | analisi |
| Altre azioni (salvati, autori e fonti seguiti) | sì | funzioni dell'app |
| ID del dispositivo (codice casuale per le notifiche; indirizzo IP per un'ora) | sì | funzioni dell'app, sicurezza |

## Abbonamento
- Prodotto `newsrheum_monthly`, piano base `monthly`, rinnovo automatico ogni mese, 1 € IVA inclusa in Italia. Nessuna prova gratuita: ci sono già gli inviti da 3 mesi.
- Dopo la prima prova d'acquisto: chiave del servizio in Cloudflare (`PLAY_SERVICE_ACCOUNT`) e spunta «L'app è su Google Play» nel pannello, vedi README.
