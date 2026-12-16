import {createKernelOn} from '@wasmdroid/js/core/instance.ts';
import {decodeSnapshotStream} from '@wasmdroid/js/core/snapshot.ts';
import {webPlatform} from '@wasmdroid/js/web/platform.ts';
import {dataDiskInfo, importDataDisk} from '@wasmdroid/js/web/disk.ts';
import {BTN_LEFT, domCodeToLinux} from '@wasmdroid/js/core/input.ts';
import {TouchScreen, keyEvents} from '@wasmdroid/web/src/android-input.ts';
import {readSnapshot, saveOnHide} from '../site/snapshot.js';
import {quietForSnapshot, wakeAfterRestore} from '@wasmdroid/web/src/android-manifest.ts';

const hex = bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
const checked = async (bytes, expected) => {
  if (hex(await crypto.subtle.digest('SHA-256', bytes)) !== expected) throw new Error('Android download checksum mismatch');
  return bytes;
};

export async function startAndroid(canvas, port, progress, serverReady, signal) {
  signal.throwIfAborted();
  const config = await (await fetch('./profile.json', {cache: 'no-cache'})).json();
  const base = new URL(config.base);
  Object.assign(config, await (await fetch(new URL('runtime.json', base))).json());
  const manifest = await (await fetch(new URL('manifest.json', base))).json();
  const cache = await caches.open('archivebox-wasmdroid-v1');
  const torrents = location.origin === 'https://live.archivebox.io' && window.RTCPeerConnection && !navigator.connection?.saveData
    ? import(new URL('../torrents.js' + new URL(import.meta.url).search, import.meta.url).href).catch(console.warn) : null;
  // Keep the current phone only when its RAM and writable disk still
  // match. A stock image update uses the original matched pair instead.
  const name = 'archivebox-android.snapshot';
  const version = [manifest.snapshot.sha256, config.apk.sha256, config.kernel.sha256].join(':');
  let saved;
  if (localStorage.getItem(name) === version) {
    progress({text: 'Reading snapshot'});
    const disk = await dataDiskInfo(manifest.data);
    const candidate = await readSnapshot(name);
    const state = candidate?.disks[1];
    if (disk.complete && state?.gen === disk.gen && state.identity.endsWith(' uid=' + disk.uid)) saved = candidate;
  }
  const files = [config.kernel, config.distro.front, ...(saved ? [] : [manifest.snapshot, manifest.data, config.apk])];
  const total = files.reduce((n, f) => n + f.size, 0);
  let loaded = 0, transferred = 0;
  const started = performance.now();
  const report = () => progress({text: 'Downloading', loaded, total, cached: loaded - transferred, speed: transferred * 1000 / Math.max(1, performance.now() - started)});
  async function download(file, range) {
    const url = new URL(file.file, file === config.apk ? location.href : base).href;
    const key = `${url}?sha256=${file.sha256}`;
    let response = await cache.match(key);
    if (response) { loaded += file.size; report(); return response; }
    // Keep HTTPS flowing until verified peers have supplied the entire
    // remaining suffix. Breaking the stream cancels the outstanding request.
    const pieceLength = 256 * 1024;
    const tail = new Map();
    let remaining = file.size;
    torrents?.then(module => module?.download(key, (index, bytes) => {
      tail.set(index, bytes);
      while (remaining && tail.has(Math.floor((remaining - 1) / pieceLength))) {
        remaining -= tail.get(Math.floor((remaining - 1) / pieceLength)).length;
      }
    })).catch(console.warn);
    const incoming = await fetch(url, {signal, headers: range ? {Range: `bytes=0-${file.size - 1}`} : {}});
    if (!incoming.ok || (range && incoming.status !== 206)) throw new Error(`Android download failed: ${incoming.status}`);
    const chunks = [];
    let offset = 0;
    for await (const chunk of incoming.body) {
      chunks.push(chunk);
      offset += chunk.length;
      loaded += chunk.length;
      transferred += chunk.length;
      if (offset >= remaining && offset < file.size) {
        const fromPeers = file.size - offset;
        while (offset < file.size) {
          const piece = tail.get(Math.floor(offset / pieceLength)).subarray(offset % pieceLength);
          chunks.push(piece);
          offset += piece.length;
        }
        transferred += fromPeers;
        loaded += fromPeers;
        report();
        break;
      }
      report();
    }
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    if (bytes.length !== file.size) throw new Error('Android download was incomplete');
    await checked(bytes, file.sha256);
    response = new Response(bytes);
    await cache.put(key, response.clone());
    torrents?.then(module => module?.cached(key)).catch(console.warn);
    return response;
  }
  report();
  const downloads = files.map((file, i) => download(file, i === 1));
  const frontName = `archivebox-android-${config.distro.front.sha256}`;
  // Import each verified disk as soon as its own download finishes. Waiting
  // for the much larger RAM snapshot first needlessly serializes this I/O.
  const frontReady = downloads[1].then(async response => {
    const root = await navigator.storage.getDirectory();
    const frontFile = await root.getFileHandle(frontName, {create: true});
    if ((await frontFile.getFile()).size !== config.distro.front.size) {
      await response.body.pipeTo(await frontFile.createWritable());
    }
  });
  const [snapshot, kernel, apk] = await Promise.all([
    saved ?? downloads[2].then(response => decodeSnapshotStream(response.body.pipeThrough(new DecompressionStream('gzip')), {
      onBytes: bytes => {
        if (loaded === total) progress({text: 'Reading snapshot', loaded: bytes, total: manifest.snapshot.rawSize});
      },
    })),
    downloads[0].then(response => response.arrayBuffer()),
    downloads[4]?.then(response => response.blob()),
    downloads[3]?.then(response => response.arrayBuffer()).then(bytes => {
      signal.throwIfAborted();
      return importDataDisk(new Uint8Array(bytes), {
        name: manifest.data.name, version: manifest.data.version, size: manifest.data.diskSize,
        uid: manifest.data.uid, gen: manifest.data.gen,
      });
    }),
    frontReady,
  ]);
  saved = null;
  progress({text: apk ? 'Restoring Android' : 'Resuming Android', completed: 2, steps: 4});
  const platform = webPlatform(new URL(config.kernel.file, base), {module: new URL(config.gl, base)});
  platform.spawnWorker = () => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./android-worker.js', import.meta.url), {type: 'module', name: 'wasmdroid'});
    // pagehide can happen during restore, before startAndroid returns its VM.
    // Stop that worker too, before another tab imports the shared data disk.
    signal.addEventListener('abort', () => worker.terminate(), {once: true});
    // Send the private route before the SDK boot message. Both are ordered
    // on this worker's channel, so no first request can escape to the relay.
    worker.postMessage({type: 'gateway-port'}, [port]);
    return {
      post: (message, transfer) => worker.postMessage(message, transfer ?? []),
      listen: handlers => {
        worker.addEventListener('message', ({data}) => { if (data.type !== 'gateway-attached') handlers.message(data); });
        worker.addEventListener('error', event => handlers.error(new Error(event.message)));
      },
      terminate: () => worker.terminate(),
    };
  };
  const vm = await createKernelOn(platform, {
    worker: true, cpus: manifest.cpus, memoryMiB: manifest.memoryMiB,
    kernel: new Uint8Array(kernel), restore: snapshot, transferRestore: true,
    vsock: true, sound: true, gpu: true,
    gl: {module: new URL(config.gl, base), snapshots: true, forwarder: false},
    display: manifest.display,
    distro: {kind: 'http', url: new URL(config.distro.file, base).href, readOnly: true,
      prefetch: false, httpCache: false, sha256: config.distro.imageSha256,
      remap: config.distro.remap, front: {opfs: frontName, bytes: config.distro.front.size}},
    disks: [{kind: 'data', template: 'bundled', name: manifest.data.name, version: manifest.data.version}],
    net: {kind: 'net', backend: {kind: 'wisp', servers: [config.relay]}},
    log: message => console.debug(message),
  });
  canvas.width = manifest.display.width;
  canvas.height = manifest.display.height;
  const perf = paint(vm, canvas);
  input(vm, canvas, perf);
  progress({text: 'Waking Android', completed: 3, steps: 4});
  const wake = await wakeAfterRestore(vm, true);
  if (wake.wake || wake.network) throw new Error(wake.wake || wake.network);
  if (apk) {
    // Update in place so the prepared phone retains its server connection.
    // Android checks that the update has the same signing key as the installed app.
    progress({text: `Installing ArchiveBox ${config.apk.version}`, completed: 3, steps: 4});
    const installer = await vm.spawn('cmd', ['package', 'install', '-r', '-S', String(apk.size)], {pty: false});
    const [out, err, end] = await Promise.all([
      new Response(installer.stdout).text(), new Response(installer.stderr).text(),
      installer.ended, apk.stream().pipeTo(installer.stdin),
    ]);
    if (end.type !== 'exit' || end.code !== 0 || !/^Success/m.test(out)) throw Error(err || out || 'App update failed');
    localStorage.removeItem(name);
    await (await navigator.storage.getDirectory()).removeEntry(name).catch(error => {
      if (error.name !== 'NotFoundError') console.warn(error);
    });
    localStorage.setItem(name, version);
  }
  document.querySelector('#version').textContent = `ArchiveBox ${config.apk.version}`;
  // The prepared phone contains the app and its public demo API key, but no
  // WebView cookies. This launches against this visitor's server session.
  progress({text: 'Waiting for server', completed: 3, steps: 4});
  await serverReady;
  if (apk) {
    progress({text: 'Starting ArchiveBox', completed: 3, steps: 4});
    const opened = await vm.exec('am', ['start', '-W', '-n', 'io.archivebox.app/.MainActivity'], {user: 0});
    if (opened.exitCode !== 0) throw new Error(opened.stderr || opened.stdout);
  }
  const visibility = saveOnHide(vm, name, quietForSnapshot);
  document.addEventListener('visibilitychange', () => visibility(document.hidden), {signal});
  visibility(document.hidden);
  progress({text: 'Ready', completed: 4, steps: 4});
  return {vm, perf};
}

