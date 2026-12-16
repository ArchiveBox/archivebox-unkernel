#!/bin/bash
# Run on Apple silicon with Docker, Xcode 27, Node and pnpm. The iOS filesystem
# stays in a named Docker volume, so subsequent starts can reuse the download.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
work="${IDROID_HOME:-$HOME/Library/Caches/ArchiveBox/iDroid}"
revision=c554e1d05e7e70794c91dd455c6fee82175e46c1
mkdir -p "$work"
cd "$work"
if [[ ! -f "$revision.tar.gz" ]]; then
  curl -fSL "https://codeload.github.com/tiann/iDroid/tar.gz/$revision" -o "$revision.tar.gz.part"
  mv "$revision.tar.gz.part" "$revision.tar.gz"
fi
echo "07c37f5931a90a543d97a1f5601205383d599dde62e061a9280e319c53b1156f  $revision.tar.gz" | /usr/bin/shasum -a 256 -c -
tar xzf "$revision.tar.gz"
src="$work/iDroid-$revision"
bash "$src/scripts/build-dns.sh"
if [[ "${1:-}" = --macos ]]; then
  app=/Applications/ArchiveBox.app
  codesign --verify --deep "$app"
  os=macOS
  volume=mac
  device=MacBookAir10,1
  dns=idroid-dns-mac
else
  os=iOS
  volume=ios
  device=iPhone14,7
  dns=idroid-dns
  bash "$src/scripts/build-installer.sh"

  # An unsigned device build goes to the local guest installer, which generates
  # ad hoc signatures. Simulator executables use a different platform ABI.
  if [[ -z "${IOS_ARCHIVEBOX:-}" ]]; then
    IOS_ARCHIVEBOX="$work/ios-archivebox"
    if [[ ! -d "$IOS_ARCHIVEBOX" ]]; then
      git clone --depth 1 --branch main https://github.com/ArchiveBox/ios-archivebox.git "$IOS_ARCHIVEBOX"
    else
      git -C "$IOS_ARCHIVEBOX" pull --ff-only origin main
    fi
    (cd "$IOS_ARCHIVEBOX" && node scripts/prepare-safari.mjs)
  fi
  xcodebuild -quiet -project "$IOS_ARCHIVEBOX/ArchiveBox.xcodeproj" -scheme ArchiveBox \
    -sdk iphoneos -destination 'generic/platform=iOS' -configuration Release \
    -derivedDataPath "$work/build" CODE_SIGNING_ALLOWED=NO build
  app="$work/build/Build/Products/Release-iphoneos/ArchiveBox.app"
fi
test -d "$app"
if [[ "${1:-}" = --build-only ]]; then exit 0; fi

if [[ "${1:-}" = --ios || "${1:-}" = --macos ]]; then
  cd "$src"
  # Docker's downloader only lists phones and watches. These are the
  # compressed member sizes from the pinned iDroid Device.java for M1.
  sed -i '' '/^DEVICES = {/a\
    "MacBookAir10,1": {\
        "name": "MacBook Air (macOS 27.2.1 / 26B131)",\
        "url": "https://updates.cdn-apple.com/2026FallFCS/c202a724-db7e-4d56-917b-110aa0226507/UniversalMac_27.2.1_26B131_Restore.ipsw",\
        "members": {\
            "Firmware/all_flash/DeviceTree.j313ap.im4p": 43125,\
            "141-12233-179.dmg": 32865328,\
            "141-12293-176.dmg.aea": 2415919104,\
            "141-12228-174.dmg.aea": 11274289152,\
        },\
    },
' docker/fetch-firmware.py
  # Add missing ARM half-precision and dot product operations to the
  # compatibility handler before the kernel runs Apple's display service.
  cp "$scripts/../apple/isa_compat.inc" build/isa_compat.inc
  sed -i '' '/^  memcpy(\&insn, reinterpret_cast<void\*>(m.pc), sizeof insn);/r build/isa_compat.inc
