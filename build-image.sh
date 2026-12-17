#!/usr/bin/env bash
set -euo pipefail

source_image=archivebox/archivebox:dev
base_image_dir=${1:?Pass the directory containing the Unkernel Debian EROFS image}
output=${2:?Pass the output directory}
build_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# This disk matches the Unkernel SDK pinned by the launcher.
base=debian-3287d779063081d0.erofs
mkdir -p "$base_image_dir"
if [[ ! -e "$base_image_dir/$base" ]]; then
	curl -fsSL https://github.com/pithings/unkernel/releases/download/v0.3.0-261202-b033dc7/debian.erofs -o "$base_image_dir/$base"
fi
printf '3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450  %s\n' "$base_image_dir/$base" | sha256sum -c

# Use the exact arm64 filesystem tested in the release, with Unkernel's init.
manifest=${ARCHIVEBOX_DEV_DIGEST:-}
if [[ -z "$manifest" ]]; then
	manifest=$(docker buildx imagetools inspect "$source_image" --raw | jq -er '.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64") | .digest')
fi
[[ "$manifest" =~ ^sha256:[0-9a-f]{64}$ ]]
stock="${source_image%:*}@$manifest"
labels=$(docker buildx imagetools inspect "$stock" --format '{{json .Image.Config.Labels}}')
version=$(jq -er '."org.opencontainers.image.version"' <<< "$labels")
printf 'Building ArchiveBox %s from %s@%s\n' "$version" "$source_image" "$manifest"

target=${3:-live}
case "$target" in
	live) desktop=0 ;;
	desktop) desktop=1 ;;
	*) echo "Unknown image target: $target" >&2; exit 1 ;;
esac
docker buildx build --target "$target" --build-arg ARCHIVEBOX_DESKTOP="$desktop" --platform linux/arm64 --build-arg ARCHIVEBOX_IMAGE="$stock" --build-arg ARCHIVEBOX_VERSION="$version" \
	--build-context "distro=$base_image_dir" --output "type=local,dest=$output" "$build_dir"
jq -n --arg version "$version" --arg image "$source_image@$manifest" \
	'{version: $version, image: $image}' > "$output/version.json"
