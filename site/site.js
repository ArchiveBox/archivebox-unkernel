const device = document.querySelector('.device');

async function start() {
  // Workers use shared memory. Pages has no custom headers, so isolate just
  // this OS and keep the picker and coming soon pages outside its scope.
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
if (device && ['linux', 'phone'].includes(device.id)) {
  start().catch(error => {
    console.error(error);
    document.querySelector('#problem').textContent = error.message;
    device.hidden = true;
  });
}
