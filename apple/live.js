export function start(signal) {
  const canvas = document.querySelector('canvas');
  const context = canvas.getContext('2d', {alpha: false});
  const loading = document.querySelector('.loading');
  const status = document.querySelector('#status');
  const disk = document.querySelector('#disk');
  const choose = document.querySelector('#choose');
  const os = canvas.dataset.os;
  let worker;
  signal.addEventListener('abort', () => worker?.terminate(), {once: true});
  document.addEventListener('visibilitychange', () => worker?.postMessage({hidden: document.hidden}), {signal});
  function failed(message) {
    worker.terminate();
    worker = null;
    loading.hidden = choose.hidden = false;
    status.textContent = message;
  }
  choose.onclick = () => disk.click();
  disk.onchange = () => {
    const file = disk.files[0];
    if (!file) return;
    disk.value = '';
    choose.hidden = true;
    status.textContent = 'Opening disk image…';
    const url = new URL('./worker.js', import.meta.url);
    url.search = new URL(import.meta.url).search;
    worker = new Worker(url, {type: 'module'});
    worker.onerror = event => failed(event.message);
    worker.onmessage = ({data}) => {
      if (data.error) return failed(data.error);
      if (data.status) { status.textContent = data.status; return; }
      const {width, height, bytes} = data;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        canvas.style.setProperty('--ratio', width / height);
      }
      context.putImageData(new ImageData(new Uint8ClampedArray(bytes.buffer), width, height), 0, 0);
      if (!loading.hidden) {
        loading.hidden = true;
        canvas.focus();
      }
    };
    worker.postMessage({file, os});
    worker.postMessage({hidden: document.hidden});
  };

  // Match iDroid's IDTC (touch) and IDPT (absolute pointer) packets.
  // Coordinates are relative to the actual panel, excluding letterboxing.
  function pointer(event, phase) {
    if (!worker) return;
    if (phase === 0) {
      canvas.focus();
      canvas.setPointerCapture(event.pointerId);
    }
    if (os === 'iOS' && phase === 1 && !canvas.hasPointerCapture(event.pointerId)) return;
    const rect = canvas.getBoundingClientRect();
    const packet = new Uint32Array(os === 'iOS'
      ? [0x43544449, event.pointerId, phase, 0, 0]
      : [0x54504449, event.buttons, 1, 0, 0]);
    const coords = new Float32Array(packet.buffer, 12);
    coords[0] = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    coords[1] = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    worker.postMessage(packet);
  }
  ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach((type, phase) => {
    canvas.addEventListener(type, event => pointer(event, phase), {signal});
  });
  canvas.oncontextmenu = event => event.preventDefault();

  // IDKY takes USB keyboard usage codes, independent of the browser's
  // keyboard layout. Release held modifiers if focus leaves the guest.
  const keys = new Map();
  function group(first, codes) {
    codes.split(' ').forEach((code, i) => keys.set(code, first + i));
  }
  group(4, Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => 'Key' + letter).join(' '));
  group(30, 'Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0');
  group(40, 'Enter Escape Backspace Tab Space Minus Equal BracketLeft BracketRight Backslash');
  group(51, 'Semicolon Quote Backquote Comma Period Slash CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12');
  group(73, 'Insert Home PageUp Delete End PageDown ArrowRight ArrowLeft ArrowDown ArrowUp');
  group(224, 'ControlLeft ShiftLeft AltLeft MetaLeft ControlRight ShiftRight AltRight MetaRight');
  const held = new Set();
  function key(usage, down) {
    if (down) held.add(usage);
    else held.delete(usage);
    worker?.postMessage(new Uint32Array([0x594b4449, 7, usage, Number(down), 0]));
  }
  for (const type of ['keydown', 'keyup']) {
    canvas.addEventListener(type, event => {
      const usage = keys.get(event.code);
      if (!usage || loading.hidden === false) return;
      event.preventDefault();
      if (!event.repeat) key(usage, type === 'keydown');
    }, {signal});
  }
  canvas.addEventListener('blur', () => held.forEach(usage => key(usage, false)), {signal});
  if (os === 'macOS') canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const packet = new Uint32Array([0x52434449, 0, 0, 0, 0]);
    new Float32Array(packet.buffer, 4).set([-event.deltaY, -event.deltaX]);
    worker?.postMessage(packet);
  }, {signal, passive: false});
}
