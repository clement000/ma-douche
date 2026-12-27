#!/usr/bin/env bash
# Teste, compile et vérifie l'APK signé : build/ma-douche.apk
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
[ -f signing/keystore.properties ] || { echo "Clé de signature absente (signing/)." >&2; exit 1; }
node --test tests/
./gradlew -q :app:lintRelease :app:assembleRelease
apk=app/build/outputs/apk/release/app-release.apk
cert=$("$ANDROID_HOME/build-tools/35.0.0/apksigner" verify --print-certs "$apk" | sed -n 's/.*certificate SHA-256 digest: //p')
[ "$cert" = "$(cat cert-sha256.txt)" ] || { echo "La clé a changé : les mises à jour seraient refusées." >&2; exit 1; }
mkdir -p build && cp "$apk" build/ma-douche.apk
echo "build/ma-douche.apk ($(du -h build/ma-douche.apk | cut -f1))"
