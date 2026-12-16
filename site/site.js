const device = document.querySelector('.device');
const fullscreen = document.querySelector('#fullscreen');
if (fullscreen && document.fullscreenEnabled) {
  fullscreen.hidden = false;
  fullscreen.onclick = () => device.requestFullscreen();
}

async function start() {
  // Workers use shared memory. Pages has no custom headers, so isolate just
  // this OS and keep the picker and local iDroid panel outside its scope.
  if (!crossOriginIsolated) {
    if (sessionStorage.isolating === location.pathname) {
      delete sessionStorage.isolating;
      throw Error('Enable service workers and reload to start the virtual machine.');
    }
    await navigator.serviceWorker.register('./isolation.js', {scope: './', updateViaCache: 'none'});
    await navigator.serviceWorker.ready;
    sessionStorage.isolating = location.pathname;
    location.reload();
    return;
  }
  delete sessionStorage.isolating;
  if (device.id === 'linux') {
    device.querySelector('iframe').src = 'https://vm.archivebox.io/runtime/';
  } else {
    await import(new URL('./live.js' + new URL(import.meta.url).search, location.href).href);
  }
}
if (device && ['linux', 'phone', 'macos'].includes(device.id)) {
  start().catch(error => {
    console.error(error);
    document.querySelector('#problem').textContent = error.message;
    device.hidden = true;
  });
}
const connect = document.querySelector('#connect');
connect?.addEventListener('click', () => {
  // Only contact the local viewer after an explicit click. The iframe load
  // event also fires on network failure, so wait for the panel itself.
  const panel = document.createElement('iframe');
  const connection = document.querySelector('#connection');
  panel.title = 'iDroid';
  panel.allow = 'loopback-network http://127.0.0.1:8080';
  panel.src = 'http://127.0.0.1:8080/';
  panel.hidden = true;
  connect.disabled = true;
  connection.textContent = 'Connecting to iDroid…';
  const timeout = setTimeout(() => {
    connect.disabled = false;
    connection.textContent = 'Start iDroid and allow access to the local viewer, then reconnect.';
  }, 8000);
  function ready(event) {
    if (event.source !== panel.contentWindow || event.origin !== 'http://127.0.0.1:8080' || event.data !== 'idroid-ready') return;
    clearTimeout(timeout);
    window.removeEventListener('message', ready);
    panel.hidden = false;
    device.replaceChildren(panel);
  }
  window.addEventListener('message', ready);
  device.querySelector('iframe')?.remove();
  device.append(panel);
  connect.addEventListener('click', () => window.removeEventListener('message', ready), {once: true});
});
