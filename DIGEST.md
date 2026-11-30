# Istruzioni per il riepilogo settimanale (lo scrive Claude ogni lunedì)

1. Leggi `data/feed.json`. Considera gli elementi con `date` o `firstSeen` negli ultimi 7 giorni.
   Controlla anche, con WebFetch, la newsletter **Autoimmune Drug Development Report** (https://autoimmunedevreport.substack.com/feed): Substack rifiuta i server di GitHub, quindi la leggi tu (basta la prima parte del feed, con i post più recenti).
   - Aggiungi in cima a `mirrors/autoimmune-drug-dev.json` ogni post che non c'è ancora (confronta gli `url`), con `date` (il `pubDate` in formato ISO, es. `2026-11-27T14:05:00Z`), `title`, `url` e `summary` = il sottotitolo (il campo `<description>`, mai il testo del post). È l'elenco da cui il feed dell'app prende questa newsletter. Se non ci sono post nuovi, non toccare il file.
   - Se c'è un post degli ultimi 7 giorni, valutalo come gli altri (`source`: "Autoimmune Drug Dev", `id`: "adr:" + slug del post).
2. Scegli **da 6 a 10** aggiornamenti davvero importanti per la reumatologia clinica. Priorità:
   - linee guida e raccomandazioni (EULAR, ACR, società nazionali), criteri di classificazione;
   - trial randomizzati di fase 3 e studi che possono cambiare la pratica;
   - nuovi farmaci, nuove indicazioni, avvisi di sicurezza (EMA, AIFA, FDA);
   - meta-analisi solide, grandi coorti su outcome rilevanti;
   - al massimo 1-2 podcast o notizie, solo se aggiungono qualcosa.
   Evita: errata, lettere, commenti, studi piccoli o solo preclinici (salvo scoperte notevoli). Non scegliere due elementi sullo stesso studio, né elementi (stesso `id`) già presenti nel riepilogo precedente.
3. Per ogni elemento scrivi in **italiano**, basandoti solo su titolo e abstract presenti nel feed (non inventare numeri o risultati che non ci sono):
   - `title`: titolo in italiano, chiaro, max ~110 caratteri;
   - `why`: una frase su perché conta per la pratica clinica;
   - `summary`: 2-4 frasi con disegno dello studio, popolazione, risultato principale (con i numeri solo se sono nell'abstract);
   - `source`: il campo `srcName` dell'elemento; `url`: il campo `url`; `id`: il campo `id`; `tags`: i suoi `tags` (tradotti se serve, es. "Linea guida", "RCT", "Fase 3", "Meta-analisi");
   - `original`: il titolo originale in inglese.
4. Scrivi `intro`: 1-2 frasi in italiano sui temi principali della settimana.
5. Aggiorna `data/digest.json` con questa struttura:

```json
{
  "generatedAt": "2026-11-30T06:00:00Z",
  "period": { "from": "2026-11-23", "to": "2026-11-29" },
  "intro": "…",
  "items": [ { "id": "", "title": "", "why": "", "summary": "", "source": "", "url": "", "tags": [], "original": "" } ]
}
```

   `why` è solo la frase di spiegazione, senza etichette come "Perché conta".
   Prima di sovrascrivere, sposta il riepilogo precedente (period, intro, items) in cima all'array `weeks` di `data/archive.json` (`{ "weeks": [ … ], "years": [ … ] }`, dal più recente al più vecchio, nessun limite). Lascia intatta la chiave `years` e non toccare i file `data/archive-AAAA.json`: contengono gli anni passati. `digest.json` contiene solo la settimana corrente.
6. Verifica che i JSON siano validi (`node -e "for (const f of ['data/digest.json','data/archive.json','mirrors/autoimmune-drug-dev.json']) JSON.parse(require('fs').readFileSync(f))"`), poi commit con messaggio `Riepilogo settimanale <from>–<to>` e push su `main`. Il push fa ripartire la pubblicazione dell'app.