function paint(vm, canvas) {
  const context = canvas.getContext('2d');
  const perf = {frames: 0, tap: null, firstFrameMs: null};
  let force = true;
  function draw() {
    if (vm.gl?.gpu?.drawFrame(context, force)) {
      force = false;
      perf.frames++;
      if (perf.tap !== null && perf.firstFrameMs === null) perf.firstFrameMs = performance.now() - perf.tap;
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
  return perf;
}

function input(vm, canvas, perf) {
  const back = () => { vm.evdev?.key(158, true); setTimeout(() => vm.evdev?.key(158, false), 60); };
  const touch = new TouchScreen({tablet: (x, y) => vm.evdev?.moveTo(x, y), finger: down => vm.evdev?.tabletButton(BTN_LEFT, down), back});
  const point = event => {
    const box = canvas.getBoundingClientRect();
    return {x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height};
  };
  let pointer = null;
  const keys = {guestCaps: false};
  canvas.addEventListener('pointerdown', event => {
    canvas.focus();
    perf.tap = performance.now(); perf.firstFrameMs = null;
    if (event.button === 2) return back();
    if (event.button !== 0) return;
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    touch.input({kind: 'down', ...point(event)});
  });
  canvas.addEventListener('pointermove', event => { if (event.pointerId === pointer) touch.input({kind: 'move', ...point(event)}); });
  canvas.addEventListener('pointerup', event => { if (event.pointerId === pointer) { pointer = null; touch.input({kind: 'up', ...point(event)}); } });
  const release = () => { pointer = null; touch.input({kind: 'cancel', x: 0, y: 0}); vm.evdev?.releaseAll(); };
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('lostpointercapture', release);
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('wheel', event => {
    if (event.ctrlKey) return;
    event.preventDefault();
    touch.input({kind: 'wheel', ...point(event), deltaY: event.deltaY});
  }, {passive: false});
  for (const [type, down] of [['keydown', true], ['keyup', false]]) canvas.addEventListener(type, event => {
    const code = domCodeToLinux(event.code);
    if (!code || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    for (const [key, pressed] of keyEvents(code, down, event.getModifierState('CapsLock'), keys)) vm.evdev?.key(key, pressed);
  });
  addEventListener('blur', release);
  document.addEventListener('visibilitychange', () => {
    release();
    // Browser suspension is not an Android sleep request. Keep the guest's
    // state and connections, then ask for one composition on return.
    if (!document.hidden) void vm.exec('service', ['call', 'SurfaceFlinger', '1004']).catch(console.error);
  });
}
