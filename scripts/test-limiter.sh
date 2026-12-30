#!/bin/sh
# Ses yükselticinin sınırlayıcısını Android'siz dener. Kotlin derleyicisi Android Studio'dan gelir.
set -e
cd "$(dirname "$0")/../mobile"
STUDIO="${ANDROID_STUDIO:-/Applications/Android Studio.app}/Contents"
export JAVA_HOME="${JAVA_HOME:-$STUDIO/jbr/Contents/Home}"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
sh "$STUDIO/plugins/Kotlin/kotlinc/bin/kotlinc" -nowarn -include-runtime -d "$OUT/t.jar" \
  node_modules/react-native-track-player/android/src/main/java/com/doublesymmetry/kotlinaudio/boost/BoostLimiter.kt \
  test/native/BoostLimiterTest.kt
"$JAVA_HOME/bin/java" -jar "$OUT/t.jar"
