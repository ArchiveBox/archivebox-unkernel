const server = document.getElementById('server');
const loading = document.querySelector('.loading');
const startedAt = performance.now();
const state = {android: {text: 'Preparing browser…'}, server: {status: 'Preparing server…'}};
const leaving = new AbortController();
const {signal} = leaving;
let running;
let stopped = false;
let readyServer;
const serverReady = new Promise(resolve => { readyServer = resolve; });
const rows = Object.fromEntries(['android', 'server'].map(name => {
  const row = document.getElementById(`${name}-progress`);
  return [name, {bar: row.querySelector('progress'), status: row.querySelector('span'), detail: row.querySelector('small'), phase: '', since: startedAt}];
}));
const mb = bytes => `${(bytes / 1e6).toFixed(1)} MB`;
function render() {
  if (stopped) return;
  for (const name of ['android', 'server']) {
    const data = state[name], row = rows[name];
    const phase = data.text || data.status;
    if (phase !== row.phase) { row.phase = phase; row.since = performance.now(); }
    const {loaded = 0, total = 0, speed = 0, completed = 0, steps = 4} = data;
    const downloading = total > 0 && loaded < total;
    const rate = Date.now() - (data.measuredAt || 0) < 2000 ? speed : 0;
    row.status.textContent = `${name === 'android' ? 'Android' : 'Server'} · ${phase}`;
    // Only transferred bytes or completed operations advance a bar. CPU
    // phases show elapsed time without inventing a percent or an ETA.
    row.bar.value = data.ready ? 1 : total > 0 ? Math.min(1, loaded / total) : completed / steps;
    row.detail.textContent = (total > 0 ? `${mb(loaded)} / ${mb(total)}` : `${completed} / ${steps} steps`)
      + (data.cached ? ` · ${mb(data.cached)} cached` : '')
      + (downloading && rate > 0 ? ` · ${mb(rate)}/s${rate > 0 ? ` · ~${Math.ceil((total-loaded)/rate)} s remaining` : ''}` : '')
      + ` · ${Math.floor((performance.now() - row.since) / 1000)} s`;
  }
  document.getElementById('loading-elapsed').textContent = `${Math.floor((performance.now()-startedAt)/1000)} s elapsed`;
  if (state.android.ready && state.server.ready) loading.hidden = true;
}
function failed(error) {
  if (signal.aborted) return;
  stopped = true;
  console.error(error);
  loading.hidden = false;
  rows.android.status.textContent = `Android · ${error.message || error}`;
  clearInterval(clock);
}
addEventListener('message', ({source, origin, data}) => {
  if (signal.aborted || source !== server.contentWindow || origin !== 'https://vm.archivebox.io') return;
  if (data?.type === 'archivebox-progress') {
    state.server = {...state.server, ...data};
    if (data.androidReady) { state.server.ready = true; readyServer(); }
    if (data.error) failed(data.error);
    render();
  }
  if (data?.type === 'archivebox-gateway-ready') gatewayReady();
});
let gatewayReady;
const gatewayAvailable = new Promise(resolve => { gatewayReady = resolve; });
async function openGateway() {
  await gatewayAvailable;
  if (signal.aborted) return;
  const {port1, port2} = new MessageChannel();
  server.contentWindow.postMessage({type: 'gateway-port'}, 'https://vm.archivebox.io', [port2]);
  const moduleURL = new URL('./android.js', import.meta.url);
  moduleURL.search = new URL(import.meta.url).search;
  const {startAndroid} = await import(moduleURL.href);
  running = await startAndroid(document.getElementById('android'), port1, data => {
    state.android = {...data, ready: data.text === 'Ready', measuredAt: Date.now()};
    render();
  }, serverReady, signal);
  window.archiveboxAndroid = running;
}
const clock = setInterval(render, 250);
render();
let sample = {frames: 0, at: performance.now()};
const performanceClock = setInterval(() => {
  if (!running) return;
  const {perf} = running, now = performance.now();
  const fps = (perf.frames - sample.frames) * 1000 / (now - sample.at);
  sample = {frames: perf.frames, at: now};
  const latency = perf.tap === null ? '—' : perf.firstFrameMs === null ? `${Math.round(now-perf.tap)}+` : Math.round(perf.firstFrameMs);
  document.getElementById('performance').textContent = `${fps.toFixed(1)} FPS · tap → first frame ${latency} ms`;
}, 1000);

// The disposable phone snapshot can be replaced immediately. Never steal
// the Linux collection lock: every viewer stays attached to the same server.
addEventListener('pagehide', () => leaving.abort(), {once: true});
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
server.src = 'https://vm.archivebox.io/runtime/?android=1';
navigator.locks.request('kwdisk:android', {steal: true}, () => {
  signal.throwIfAborted();
  state.android = {text: 'Connecting to server…'};
  render();
  openGateway().catch(failed);
  return new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
}).catch(error => {
  if (error.name !== 'AbortError') return failed(error);
  // Stealing a Web Lock rejects the previous request but does not stop
  // its worker. Cancel pending restores and detach that worker explicitly.
  leaving.abort();
  stopped = true;
  clearInterval(clock);
  clearInterval(performanceClock);
  running = window.archiveboxAndroid = null;
  server.remove();
  // Returning to a displaced tab must not take the phone back by itself.
  const resume = document.createElement('button');
  resume.type = 'button';
  resume.textContent = 'Resume here';
  resume.addEventListener('click', () => location.reload(), {once: true});
  loading.replaceChildren('(another tab took over)', resume);
  loading.hidden = false;
});
