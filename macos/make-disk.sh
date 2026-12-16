#!/bin/bash
# Run with bash on an Apple silicon Mac. The output contains your local macOS.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export XNU_WASM_SITE=xnu-metal-unkernel.lucasgelfond.online
export XNU_WASM_OUT="${XNU_WASM_OUT:-$HOME/Desktop/ArchiveBox macOS.dmg}"
[[ "$(uname -m)" = arm64 && -d /Applications/ArchiveBox.app ]] || { echo 'Install ArchiveBox on an Apple silicon Mac first.' >&2; exit 1; }
[[ ! -e "$XNU_WASM_OUT" && ! -L "$XNU_WASM_OUT" ]] || { echo "File exists: $XNU_WASM_OUT" >&2; exit 1; }
codesign --verify --deep /Applications/ArchiveBox.app
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
src=xnu-metal-unkernel-1d83bac5
curl -fSL "https://live.archivebox.io/macos/source/$src.tar.gz" -o source.tar.gz
echo "febb39de576cbb6f7ccc2612eda8f4a0d2348928cf2bf08a59eca167ea637bc5  source.tar.gz" | shasum -a 256 -c -
tar xzf source.tar.gz
cd "$src"
# Add the app to the mounted guest before the builder indexes its executables.
cat > scripts/archivebox.sh <<'APP'
ditto /Applications/ArchiveBox.app "$MNT/Applications/ArchiveBox.app"
mkdir -p "$MNT/Library/LaunchAgents"
cat > "$MNT/Library/LaunchAgents/io.archivebox.live.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>io.archivebox.live</string>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/usr/bin/open</string><string>/Applications/ArchiveBox.app</string></array>
</dict></plist>
PLIST
APP
sed '/^# ---- end desktop user ----/r scripts/archivebox.sh
' scripts/make-disk.sh > scripts/archivebox-disk.sh
grep -q '^ditto /Applications/ArchiveBox.app' scripts/archivebox-disk.sh
bash scripts/archivebox-disk.sh full
