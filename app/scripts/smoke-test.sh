#!/usr/bin/env bash
# Prova dell'app su emulatore (GitHub Actions): installa, apre, fa screenshot e salva il log.
#   bash app/scripts/smoke-test.sh <apk> <cartella screenshot>
set -u
APK="$1"; OUT="$2"; PKG=io.github.marcovz00.rheumweek
mkdir -p "$OUT"
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }

# aspetta che l'emulatore sia in rete (a volte il Wi-Fi simulato parte senza internet)
for i in $(seq 1 30); do adb shell ping -c 1 -W 2 marcovz00.github.io >/dev/null 2>&1 && break; sleep 3; done
adb shell ping -c 1 -W 2 marcovz00.github.io > "$OUT/rete.txt" 2>&1 || echo "rete assente" >> "$OUT/rete.txt"
adb install -r "$APK" || exit 1
adb logcat -c
adb shell am start -W -n "$PKG/.MainActivity"
sleep 30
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
# riapertura (applica un eventuale aggiornamento dell'interfaccia già scaricato)
adb shell am force-stop "$PKG"
adb shell am start -W -n "$PKG/.MainActivity"
sleep 25
shot 6-riapertura
adb logcat -d > "$OUT/logcat-completo.txt"
grep -E "Capacitor|LiveUpdate|chromium|AndroidRuntime|RW\]" "$OUT/logcat-completo.txt" > "$OUT/logcat.txt" || true
adb shell dumpsys package "$PKG" | grep -E "versionCode|versionName" > "$OUT/versione.txt" || true
exit 0
