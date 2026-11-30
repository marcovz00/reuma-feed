#!/usr/bin/env bash
# Prova dell'app su emulatore (GitHub Actions): installa, apre, fa screenshot e salva il log.
#   bash app/scripts/smoke-test.sh <apk> <cartella screenshot>
set -u
APK="$1"; OUT="$2"; PKG=io.github.marcovz00.rheumweek
mkdir -p "$OUT"
shot() { adb exec-out screencap -p > "$OUT/$1.png"; }

adb install -r "$APK" || exit 1
adb logcat -c
adb shell am start -W -n "$PKG/.MainActivity"
sleep 30
shot 1-avvio
# scheda Feed: scorrimento verso sinistra
adb shell input swipe 900 1400 150 1400 300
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
# riapertura (applica un eventuale aggiornamento dell'interfaccia già scaricato)
adb shell am force-stop "$PKG"
adb shell am start -W -n "$PKG/.MainActivity"
sleep 25
shot 5-riapertura
adb logcat -d > "$OUT/logcat-completo.txt"
grep -E "Capacitor|LiveUpdate|chromium|AndroidRuntime|RW\]" "$OUT/logcat-completo.txt" > "$OUT/logcat.txt" || true
adb shell dumpsys package "$PKG" | grep -E "versionCode|versionName" > "$OUT/versione.txt" || true
exit 0
