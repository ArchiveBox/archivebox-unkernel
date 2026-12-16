import {startXnu} from './web/main.mjs';

const screen = document.querySelector('#screen');
const loading = document.querySelector('.loading');
const chooser = document.querySelector('#choose');
const disk = document.querySelector('#disk');
const boot = document.querySelector('#boot');
const bar = boot.querySelector('progress');
const status = document.querySelector('#status');
const log = document.querySelector('pre');
const restart = document.querySelector('#restart');
const mib = n => (n / 2 ** 20).toFixed(1);
let started;

function emit(kind, data) {
  if (kind === 'out') {
    log.textContent = (log.textContent + data.text).slice(-24000);
    log.scrollTop = log.scrollHeight;
  }
  if (kind === 'status') {
    const {progress} = data;
    // The worker can report a clean exit even when launchd has panicked.
    const text = data.phase === 'done' && log.textContent.includes('initproc failed to start')
      ? 'macOS could not start. Choose a macOS 26.6 disk image.' : data.text;
    status.textContent = text;
    boot.querySelector('small').textContent = text;
    if (progress?.total) {
      bar.max = progress.total;
      bar.value = progress.done;
      const rate = progress.done * 1000 / (performance.now() - started);
      boot.querySelector('small').textContent = `${mib(progress.done)} / ${mib(progress.total)} MiB · ${mib(rate)} MiB/s`;
    } else bar.removeAttribute('value');
  }
  if (kind === 'state' && ['error', 'done'].includes(data.state)) {
    loading.hidden = chooser.hidden = false;
    bar.hidden = true;
  }
  if ((kind === 'gpuFrame' || (kind === 'frame' && data.content)) && !loading.hidden) {
    loading.hidden = true;
    screen.focus();
  }
}

const vm = startXnu({screen, emit, mode: () => 'multi'});
async function run(launch) {
  started = performance.now();
  chooser.hidden = true;
  loading.hidden = boot.hidden = bar.hidden = false;
  restart.hidden = false;
  log.textContent = '';
  try { await launch(); }
  catch (error) {
    emit('state', {state: 'error'});
    emit('status', {text: error.message});
  }
}
chooser.onclick = () => disk.click();
disk.onchange = () => {
  const file = disk.files[0];
  if (file) run(() => vm.bootFile(file));
  disk.value = '';
};
restart.onclick = () => run(() => vm.reboot());
