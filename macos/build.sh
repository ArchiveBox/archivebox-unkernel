#!/usr/bin/env bash
set -euo pipefail
# Use the exact upstream release for host JS, guest binaries and source offers.
mkdir -p .cache/xnu
while read -r checksum path; do
    file=".cache/xnu/$path"
    mkdir -p "$(dirname "$file")"
    if [[ ! -f "$file" ]]; then
        curl -fsSL "https://xnu-metal-unkernel.lucasgelfond.online/$path" -o "$file"
    fi
    echo "$checksum  $file" | /usr/bin/shasum -a 256 -c -
done < macos/checksums.txt
src=.cache/xnu-metal-unkernel-1d83bac5
tar -xzf ".cache/xnu/source/${src##*/}.tar.gz" -C .cache
cp -R .cache/xnu/{vendor,gpu} _site/
# CPU workers need the same isolation scope as the page and the upstream
# host and web directories must remain siblings for module resolution.
mkdir -p _site/macos/web
cp -R "$src/host" .cache/xnu/{source,build,THIRD_PARTY_NOTICES.md} _site/macos/
cp -R "$src"/web/{*.mjs,lib,multiuser-prep.sh} _site/macos/web/
rm _site/macos/web/{serve,wisp-server}.mjs
cp macos/{live.js,make-disk.sh} _site/macos/
# Pin kernel, GPU and relay settings. Upstream otherwise takes arbitrary
# boot sources and environment variables from the visitor's URL.
sed 's|new URLSearchParams(location.search)|new URLSearchParams("gpu=1\&w32=0\&multiuser=1\&wisp=wss://vm.archivebox.io/runtime/wisp/")|' "$src/web/main.mjs" > _site/macos/web/main.mjs
grep -q 'wss://vm.archivebox.io' _site/macos/web/main.mjs
