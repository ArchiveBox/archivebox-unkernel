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
cp -R "$src/host" .cache/xnu/{vendor,gpu} _site/
cp -R .cache/xnu/{source,build,THIRD_PARTY_NOTICES.md} "$src"/web/{*.mjs,lib,multiuser-prep.sh} _site/macos/
rm _site/macos/{serve,wisp-server}.mjs
cp macos/{live.js,make-disk.sh} _site/macos/
# Pin kernel, GPU and relay settings. Upstream otherwise takes arbitrary
# boot sources and environment variables from the visitor's URL.
sed 's|new URLSearchParams(location.search)|new URLSearchParams("gpu=1\&w32=0\&multiuser=1\&wisp=wss://vm.archivebox.io/runtime/wisp/")|' "$src/web/main.mjs" > _site/macos/main.mjs
grep -q 'wss://vm.archivebox.io' _site/macos/main.mjs
