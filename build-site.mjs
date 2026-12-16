import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {buildLive} from './android/build-live.mjs';

const output = '_site';
const repo = 'https://github.com/ArchiveBox/archivebox-unkernel';
const systems = [
  ['linux', 'Server', 'Linux', 'linux'],
  ['android', 'Android', 'WasmDroid', 'android'],
  ['ios', 'iOS', 'Coming soon', 'phone'],
  ['macos', 'macOS', 'Coming soon', 'apple'],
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
for (const file of ['live.css', 'site.js']) await fs.copyFile('site/' + file, output + '/' + file);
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
const views = {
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
  await page(os + '/', title + ' · ArchiveBox Live', `<main class="device ${['ios', 'android'].includes(os) ? 'phone' : ''}" id="${os === 'android' ? 'phone' : os}">${screen}</main>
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
await buildLive(process.cwd(), output);
await fs.copyFile('android/live.js', output + '/android/live.js');
execFileSync('uv', ['run', '--no-project', 'python', '.github/pages/site.py', 'render', output], {stdio: 'inherit'});
