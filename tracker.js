import {createHash} from 'node:crypto';
import {open, readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {basename, join} from 'node:path';
import bencode from 'bencode';
import {WebSocketServer} from 'ws';

const root = '/srv/runtime';
const json = async path => JSON.parse(await readFile(join(root, path)));
const pieceLength = 256 * 1024;
const hash = (data, algorithm = 'sha1') => createHash(algorithm).update(data).digest();

// Publish metadata only for the bytes Live actually downloads. In particular,
// Android caches just the front of the disk, and Linux reads disjoint ranges.
async function image(file, ranges, expected) {
  const fd = await open(join(root, file));
  const pieces = [], checksums = [], digest = createHash('sha256');
  let length = 0;
  try {
    const buffer = Buffer.alloc(pieceLength);
    for (const [start, end] of ranges) {
      if (length % pieceLength) throw Error('Unaligned image ranges');
      for (let pos = start; pos < end; pos += pieceLength) {
        const part = buffer.subarray(0, end - pos);
        if ((await fd.read(part, 0, part.length, pos)).bytesRead !== part.length) throw Error('Incomplete image');
        pieces.push(hash(part));
        // Linux consumes individual blocks before the full download finishes.
        if (!expected) checksums.push(hash(part, 'sha256').toString('hex'));
        digest.update(part);
        length += part.length;
      }
    }
  } finally { await fd.close(); }
  const sha256 = digest.digest('hex');
  if (expected && sha256 !== expected) throw Error('Image checksum mismatch');
  const info = {name: basename(file), length, 'piece length': pieceLength, pieces: Buffer.concat(pieces), private: 1};
  const torrent = bencode.encode({info, announce: 'wss://vm.archivebox.io/runtime/tracker'});
  return {file, sha256, length, checksums, infoHash: hash(bencode.encode(info)).toString('hex'),
    torrent: Buffer.from(torrent).toString('base64')};
}

const android = [];
let linux, version;
async function refresh() {
  const plan = await json('startup-ranges.json');
  if (version !== plan.version && plan.ranges.length) {
    linux = await image('artifacts/' + plan.version + '/archivebox.erofs', plan.ranges);
    version = plan.version;
  }
}
await refresh().catch(console.error);
// Re-read the active plan after the updater atomically switches releases.
setInterval(() => refresh().catch(console.error), 60000);
const profile = JSON.parse(await readFile('./android/profile.json'));
const base = new URL(profile.base).pathname.slice('/runtime/'.length);
async function loadAndroid() {
  const {kernel, distro} = await json(base + 'runtime.json');
  const {snapshot, data} = await json(base + 'manifest.json');
  for (const part of [kernel, distro.front, snapshot, data]) {
    android.push(await image(join(base, part.file), [[0, part.size]], part.sha256));
  }
}
await loadAndroid().catch(error => { if (error.code !== 'ENOENT') console.error(error); });

const images = () => linux ? [linux, ...android] : android;
const server = createServer((request, response) => {
  if (request.url !== '/runtime/torrents') return response.writeHead(404).end();
  response.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': 'https://live.archivebox.io'});
  response.end(JSON.stringify(images()));
});

// WebTorrent multiplexes several swarms onto one WebSocket. Relay only
// offers and answers between viewers of the same published image.
const tracker = new WebSocketServer({server, path: '/runtime/tracker', maxPayload: 128 * 1024,
  verifyClient: ({origin}) => origin === 'https://live.archivebox.io' && tracker.clients.size < 256});
tracker.on('connection', socket => {
  socket.on('error', () => socket.terminate());
  socket.swarms = new Map();
  socket.on('message', message => {
    let data;
    try { data = JSON.parse(message); } catch { return socket.close(); }
    if (data?.action !== 'announce') return;
    const {info_hash, peer_id, offers, answer, offer_id, to_peer_id} = data;
    if (typeof info_hash !== 'string' || info_hash.length !== 20 || typeof peer_id !== 'string' || peer_id.length !== 20) return;
    const id = Buffer.from(info_hash, 'latin1').toString('hex');
    if (!images().some(image => image.infoHash === id)) return;
    if (data.event === 'stopped') return socket.swarms.delete(id);
    socket.swarms.set(id, peer_id);
    const peers = [...tracker.clients].filter(other => other !== socket && other.swarms.has(id) && other.bufferedAmount < 131072);
    const reply = {action: 'announce', info_hash, peer_id};
    if (answer) {
      const target = peers.find(other => other.swarms.get(id) === to_peer_id);
      target?.send(JSON.stringify({...reply, offer_id, answer}));
    } else {
      socket.send(JSON.stringify({action: 'announce', info_hash, interval: 60}));
      if (!Array.isArray(offers)) return;
      for (const item of offers.slice(0, 5)) {
        if (!peers.length || !item?.offer) break;
        const [target] = peers.splice(Math.floor(Math.random() * peers.length), 1);
        target.send(JSON.stringify({...reply, offer_id: item.offer_id, offer: item.offer}));
      }
    }
  });
});
server.listen(8129, '127.0.0.1');
