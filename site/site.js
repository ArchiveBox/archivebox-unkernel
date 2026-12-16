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
document.querySelector('#connect')?.addEventListener('click', () => {
  // Only contact a local viewer when the user explicitly requests it.
  const panel = document.createElement('iframe');
  panel.title = 'iDroid';
  panel.src = 'http://127.0.0.1:8080/';
  device.replaceChildren(panel);
});
