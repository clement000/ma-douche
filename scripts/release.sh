#!/usr/bin/env bash
# Publie la version indiquée dans app/build.gradle.kts, une fois le code poussé.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/.*versionName = "\(.*\)"/\1/p' app/build.gradle.kts)
[ -z "$(git status --porcelain)" ] || { echo "Modifications non enregistrées." >&2; exit 1; }
git fetch -q origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "Le code n'est pas poussé." >&2; exit 1; }
scripts/build.sh
gh release create "v$version" build/ma-douche.apk --target "$(git rev-parse HEAD)" --title "Ma douche $version" --notes "${1:-Nouvelle version.}"
