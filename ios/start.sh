#!/bin/bash
# Run on Apple silicon with Docker, Xcode 27, Node and pnpm. The iOS filesystem
# stays in a named Docker volume, so subsequent starts can reuse the download.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
work="${IDROID_HOME:-$HOME/Library/Caches/ArchiveBox/iDroid}"
revision=c81713642c46ec04802ed4d4d92f29d700ec1a87
mkdir -p "$work"
cd "$work"
if [[ ! -f "$revision.tar.gz" ]]; then
  curl -fSL "https://codeload.github.com/tiann/iDroid/tar.gz/$revision" -o "$revision.tar.gz.part"
  mv "$revision.tar.gz.part" "$revision.tar.gz"
fi
echo "ef7f931bbd9efae27207c8739ee9f4d885ea99ca73dfed08d479d86c322052f6  $revision.tar.gz" | /usr/bin/shasum -a 256 -c -
tar xzf "$revision.tar.gz"
src="$work/iDroid-$revision"
bash "$src/scripts/build-installer.sh"
bash "$src/scripts/build-dns.sh"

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
test -x "$app/ArchiveBox"
if [[ "${1:-}" = --build-only ]]; then exit 0; fi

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
