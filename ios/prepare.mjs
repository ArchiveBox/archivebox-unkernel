import {readFileSync, writeFileSync} from 'node:fs';

// The upstream panel starts after firmware setup. Bring it up before the
// download so the same local iframe can report progress and display iOS.
const entry = 'docker/entrypoint.sh';
const viewer = 'docker/web-panel.py';
let startup = readFileSync(entry, 'utf8');
const start = startup.indexOf('if [ "$WEB_PORT"');
const end = startup.indexOf('if [ "$#"');
if (start < 0 || end < start) throw Error('iDroid viewer missing');
const serve = startup.slice(start, end);
startup = startup.replace(serve, '').replace('mkdir -p "$FW_DIR"', 'mkdir -p "$FW_DIR"\n' + serve);
writeFileSync(entry, startup);

let panel = readFileSync(viewer, 'utf8');
// Read the same sizes as the firmware downloader. Partial files are
// renamed after CRC checks and removed after the filesystem is prepared.
panel = panel.replace('import argparse', `import argparse
from pathlib import Path
from runpy import run_path

def download():
    if Path("/data/root/.system-volume").exists():
        return None
    members = run_path("/opt/idroid/docker/fetch-firmware.py")["DEVICES"]["iPhone14,7"]["members"]
    done = 0
    for name in members:
        file = Path("/data/firmware") / Path(name).name
        for path in (file, Path(str(file) + ".part")):
            try:
                done += path.stat().st_size
                break
            except FileNotFoundError:
                continue
    return [done, sum(members.values())]
`).replace('"connected": bridge.connected,', '"download": download(), "connected": bridge.connected,');
panel = panel.replace('</style>', `
  #stage { min-width: min(92vw, 270px); min-height: 42vh }
  #status { flex-direction: column; gap: 12px; font-size: 14px }
  progress { accent-color: #9b2854; width: 100% }
  @media (max-width: 500px) {
    body { gap: 6px }
    #screen { max-height: calc(100vh - 104px) }
    .bar { gap: 4px }
    button { font-size: 11px; padding: 6px }
    .meta { font-size: 10px; text-align: center }
  }
</style>`).replace('const img =', `
parent.postMessage('idroid-ready', 'https://live.archivebox.io');
const img =`).replace('if (s.frames > 0) {', `if (s.download) {
      const [done,total] = s.download;
      const progress = document.createElement('progress');
      progress.max = total;
      progress.value = done;
      const mb = n => (n / 1e6).toFixed(0) + ' MB';
      statusEl.replaceChildren(done < total ? 'Downloading iOS' : 'Preparing iOS', progress, mb(done) + ' / ' + mb(total));
    } else if (s.frames > 0) {`)
  .replace('Booting iOS... waiting for backboardd panel link (port 27042)', 'Starting iOS…')
  .replace('Waiting for backboardd...', 'Waiting for the display…')
  .replace('Connected to panel link; waiting for first iOS frame...', 'Starting the display…')
  .replace('Booting iOS... waiting for backboardd framebuffer', 'Starting iOS…');
// Chromium displays the first multipart JPEG only when it sees the next
// boundary. Finish each frame immediately, including a motionless home screen.
panel = panel.replace('last_seq = -1', 'self.wfile.write(b"--frame\\r\\n")\n                last_seq = -1')
  .replace('b"--frame\\r\\nContent-Type:', 'b"Content-Type:')
  .replace('+ jpg\n                            + b"\\r\\n"', '+ jpg\n                            + b"\\r\\n--frame\\r\\n"');
writeFileSync(viewer, panel);
