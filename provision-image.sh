#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == check ]]; then
	# The distro's login PATH differs from Docker's sudo secure_path. Use
	# the same lookup order as the guest so abxpkg can validate the plans
	# on first boot without relaxing PATH, interpreter or file checks.
	export PATH="/run/kw/bin:$HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/lib/kw/bin"
	# Both PATH and VIRTUAL_ENV are part of abxpkg's cache key. The WSL
	# guest enters a clean chroot, without the Unkernel login profile.
	if [[ ${3:-} == wsl ]]; then
		export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	fi
	source /opt/archivebox/env.sh
	cd "$HOME"
	if [[ "$2" == 0 ]]; then test -z "$(command -v java || true)"; fi
	# Check every bundled plugin as the guest user, with networking disabled
	# in the Dockerfile, so a missing dependency cannot be fetched at boot.
	plugins=$(uv run --no-project --no-sync --python /venv/bin/python python -c 'from abx_dl.catalog import PluginCatalog; print(*PluginCatalog.discover(runtime="archivebox"))')
	read -r -a plugins <<<"$plugins"
	test "${#plugins[@]}" -gt 0
	abx-dl install "${plugins[@]}"

	if [[ "$2" == 1 ]]; then
		export PATH="$ABXPKG_LIB_DIR/bash/opencode/bin:$PATH"
	fi
	RUNTIME_PATH="$PATH" uv run --no-project --python /venv/bin/python python - "$2" <<'PY'
import asyncio
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from abx_dl.catalog import PluginCatalog
from abx_dl.config import get_config, get_explicit_user_env, get_plugin_env
from abx_dl.execution import plugin_process_env
from abx_dl.orchestrator import create_bus, get_phase_hooks, install_plugins
from abx_dl.services.binary_service import build_plugin_process_env
from abxpkg import prepare_script_exec_plan

# uv prepends its own scripts directory. Restore the actual worker
# environment before resolving providers and preparing their plans.
os.environ["PATH"] = os.environ.pop("RUNTIME_PATH")
# Both desktop guests run the supervised worker in /venv. Live uses
# its direct launcher and retains its existing environment.
if sys.argv[1] == "1":
    os.environ["VIRTUAL_ENV"] = "/venv"
else:
    os.environ.pop("VIRTUAL_ENV", None)


async def prepare(output: Path) -> None:
    catalog = PluginCatalog.discover(runtime="archivebox")
    bus = create_bus()
    await install_plugins(catalog, config=get_explicit_user_env(), runtime="archivebox", output_dir=output, bus=bus)
    config = await get_config(bus)
    prepared = 0
    for phase in ("CrawlSetup", "Snapshot"):
        for plugin, hook in get_phase_hooks(catalog, phase):
            runtime = await get_plugin_env(bus, plugin=plugin, run_output_dir=output, config=config)
            if plugin.enabled_key in plugin.config.properties and not runtime[plugin.enabled_key]:
                continue
            # The provider overlays include interpreter and library paths.
            # Bare shell plans would miss when the server supplies these.
            env = await build_plugin_process_env(bus, catalog=catalog, plugin=plugin, runtime_env=runtime.to_env())
            env = plugin_process_env(str(hook.path), env)
            if not prepare_script_exec_plan(hook.path, env=env):
                raise RuntimeError(f"No cached launch plan for {hook.name}")
            prepared += 1
            if hook.name == "on_CrawlSetup__80_archivewebpage_prepare":
                # Runtime persona roots change on every crawl. Only publish
                # the prepared extension next to the installed tools, never
                # a Chrome profile or a crawl's selection metadata.
                personas = output / "personas"
                env["PERSONAS_DIR"] = str(personas)
                env["CRAWL_DIR"] = str(output)
                subprocess.run([hook.path], cwd=output, env=env, check=True)
                if not any((personas / ".archivewebpage").glob("*/bg.js")):
                    raise RuntimeError("Missing prepared ArchiveWeb.page extension")
                root = Path(os.environ["ABXPKG_LIB_DIR"]) / "chromewebstore"
                shutil.move(personas / ".archivewebpage", root / ".archivewebpage")
    print(f"Prepared {prepared} hook launch plans")


with TemporaryDirectory() as directory:
    asyncio.run(prepare(Path(directory)))
PY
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
