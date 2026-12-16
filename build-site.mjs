import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {buildLive} from './android/build-live.mjs';

const output = '_site';
const repo = 'https://github.com/ArchiveBox/archivebox-unkernel';
const systems = [
  ['linux', 'Server', 'Linux', 'linux'],
  ['android', 'Android', 'WasmDroid', 'android'],
  ['ios', 'iOS', 'Local iDroid', 'phone'],
  ['macos', 'macOS', 'Local disk image', 'apple'],
  ['windows', 'Windows', 'Coming soon', 'windows'],
];
const description = 'Try ArchiveBox in your browser. Choose an operating system to start a virtual machine.';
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
await page('', 'ArchiveBox Live', `<main class="picker">
    <h1>ArchiveBox Live</h1>
    <p>${description}</p>
    <nav class="choices" aria-label="Operating systems">
      ${systems.map(([os, title, info, icon]) => `<a href="./${os}/">${symbol(os, icon)}<strong>${title}</strong><small>${info}</small></a>`).join('\n      ')}
    </nav>
    <a href="${repo}">ArchiveBox/archivebox-unkernel ↗</a>
  </main>`);

const server = 'title="ArchiveBox Server" allow="cross-origin-isolated https://vm.archivebox.io; fullscreen"';
const views = {
  linux: [`<iframe ${server}></iframe>`, '<a href="https://github.com/ArchiveBox/ArchiveBox/tree/dev">ArchiveBox Server ↗</a>'],
  android: [`<div class="loading" role="status">
      <img src="../icons/icon.png" width="48" height="48" alt="">
      ${['android', 'server'].map(name => `<div id="${name}-progress"><span>Preparing ${name}…</span><progress max="1" value="0" aria-label="${name} progress"></progress><small></small></div>`).join('\n      ')}
      <small id="loading-elapsed"></small>
    </div>
    <canvas id="android" tabindex="0" aria-label="ArchiveBox Android app"></canvas>
    <iframe id="server" ${server} hidden></iframe>`,
    '<span id="version"></span><output id="performance" aria-label="Android frame rate and first-frame latency"></output><a href="https://android.archivebox.io/">ArchiveBox for Android ↗</a>'],
  ios: [`<div class="loading">
      <img src="../icons/icon.png" width="56" height="56" alt="">
      <strong>ArchiveBox for iOS</strong>
      <p>Run <a href="start.sh" download>start.sh</a> on an Apple silicon Mac with Docker, Xcode 27, Node and pnpm. The first boot downloads about 11 GB. Then connect to the local viewer.</p>
      <button id="connect">Connect to iDroid</button>
      <small role="status" id="connection"></small>
      <a href="https://testflight.apple.com/join/wUG6DS6z">Try on iPhone ↗</a>
    </div>`, `<a href="http://127.0.0.1:8080/" target="_blank" rel="noopener noreferrer">Open local viewer ↗</a><a href="https://github.com/tiann/iDroid#running-in-docker">iDroid ↗</a><a href="https://app.archivebox.io/">ArchiveBox for iOS ↗</a>`],
  macos: [`<canvas id="screen" width="1024" height="768" tabindex="0" aria-label="macOS desktop"></canvas>
    <div class="loading">
      <img src="../icons/icon.png" width="56" height="56" alt="">
      <strong>Start macOS</strong>
      <p>Run <a download href="make-disk.sh">make-disk.sh</a> on an Apple silicon Mac running macOS 26.6 with ArchiveBox installed. Choose the disk image it creates on your desktop.</p>
      <button id="choose">Choose disk image</button><input type="file" id="disk" accept=".dmg,.img" hidden>
      <div id="boot" hidden><progress aria-label="Boot progress"></progress><small></small></div>
    </div>`, `<output id="status"></output><button id="restart" hidden>Restart</button>
    <a href="https://github.com/lucasgelfond/xnu-metal-unkernel">xnu-metal-unkernel ↗</a>
    <a href="THIRD_PARTY_NOTICES.md">Licenses</a><a href="source/xnu-metal-unkernel-1d83bac5.tar.gz">Source</a>`],
  windows: [`<div class="loading">${symbol('windows', 'windows')}<strong>Coming soon</strong>
    <a href="https://windows.archivebox.io/">Get ArchiveBox for Windows ↗</a></div>`, ''],
};
for (const [os, name] of systems) {
  const title = os === 'linux' ? 'ArchiveBox Server on Linux' : 'ArchiveBox for ' + name;
  const [screen, detail] = views[os];
  await page(os + '/', title + ' · ArchiveBox Live', `<main>
    <div class="toolbar"><a href="../">← All demos</a><h1>${title}</h1>
      ${os === 'windows' ? '' : '<button id="fullscreen" hidden>Full screen</button>'}
    </div>
    <p role="alert" id="problem"></p>
    <div class="device ${['ios', 'android'].includes(os) ? 'phone' : 'monitor'}" id="${os === 'android' ? 'phone' : os}">${screen}</div>
    <div class="detail">${detail}</div>
    ${os === 'macos' ? '<details class="console"><summary>Boot log</summary><pre></pre></details>' : ''}
  </main>`);
  if (['android', 'linux', 'macos'].includes(os)) await fs.copyFile('site/isolation.js', `${output}/${os}/isolation.js`);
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
// The download is self-contained so the user can run it from any directory.
const ios = await fs.readFile('ios/start.sh', 'utf8');
const prepare = await fs.readFile('ios/prepare.mjs', 'utf8');
await fs.writeFile(output + '/ios/start.sh', ios.replace('node "$scripts/prepare.mjs"', () =>
  `node --input-type=module <<'PREPARE'
${prepare}
PREPARE`));
await buildLive(process.cwd(), output);
await fs.copyFile('android/live.js', output + '/android/live.js');
execFileSync('bash', ['macos/build.sh'], {stdio: 'inherit'});
execFileSync('uv', ['run', '--no-project', 'python', '.github/pages/site.py', 'render', output], {stdio: 'inherit'});
