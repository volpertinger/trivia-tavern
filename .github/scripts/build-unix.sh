#!/usr/bin/env bash
set -euo pipefail

os=$1
arch=$2
platform=$3
version="v$(cat .node-version)"
archive="node-$version-$os-$arch.tar.gz"
distribution="https://nodejs.org/dist/$version"
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT

curl --fail --silent --show-error --location --retry 3 "$distribution/$archive" -o "$temporary/$archive"
curl --fail --silent --show-error --location --retry 3 "$distribution/SHASUMS256.txt" -o "$temporary/SHASUMS256.txt"
(
  cd "$temporary"
  awk -v archive="$archive" '$2 == archive { print; found = 1 } END { if (!found) exit 1 }' SHASUMS256.txt > checksum
  shasum -a 256 -c checksum
  tar -xzf "$archive"
)

package="$temporary/TriviaTavern"
mkdir -p "$package/runtime" dist
cp -R core games question-bank studio server.js settings.json README.md "$package/"
cp "$temporary/node-$version-$os-$arch/bin/node" "$temporary/node-$version-$os-$arch/LICENSE" "$package/runtime/"
cat > "$package/trivia-tavern" <<'LAUNCHER'
#!/bin/sh
set -eu
directory=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
if [ "${1:-}" = "--studio" ]; then
  shift
  exec "$directory/runtime/node" "$directory/studio/server.cjs" "$@"
fi
exec "$directory/runtime/node" "$directory/server.js" "$@"
LAUNCHER
chmod +x "$package/trivia-tavern"
printf '%s\n' "$APP_VERSION" > "$package/VERSION"
tar -czf "dist/TriviaTavern-$platform-$arch.tar.gz" -C "$temporary" TriviaTavern