' kernel/isa_compat.cpp
  grep -q FEAT_FP16 kernel/isa_compat.cpp
  docker build --platform linux/arm64 -t archivebox-idroid:browser .
  output="${IDROID_OUT:-$HOME/Desktop/ArchiveBox $os.img}"
  [[ ! -e "$output" && ! -L "$output" ]] || { echo "File exists: $output" >&2; exit 1; }
  stage=$(mktemp -d "$(dirname "$output")/.archivebox-XXXXXX")
  trap 'rm -f "$stage/disk.img"; rmdir "$stage"' EXIT
  # The firmware and the app stay on the Mac. Only the resulting ext4
  # image is needed by the browser, including the sparse APFS disk beside root.
  docker run --rm -i --platform linux/arm64 --security-opt seccomp=unconfined \
    -v "archivebox-idroid-$volume-browser:/data" -v "$app:/app/ArchiveBox.app:ro" \
    -v "$src/build:/build:ro" -v "$stage:/out" \
    --entrypoint bash archivebox-idroid:browser -se -- "$os" "$device" "$dns" <<'IMAGE'
set -uo pipefail
os=$1 device=$2 dns=$3
mkdir -p /data/firmware /data/guest/disks
root=/data/guest/root
if [[ ! -f "$root/.system-volume" || ! -f "$root/private/var/.data-volume" ]]; then
  /opt/idroid/docker/fetch-firmware.py --device "$device" --out /data/firmware
  fwprep install -device "$device" -root "$root" -firmware /data/firmware -ikernel /usr/local/bin/ikernel
fi
cp /usr/local/bin/ikernel /data/guest/
install -m 755 "/build/guest-dns/$dns" "$root/usr/libexec/idroid-dns"
if [[ "$os" = iOS ]]; then
  install -m 755 /build/guest-installer/idroid-installd "$root/usr/libexec/idroid-installd"
  destination="$root/private/var/mobile/Media/iDroidInbox/ArchiveBox/Payload"
else
  destination="$root/Applications"
  mkdir -p "$root/Library/LaunchAgents"
cat >"$root/Library/LaunchAgents/io.archivebox.live.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>io.archivebox.live</string>
<key>LimitLoadToSessionType</key><string>Aqua</string>
<key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/usr/bin/open</string><string>/Applications/ArchiveBox.app</string></array>
</dict></plist>
PLIST
fi
mkdir -p "$destination"
cp -R /app/ArchiveBox.app "$destination/"
fwprep job -root "$root"
mkfs.ext4 -m 0 -L "$os" -d /data/guest /out/disk.img 36G
IMAGE
  mv -n "$stage/disk.img" "$output"
  test ! -e "$stage/disk.img"
  echo "$output"
  exit 0
fi

# Use the upstream entrypoint to prepare the OS. Queue Payload atomically
# after firmware setup and before the guest installer scans the inbox.
cat > "$src/docker/archivebox.sh" <<'BOOT'
inbox="$ROOT_DIR/private/var/mobile/Media/iDroidInbox"
mkdir -p "$inbox"
entry=$(mktemp -d "$inbox/ArchiveBox.XXXXXX.part")
mkdir "$entry/Payload"
cp -R /opt/idroid/guest/ArchiveBox.app "$entry/Payload/"
mv "$entry" "${entry%.part}"
BOOT
cd "$src"
sed -i '' '/^# Install optional guest components/r docker/archivebox.sh
' "$src/docker/entrypoint.sh"
grep -q iDroidInbox docker/entrypoint.sh
node "$scripts/prepare.mjs"
docker build --platform linux/arm64 -t archivebox-idroid .
docker run --rm --platform linux/arm64 --security-opt seccomp=unconfined \
  -p 127.0.0.1:8080:8080 -v archivebox-idroid:/data \
  -v "$src/build/guest-installer/idroid-installd:/opt/idroid/guest/idroid-installd:ro" \
  -v "$src/build/guest-dns/idroid-dns:/opt/idroid/guest/idroid-dns:ro" \
  -v "$app:/opt/idroid/guest/ArchiveBox.app:ro" archivebox-idroid
