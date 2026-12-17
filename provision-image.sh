#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == check ]]; then
	source /opt/archivebox/env.sh
	cd "$HOME"
	if [[ "$2" == 0 ]]; then test -z "$(command -v java || true)"; fi
	# Check every bundled plugin as the guest user, with networking disabled
	# in the Dockerfile, so a missing dependency cannot be fetched at boot.
	plugins=$(uv run --no-project --no-sync --python /venv/bin/python python -c 'from abx_dl.catalog import PluginCatalog; print(*PluginCatalog.discover(runtime="archivebox"))')
	read -r -a plugins <<<"$plugins"
	test "${#plugins[@]}" -gt 0
	abx-dl install "${plugins[@]}"
	exit
fi

: "${ARCHIVEBOX_VERSION:?Pass the version published as archivebox/archivebox:dev}"
export DEBIAN_FRONTEND=noninteractive

# The stock image already contains the plugin packages and shared libraries.
apt-get update
apt-get install -y --no-install-recommends ethtool iproute2 sudo
# OpenDataLoader is the only bundled plugin that needs Java. Remove the
# packages through dpkg so their alternatives and package records agree.
mapfile -t java_packages < <(dpkg-query -W -f='${db:Status-Abbrev} ${binary:Package}\n' |
	awk '$1 == "ii" && $2 ~ /^(openjdk-|default-jre|default-jdk|ca-certificates-java$|java-common$)/ { print $2 }')
if [[ "$ARCHIVEBOX_DESKTOP" == 0 ]] && (( ${#java_packages[@]} )); then
	apt-get purge -y "${java_packages[@]}"
fi
apt-get clean
rm -rf /var/lib/apt/lists/*
ln -sfn ../local/sbin/kw-init /sbin/init

getent group input >/dev/null || groupadd --system input
groupadd --gid 1000 user
useradd --uid 1000 --gid user --groups audio,video,input --home-dir /home/user --shell /bin/bash user
chown -Rh user:user /home/user /opt/archivebox
chmod 0440 /etc/sudoers.d/kw-user

source /opt/archivebox/env.sh
plugin_dir=$(uv run --no-project --no-sync --python /venv/bin/python python -c 'from abx_plugins import get_plugins_dir; print(get_plugins_dir())')
test -d "$plugin_dir/base"
if [[ "$ARCHIVEBOX_DESKTOP" == 1 ]]; then
	# Use the native CLI from the stock image, measured on arm64 at build
	# time. Probing Bun under emulation costs seconds on every startup.
	test -d "$plugin_dir/opencode_providers"
	agent="$ABXPKG_LIB_DIR/bash/opencode/bin/opencode"
	version=$(sudo -Hu user "$agent" --version)
	[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
	node - "$plugin_dir/opencode/config.json" "$version" <<'JS'
const fs = require('node:fs');
const [file, version] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(file, 'utf8'));
const agent = (config.binaries ?? config.required_binaries).find(item => item.name === '{OPENCODE_BINARY}');
agent.binproviders = 'bash';
agent.overrides.bash.version = version;
fs.writeFileSync(file, JSON.stringify(config));
JS
else
	# Remove the omitted plugins' manifests and dedicated tools together so the
	# catalog matches the guest's installed dependencies.
	rm -rf "$plugin_dir"/{autosummary,autotag,browserharness,claudechrome,claudecode,claudecodecleanup,claudecodeextract,importers_browser,opencode,opencode_providers,opendataloader,search_backend_word2vec,stagehand}
	rm -rf "$ABXPKG_LIB_DIR"/pnpm/packages/{claudecode,opencode,opencode-browser} \
		"$ABXPKG_LIB_DIR"/uv/packages/{opencode-browser,opendataloader-pdf} "$ABXPKG_LIB_DIR/cache/opencode" \
		"$ABXPKG_LIB_DIR"/chromewebstore/extensions/{claudechrome.extension.json,*__claudechrome} \
		/opt/archivebox/opencode /home/archivebox/.config/opencode /home/archivebox/.local/{share,state}/opencode
	rm -f "$ABXPKG_LIB_DIR"/env/bin/{java,opendataloader-pdf}
fi

# Each browser receives the dedicated demo template. The stock image's
# build-time collection must never carry over into it.
find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} +
printf '%s\n' "$ARCHIVEBOX_VERSION" > /opt/archivebox/version
