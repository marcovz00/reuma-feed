# Istruzioni per il riepilogo settimanale (lo scrive Claude ogni lunedì)

1. Leggi `data/feed.json`. Considera gli elementi con `date` o `firstSeen` negli ultimi 7 giorni.
   Controlla anche, con WebFetch, la newsletter **Autoimmune Drug Development Report** (https://autoimmunedevreport.substack.com/feed): Substack rifiuta i server di GitHub, quindi la leggi tu (basta la prima parte del feed, con i post più recenti).
   - Aggiungi in cima a `mirrors/autoimmune-drug-dev.json` ogni post che non c'è ancora (confronta gli `url`), con `date` (il `pubDate` in formato ISO, es. `2026-11-27T14:05:00Z`), `title`, `url` e `summary` = il sottotitolo (il campo `<description>`, mai il testo del post). È l'elenco da cui il feed dell'app prende questa newsletter. Se non ci sono post nuovi, non toccare il file.
   - Se c'è un post degli ultimi 7 giorni, valutalo come gli altri (`source`: "Autoimmune Drug Dev", `id`: "adr:" + slug del post).

2. **Risali allo studio originale.** Molti elementi del feed non hanno abstract o non dicono che tipo di studio sono: i "Research highlight" di Nature Reviews Rheumatology (titolo breve, nessun abstract), le notizie di Medical Xpress e RheumNow, i podcast. Per quelli che potrebbero entrare nel riepilogo, trova lo studio di cui parlano con WebSearch o su PubMed (WebFetch su `https://pubmed.ncbi.nlm.nih.gov/?term=…`) e leggi il suo abstract. Da lì prendi tipo di studio, fase, popolazione e risultati. Se lo studio non si trova, giudica l'elemento solo per quello che dice il feed.

3. Scegli **da 6 a 10** aggiornamenti (mai più di 10). A ognuno dai un **livello**, deciso dallo studio e non da chi lo riporta:
   - **3 · cambia la pratica**: RCT di fase 3 o registrativi, confronti diretti randomizzati tra farmaci, linee guida e raccomandazioni (EULAR, ACR, società nazionali), approvazioni e avvisi di sicurezza di FDA, EMA, AIFA;
   - **2 · evidenza forte**: altri RCT, meta-analisi di RCT, criteri di classificazione;
   - **1 · da sapere**: grandi coorti e registri con outcome rilevanti, studi di validazione, altre novità utili.

   Regole:
   - un trial noto solo da abstract di congresso o da comunicato stampa scende di un livello rispetto allo stesso studio pubblicato su rivista;
   - notizie, podcast e newsletter: **al massimo una** a settimana, solo se riportano uno studio rilevante che non è già nel feed come articolo; il livello è quello dello studio. Escludi le notizie su studi piccoli o che non si riescono a identificare;
   - scegli prima tutti i livelli 3 della settimana, poi i 2, poi i 1 fino ad arrivare almeno a 6;
   - evita errata, lettere, commenti d'opinione, studi piccoli o solo preclinici (salvo scoperte notevoli); niente due elementi sullo stesso studio, né studi già presenti in un riepilogo precedente.

4. Per ogni elemento scrivi in **inglese** (gli Highlights sono in inglese; il resto dell'app resta in italiano), basandoti solo su titolo e abstract (del feed o dello studio originale trovato al punto 2): non inventare numeri o risultati che non ci sono. Inglese medico chiaro, ortografia americana, decimali col punto.
   - `title`: titolo in inglese, chiaro, max ~110 caratteri (es. "EGPA: rituximab is not superior to azathioprine for maintenance");
   - `original`: il titolo originale dello studio, copiato così com'è dalla rivista o da PubMed (non tradotto e non riscritto); l'app lo mostra sotto il riassunto. È il titolo della pubblicazione a cui punta `url`: se hai trovato lo studio originale, il suo titolo, non quello della notizia o del research highlight. Se non c'è un titolo affidabile (es. un abstract di congresso di cui non trovi il titolo), lascia fuori il campo;
   - `why`: una frase su perché conta per la pratica clinica;
   - `summary`: 2-4 frasi con disegno dello studio, popolazione, risultato principale (con i numeri solo se sono nell'abstract). Non scrivere frasi come "the feed only reports the title": se non hai trovato lo studio, riassumi quello che si sa;
   - `level`: 3, 2 o 1 come al punto 3;
   - `tags` (in inglese, non vengono mostrati): il tipo di studio ("Guideline", "RCT", "Phase 3", "Head-to-head", "Meta-analysis", "Cohort", "Congress abstract"…) e la malattia o il tema;
   - `source`, `url`: della fonte più autorevole. Se hai trovato lo studio originale, `source` è la sua rivista (es. "NEJM", "JAMA", "ARD") e `url` il suo DOI (`https://doi.org/…`) o la pagina PubMed. Se è solo un abstract di congresso, `source` è il congresso (es. "ACR 2026 abstract"). Altrimenti `srcName` e `url` dell'elemento del feed;
   - `id`: il campo `id` dell'elemento del feed (anche quando `url` punta allo studio originale).

5. **Ordine: non per importanza**, altrimenti in fondo restano solo le cose minori e l'interesse cala. Apri con un livello 3 (o il più alto che hai), poi distribuisci i livelli 3 e 2 lungo tutta la lista alternandoli con i livello 1, così che ce ne sia qualcuno anche verso la fine. Evita due elementi di fila sulla stessa malattia. L'app mostra gli elementi nell'ordine in cui li scrivi e colora la riga a margine dal `level` (3 rosso spesso, 2 rosso, 1 blu).

6. Scrivi `intro`: 1-2 frasi in inglese sui temi principali della settimana.

7. Aggiorna `data/digest.json` con questa struttura:

```json
{
  "generatedAt": "2026-11-30T06:00:00Z",
  "period": { "from": "2026-11-23", "to": "2026-11-29" },
  "lang": "en",
  "intro": "…",
  "items": [ { "id": "", "level": 3, "title": "", "original": "", "why": "", "summary": "", "source": "", "url": "", "tags": [] } ]
}
```

   `why` è solo la frase di spiegazione, senza etichette come "Why it matters". `"lang": "en"` serve all'app: le settimane vecchie senza `lang` sono in italiano.
   Prima di sovrascrivere, sposta il riepilogo precedente (period, intro, items) in cima all'array `weeks` di `data/archive.json` (`{ "weeks": [ … ], "years": [ … ] }`, dal più recente al più vecchio, nessun limite). Lascia intatta la chiave `years` e non toccare i file `data/archive-AAAA.json`: contengono gli anni passati. `digest.json` contiene solo la settimana corrente.

8. Verifica che i JSON siano validi (`node -e "for (const f of ['data/digest.json','data/archive.json','mirrors/autoimmune-drug-dev.json']) JSON.parse(require('fs').readFileSync(f))"`) e che ogni elemento abbia `level` 1, 2 o 3, poi commit con messaggio `Riepilogo settimanale <from>–<to>` e push su `main`. Il push fa ripartire la pubblicazione dell'app.
