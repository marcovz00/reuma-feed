#!/usr/bin/env bash
# Prova dell'app su emulatore (GitHub Actions): installa, apre, fa screenshot e salva il log.
#   bash app/scripts/smoke-test.sh <apk> <cartella screenshot>
set -u
APK="$1"; OUT="$2"; PKG=io.github.marcovz00.rheumweek
mkdir -p "$OUT"
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
# tocca un elemento dello schermo trovato con uiautomator: tap ntext "testo" | tap id risorsa
tap() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb pull /sdcard/ui.xml "$OUT/ui.xml" >/dev/null 2>&1 || return 1
  local xy
  xy=$(python3 - "$OUT/ui.xml" "$1" "$2" <<'PY'
import re, sys, xml.etree.ElementTree as ET
f, how, what = sys.argv[1:4]
for n in ET.parse(f).iter('node'):
    v = n.get('resource-id', '') if how == 'id' else n.get('text', '') + ' ' + n.get('content-desc', '')
    if (v == what) if how == 'id' else (what in v):
        x1, y1, x2, y2 = map(int, re.findall(r'\d+', n.get('bounds')))
        print((x1 + x2) // 2, (y1 + y2) // 2)
        break
PY
)
  [ -n "$xy" ] || { echo "non trovato: $2" >> "$OUT/tocchi.txt"; return 1; }
  echo "tocco $2 a $xy" >> "$OUT/tocchi.txt"
  adb shell input tap $xy
}
# interruttore acceso di NewsRheum (pillola blu scura) cercato nello schermo, il primo dall'alto: i contenuti
# della WebView non compaiono in uiautomator
tapon() {
  local xy
  xy=$(adb exec-out screencap | python3 -c '
import struct, sys
d = sys.stdin.buffer.read(); w, h = struct.unpack("<II", d[:8]); off = len(d) - w * h * 4
blu = (30, 42, 74); righe = []
for y in range(int(h * .12), int(h * .95)):
    xs = [x for x in range(int(w * .6), w) if all(abs(d[off + (y * w + x) * 4 + k] - blu[k]) <= 8 for k in range(3))]
    if len(xs) >= w * .03 and max(xs) - min(xs) < w * .2: righe.append((y, min(xs), max(xs)))
gruppi = []
for r in righe:
    if gruppi and r[0] - gruppi[-1][-1][0] <= 2: gruppi[-1].append(r)
    else: gruppi.append([r])
for g in gruppi:
    if len(g) >= h * .015:
        print((min(r[1] for r in g) + max(r[2] for r in g)) // 2, (g[0][0] + g[-1][0]) // 2); break
')
  [ -n "$xy" ] || { echo "interruttore acceso non trovato" >> "$OUT/tocchi.txt"; return 1; }
  echo "tocco interruttore acceso a $xy" >> "$OUT/tocchi.txt"
  adb shell input tap $xy
}

for i in $(seq 1 30); do adb shell ping -c 1 -W 2 marcovz00.github.io >/dev/null 2>&1 && break; sleep 3; done
adb shell ping -c 1 -W 2 marcovz00.github.io > "$OUT/rete.txt" 2>&1 || echo "rete assente" >> "$OUT/rete.txt"
adb install -r "$APK" || exit 1
adb logcat -c
adb shell am start -W -n "$PKG/.MainActivity"
sleep 14
shot 1a-permesso   # notifiche accese di default: Android chiede il permesso poco dopo l'apertura
tap id com.android.permissioncontroller:id/permission_allow_button
sleep 16
shot 1-avvio
# scheda Feed: scorrimento verso sinistra
read W H < <(adb shell wm size | grep -o '[0-9]*x[0-9]*' | tail -1 | tr x ' ')
adb shell input swipe $((W*85/100)) $((H/2)) $((W*10/100)) $((H/2)) 250
sleep 4
shot 2-feed
# tema scuro
adb shell cmd uimode night yes
sleep 6
shot 3-scuro
adb shell cmd uimode night no
sleep 3
# tasto Indietro: l'app va in secondo piano
adb shell input keyevent 4
sleep 3
shot 4-indietro
# link dal sito per portare i dati nell'app (un salvato e un autore di prova)
D=$(python3 -c 'import gzip,json,base64;d={"saved":{"prova1":{"id":"prova1","title":"Articolo di prova portato dal sito","source":"Prova","date":"2026-11-30","kind":"rivista"}},"authors":[{"kind":"name","label":"Rossi M"}],"read":[]};print(base64.urlsafe_b64encode(gzip.compress(json.dumps(d).encode())).decode().rstrip("="))')
adb shell am start -W -a android.intent.action.VIEW -d "'rheumweek://importa?d=$D'"
sleep 8
shot 5-importa
# notifiche: tocco su una notifica (rheumweek://apri), interruttore degli autori, permesso di Android 13+,
# conferma «Notifiche attive» dal servizio, controllo periodico, poi tutto spento (l'iscrizione di prova si cancella)
# notifiche: la conferma «Notifiche attive» arrivata dopo il permesso, tocco sulla notifica, apertura di una
# sezione (rheumweek://apri), menu Account → Notifiche, controllo periodico; poi tutto spento dal menu
# (il servizio cancella il dispositivo di prova)
adb shell dumpsys notification --noredact | grep -A12 "pkg=$PKG" > "$OUT/notifiche.txt" || true
adb shell cmd statusbar expand-notifications; sleep 3
shot 6a-notifica
tap ntext "Notifiche attive" && sleep 6
shot 6b-dalla-notifica
adb shell am start -W -a android.intent.action.VIEW -d "'rheumweek://apri?tab=authors&n=1'"
sleep 5
shot 6c-apri-autori
adb shell am start -W -a android.intent.action.VIEW -d "'rheumweek://apri?menu=ntf&n=2'"
sleep 5
shot 6d-menu-notifiche
adb shell dumpsys jobscheduler | grep -B2 -A8 "$PKG/.Controllo" > "$OUT/controllo.txt" || true
adb shell cmd jobscheduler run -f "$PKG" 7207; sleep 8   # un giro del controllo periodico
tapon && sleep 4   # Highlights spenti
tapon && sleep 8   # autori spenti: niente più notifiche, il servizio cancella il dispositivo
shot 6e-spento
echo "--- dopo lo spegnimento" >> "$OUT/controllo.txt"
adb shell dumpsys jobscheduler | grep "$PKG/.Controllo" | grep -c "JobStatus\|JOB #" >> "$OUT/controllo.txt" || true
adb shell am force-stop "$PKG"
adb shell am start -W -n "$PKG/.MainActivity"
sleep 25
shot 7-riapertura
adb logcat -d > "$OUT/logcat-completo.txt"
grep -E "Capacitor|LiveUpdate|chromium|AndroidRuntime|RW\]|Notifiche" "$OUT/logcat-completo.txt" > "$OUT/logcat.txt" || true
adb shell dumpsys package "$PKG" | grep -E "versionCode|versionName" > "$OUT/versione.txt" || true
exit 0
