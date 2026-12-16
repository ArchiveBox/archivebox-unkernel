import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {buildLive} from './android/build-live.mjs';

const output = '_site';
const repo = 'https://github.com/ArchiveBox/archivebox-unkernel';
// Keep guest testing available locally without advertising a desktop on
// Pages until WindowServer can use Metal from a browser.
const idroid = process.argv.includes('--idroid');
const systems = [
  ['linux', 'Web', 'In-Browser', 'linux'],
  ['android', 'Android', 'WasmDroid', 'android'],
  ['ios', 'iOS', idroid ? 'iDroid' : 'Coming soon', 'phone'],
  ['macos', 'macOS', idroid ? 'iDroid' : 'Coming soon', 'apple'],
  ['windows', 'Windows', 'Coming soon', 'windows'],
];
const description = 'Choose the version of the app you want to see.';
const template = await fs.readFile('site/template.html', 'utf8');
async function page(path, title, content) {
  await fs.mkdir(output + '/' + path, {recursive: true});
  await fs.writeFile(output + '/' + path + 'index.html', template.replace('__PATH__', path)
    .replace('__DESCRIPTION__', description).replace('__TITLE__', title).replace('__MAIN__', content));
}
const symbol = (os, icon) => `<span class="symbol ${os}"><img src="__SITE_BASE__icons/${icon}.svg" alt=""></span>`;
await fs.rm(output, {recursive: true, force: true});
await fs.cp('site/icons', output + '/icons', {recursive: true});
for (const file of ['live.css', 'site.js', 'torrents.js']) await fs.copyFile('site/' + file, output + '/' + file);
// Ship the pinned browser bundle locally so boot never depends on a CDN.
for (const [file, name, digest] of [
  ['dist/webtorrent.min.js', 'webtorrent.min.js', 'db4dca98cd135c732eeffdede3cf5f8febd0585a0eba4dc4d1effa1b901f4c3d'],
  ['LICENSE', 'WebTorrent-LICENSE', '821ea8b64b4994190b94bd629bbd897ba39cd25f7fb9747b70eec61f73dee44a'],
]) {
  const bytes = await (await fetch('https://cdn.jsdelivr.net/npm/webtorrent@3.0.21/' + file)).arrayBuffer();
  if (createHash('sha256').update(Buffer.from(bytes)).digest('hex') !== digest) throw Error('WebTorrent checksum mismatch');
  await fs.writeFile(output + '/' + name, Buffer.from(bytes));
}
await page('', 'ArchiveBox Live Demos', `<!-- ARCHIVEBOX:HEADER -->
  <main class="picker">
    <h1>ArchiveBox Live Demos</h1>
    <p>${description}</p>
    <nav class="choices" aria-label="Operating systems">
      ${systems.map(([os, title, info, icon]) => `<a href="./${os}/">${symbol(os, icon)}<strong>${title}</strong><small>${info}</small></a>`).join('\n      ')}
    </nav>
    <a href="${repo}">ArchiveBox/archivebox-unkernel ↗</a>
  </main>
  <!-- ARCHIVEBOX:FOOTER-START -->
  <!-- ARCHIVEBOX:FOOTER-END -->`);

const server = 'title="ArchiveBox Server" allow="cross-origin-isolated https://vm.archivebox.io; fullscreen"';
function apple(name) {
  return `<canvas tabindex="0" data-os="${name}" aria-label="ArchiveBox for ${name}"></canvas>
    <div class="loading">
      <img src="../icons/icon.png" width="48" height="48" alt="">
      <strong>ArchiveBox for ${name}</strong>
      <p id="status" role="status">Run <a href="./make-disk.sh" download>make-disk.sh</a> on an Apple silicon Mac with Docker and Xcode 27${name === 'iOS' ? ', Node and pnpm' : ' and ArchiveBox installed'}. Choose the image from your desktop.</p>
      <button id="choose">Choose disk image</button>
      <input type="file" id="disk" accept=".img" hidden>
    </div>`;
}
const views = {
  ios: idroid ? apple('iOS') : null,
  macos: idroid ? apple('macOS') : null,
  linux: `<iframe ${server}></iframe>`,
  android: `<div class="loading" role="status">
      <img src="../icons/icon.png" width="48" height="48" alt="">
      ${['android', 'server'].map(name => `<div id="${name}-progress"><span>Preparing ${name}…</span><progress max="1" value="0" aria-label="${name} progress"></progress><small></small></div>`).join('\n      ')}
      <small id="loading-elapsed"></small>
    </div>
    <canvas id="android" tabindex="0" aria-label="ArchiveBox Android app"></canvas>
    <iframe id="server" ${server} hidden></iframe>
    <span id="version" hidden></span><output id="performance" hidden></output>`,
};
for (const [os, name, info, icon] of systems) {
  const title = os === 'linux' ? 'ArchiveBox Server on Linux' : 'ArchiveBox for ' + name;
  const screen = views[os] ?? `<div class="loading">${symbol(os, icon)}<strong>${name}</strong><span>${info}</span></div>`;
  await page(os + '/', title + ' · ArchiveBox Live', `<main${views[os] ? ` data-view="${os}"` : ''} class="device ${['ios', 'android'].includes(os) ? 'phone' : ''}" id="${os === 'android' ? 'phone' : os}">${screen}</main>
  <p role="alert" id="problem"></p>`);
  if (views[os]) await fs.copyFile('site/isolation.js', `${output}/${os}/isolation.js`);
}
for (const alias of ['server', 'runtime']) {
  await fs.mkdir(output + '/' + alias);
  // Legacy installations have a root worker which only passes /runtime/ through.
  await fs.writeFile(`${output}/${alias}/index.html`, `<!doctype html><title>ArchiveBox Server</title>
    <script type="module">
      const registration = await navigator.serviceWorker?.getRegistration('/');
      if (registration?.active?.scriptURL.startsWith(location.origin + '/runtime/sw.js')) await registration.unregister();
      location.replace('../linux/');
    </script><noscript><meta http-equiv="refresh" content="0;url=../linux/"></noscript><a href="../linux/">ArchiveBox Server</a>`);
}
await buildLive(process.cwd(), output, idroid);
// Each download runs on its own, without an ArchiveBox source checkout.
if (idroid) {
  const launcher = await fs.readFile('ios/start.sh', 'utf8');
  const compat = await fs.readFile('apple/isa_compat.inc', 'utf8');
  for (const os of ['ios', 'macos']) {
    await fs.writeFile(output + '/' + os + '/make-disk.sh', launcher.slice(0, launcher.indexOf('# Use the upstream entrypoint'))
      .replace(/^scripts=.*$/m, 'set -- --' + os)
      .replace('cp "$scripts/../apple/isa_compat.inc" build/isa_compat.inc', () => "cat > build/isa_compat.inc <<'ISA_COMPAT'\n" + compat + 'ISA_COMPAT'));
    await fs.copyFile('apple/live.js', output + '/' + os + '/live.js');
    await fs.copyFile(output + '/android/cpu-worker.js', output + '/' + os + '/cpu-worker.js');
    await fs.copyFile(output + '/android/WasmDroid-SDK-LICENSE', output + '/' + os + '/WasmDroid-SDK-LICENSE');
  }
  await fs.copyFile(output + '/ios/worker.js', output + '/macos/worker.js');
}
await fs.copyFile('android/live.js', output + '/android/live.js');
execFileSync('uv', ['run', '--no-project', 'python', '.github/pages/site.py', 'render', output], {stdio: 'inherit'});
