import {createKernelOn} from '@wasmdroid/js/core/instance.ts';
import {CowDisk} from '@wasmdroid/js/core/block.ts';
import {IdbStore} from '@wasmdroid/js/web/disk.ts';
import {webPlatform} from '@wasmdroid/js/web/platform.ts';
import {snapshotCpuMismatch, snapshotDiskMismatch} from '@wasmdroid/js/core/snapshot.ts';
import {readSnapshot, saveOnHide} from '../site/snapshot.js';

const kernel = new URL('https://vm.archivebox.io/runtime/android/v1.13.61-wasmdroid-v0.0.1/unkernel.wasm');
const status = text => postMessage({status: text});
let input, visibility, hidden;
onmessage = ({data}) => {
  if (data.file) boot(data).catch(error => postMessage({error: error.message}));
  else if (typeof data.hidden === 'boolean') { hidden = data.hidden; visibility?.(hidden); }
  else input?.write(data).catch(console.warn);
};

async function boot({file, os}) {
  // Read only the blocks iDroid requests. Its sparse APFS device and
  // system volume together are much larger than browser memory.
  const reader = new FileReaderSync();
  const read = (start, size) => new Uint8Array(reader.readAsArrayBuffer(file.slice(start, start + size)));
  const superblock = read(1024, 256);
  const label = new TextDecoder().decode(superblock.slice(120, 136)).split('\0')[0];
  if (label !== os || superblock[56] !== 0x53 || superblock[57] !== 0xef) throw Error(`Choose a disk made for ${os}.`);
  const identity = os + '-' + superblock.slice(104, 120).join('-');
  const disk = await new CowDisk({read, size: file.size, identity}, {store: new IdbStore(identity)}).open();
  const cpus = Math.min(4, navigator.hardwareConcurrency);
  const name = 'archivebox-' + os.toLowerCase() + '.snapshot';
  let restore = await readSnapshot(name);
  if (restore && (restore.ttys?.length !== 1 || snapshotCpuMismatch(restore, cpus) ||
      snapshotDiskMismatch(restore.disks, [disk]))) restore = undefined;
  status(restore ? `Resuming ${os}…` : 'Loading Linux kernel in WASM…');
  // This is the WasmDroid build with ARM top-byte ignore. The generic
  // Linux kernel faults on the tagged pointers used by SpringBoard.
  // The WasmDroid kernel has a 32-bit address space. Leave room for
  // its boot allocations while giving launchd as much RAM as possible.
  const vm = await createKernelOn(webPlatform(kernel), {
    worker: false, kernel, cpus, memoryMiB: 3968, restore,
    disks: [disk], net: {kind: 'net', backend: {kind: 'wisp', servers: ['wss://vm.archivebox.io/runtime/wisp/']}},
  });
  let process;
  if (restore) {
    // Unkernel keeps the guest tty but resets host connections. The
    // panel below must connect again even though launchd is still alive.
    process = await vm.attach(restore.ttys[0], {replay: false});
    restore = undefined;
  } else {
    status(`Starting ${os}…`);
    const mount = await vm.exec('/bin/sh', ['-ec', 'mkdir /apple; mount -t ext4 /dev/wda /apple'], {user: 'root'});
    if (mount.exitCode) throw Error(mount.stderr);
    const args = ['--root', '/apple/root', '--panel-port', '27042', '--refresh', '12'];
    if (os === 'macOS') args.push('--panel', '1280x800');
    else args.push('--phone-display', '780x1688@2');
    process = await vm.spawn('/apple/ikernel', [...args, '/sbin/launchd'], {user: 'root', detachable: true});
  }
  const decoder = new TextDecoder();
  let tail = '';
  process.output.pipeTo(new WritableStream({write(bytes) {
    const msg = decoder.decode(bytes, {stream: true});
    console.debug(msg);
    tail = (tail + msg).slice(-1024);
    if (tail.includes('rebooting due to critical process crashes')) postMessage({error: `${os} stopped during startup.`});
  }})).catch(console.error);
  visibility = saveOnHide(vm, name);
  visibility(hidden);
  setInterval(() => { if (!hidden) vm.sync().catch(console.warn); }, 10000);
  await Promise.race([panel(vm), process.ended]);
  throw Error(`${os} stopped.`);
}

async function panel(vm) {
  // The first display client in the guest owns the panel socket. It
  // starts after launchd, well after the Linux command port is ready.
  let socket;
  while (!socket) {
    try { socket = await vm.connect(27042); }
    catch { await new Promise(resolve => setTimeout(resolve, 1000)); }
  }
  input = socket.writable.getWriter();
  // iDroid hostlink.h sends little-endian 16-byte headers followed by
  // tightly packed RGBA for IDFB and IDCB. A vsock packet can split either.
  let bytes = new Uint8Array(16), offset = 0, width, height, frame;
  for await (const chunk of socket.readable) {
    for (let at = 0; at < chunk.length;) {
      const count = Math.min(bytes.length - offset, chunk.length - at);
      bytes.set(chunk.subarray(at, at + count), offset);
      at += count;
      offset += count;
      if (offset !== bytes.length) continue;
      offset = 0;
      if (width) {
        if (frame) postMessage({width, height, bytes}, [bytes.buffer]);
        bytes = new Uint8Array(16);
        width = 0;
      } else {
        const header = new DataView(bytes.buffer);
        // The browser draws the pointer. Consume the guest cursor bitmap
        // too, otherwise the next header starts inside the pixel data.
        const kind = header.getUint32(0, true);
        frame = kind === 0x42464449;
        if (!frame && kind !== 0x42434449) continue;
        width = header.getUint32(4, true);
        height = header.getUint32(8, true);
        if (!width || !height || width > 4096 || height > 4096) throw Error('Invalid display size');
        bytes = new Uint8Array(width * height * 4);
      }
    }
  }
}
