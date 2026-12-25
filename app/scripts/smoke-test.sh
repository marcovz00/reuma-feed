#!/usr/bin/env bash
# Prova dell'app su emulatore (GitHub Actions): installa, apre, fa screenshot e salva il log.
#   bash app/scripts/smoke-test.sh <apk> <cartella screenshot>
set -u
APK="$1"; OUT="$2"; PKG=io.github.marcovz00.newsrheum
ACT="$PKG/io.github.marcovz00.rheumweek.MainActivity"   # il codice Java ha ancora il nome di prima
mkdir -p "$OUT"
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }
for i in $(seq 1 30); do adb shell ping -c 1 -W 2 marcovz00.github.io >/dev/null 2>&1 && break; sleep 3; done
adb shell ping -c 1 -W 2 marcovz00.github.io > "$OUT/rete.txt" 2>&1 || echo "rete assente" >> "$OUT/rete.txt"
adb install -r "$APK" || exit 1
adb logcat -c
# senza account si vede la schermata di accesso (l'assaggio degli Highlights arriva dal servizio)
adb shell am start -W -n "$ACT"
sleep 16
shot 1-ingresso
# link d'invito aperto nell'app: con un codice inventato il foglio dice che l'invito non esiste
adb shell am start -W -a android.intent.action.VIEW -d "'rheumweek://invito?c=PRVA234567'"
sleep 8
shot 2-invito
# tasto Indietro: prima chiude il foglio, poi manda l'app in secondo piano
adb shell input keyevent 4
sleep 3
shot 3-foglio-chiuso
adb shell cmd uimode night yes
sleep 6
shot 4-scuro
adb shell cmd uimode night no
sleep 3
adb shell input keyevent 4
sleep 3
shot 5-indietro
adb shell am force-stop "$PKG"
adb shell am start -W -n "$ACT"
sleep 25
shot 6-riapertura
adb logcat -d > "$OUT/logcat-completo.txt"
grep -E "Capacitor|LiveUpdate|chromium|AndroidRuntime|RW\]|Notifiche|Billing" "$OUT/logcat-completo.txt" > "$OUT/logcat.txt" || true
adb shell dumpsys package "$PKG" | grep -E "versionCode|versionName|BILLING" > "$OUT/versione.txt" || true
exit 0
