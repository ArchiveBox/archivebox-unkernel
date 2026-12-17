const device = document.querySelector('.device[data-view]');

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
  // Only replace another copy of this view. The collection and the Linux
  // worker are shared between views and must never be stolen.
  const view = new AbortController();
  const {signal} = view;
  addEventListener('pagehide', () => view.abort(), {once: true});
  addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  try {
    await navigator.locks.request('kwdisk:' + device.dataset.view, {steal: true}, async () => {
      if (signal.aborted) return;
      if (device.dataset.view === 'linux') {
        const viewer = device.querySelector('iframe');
        const runtime = new URL('https://vm.archivebox.io/runtime/');
        const path = new URLSearchParams(location.search).get('path');
        if (path) runtime.searchParams.set('path', path);
        addEventListener('message', ({origin, source, data}) => {
          if (origin !== runtime.origin || source !== viewer.contentWindow ||
              data?.type !== 'archivebox-path' || typeof data.path !== 'string') return;
          // The iframe already adds browser history entries. Mirror its current
          // URL without adding another stop to Back or reloading the VM.
          const url = new URL(location.href);
          url.searchParams.set('path', data.path);
          url.search = url.search.replaceAll('%2F', '/');
          if (url.href !== location.href) history.replaceState(history.state, '', url);
        }, {signal});
        viewer.src = runtime;
      } else {
        const module = await import(new URL('./live.js' + new URL(import.meta.url).search, location.href).href);
        if (signal.aborted) return;
        module.start(signal);
      }
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
    });
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
    // A stolen Web Lock rejects the request without stopping its callback.
    // Cancel startup, detach the old viewer and require an explicit reclaim.
    view.abort();
    const prompt = document.createElement('div');
    prompt.className = 'loading';
    prompt.setAttribute('role', 'status');
    const resume = document.createElement('button');
    resume.type = 'button';
    resume.textContent = 'Resume here';
    resume.addEventListener('click', () => location.reload(), {once: true});
    prompt.append('(another tab took over)', resume);
    device.replaceChildren(prompt);
  }
}
if (device) {
  start().catch(error => {
    console.error(error);
    document.querySelector('#problem').textContent = error.message;
    device.hidden = true;
  });
}

// Only a window can own the WebRTC connections. Keep the service workers
// independent so loss of peer discovery cannot interrupt either VM.
if (location.origin === 'https://live.archivebox.io' && window.RTCPeerConnection && !navigator.connection?.saveData) {
  const torrents = import('./torrents.js' + new URL(import.meta.url).search).catch(console.warn);
  addEventListener('message', async ({origin, source, data, ports}) => {
    if (origin !== 'https://vm.archivebox.io' || source !== device?.querySelector('iframe')?.contentWindow ||
        data?.type !== 'image-port' || !ports[0]) return;
    await (await torrents)?.linux(ports[0], data.version);
  });
}
