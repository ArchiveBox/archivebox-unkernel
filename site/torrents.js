import WebTorrent from './webtorrent.min.js';

const runtime = 'https://vm.archivebox.io/runtime/';
const pieceLength = 256 * 1024;
const images = new Map();
const client = new WebTorrent({dht: false, lsd: false, webSeeds: false, maxConns: 5, uploadLimit: 2 * 1024 ** 2});
client.on('error', console.warn);
addEventListener('pagehide', () => client.destroy(), {once: true});

// Cache Storage already owns the large snapshots. Read slices of its Blob
// on demand instead of allocating a second copy or opening a writable VM disk.
function join(image, blob, receive) {
  const pieces = new Map();
  const store = {
    chunkLength: pieceLength,
    get(index, options, callback) {
      if (typeof options === 'function') { callback = options; options = {}; }
      const {offset = 0, length = pieceLength} = options ?? {};
      const start = index * pieceLength + offset;
      if (blob) {
        blob.slice(start, start + length).arrayBuffer().then(bytes => callback(null, new Uint8Array(bytes)), callback);
      } else {
        const piece = pieces.get(index);
        queueMicrotask(() => piece ? callback(null, piece.subarray(offset, offset + length)) : callback(new Error('Missing piece')));
      }
    },
    put(index, bytes, callback) {
      pieces.set(index, bytes);
      queueMicrotask(callback);
    },
    close(callback) { pieces.clear(); callback(); },
  };
  const metadata = Uint8Array.from(atob(image.torrent), c => c.charCodeAt(0));
  // Seeders only need to answer offers. Creating offers for every cached
  // image would connect idle seeders to one another on every announce.
  const torrent = client.add(metadata, {preloadedStore: store, storeCacheSlots: 0, deselect: true,
    getAnnounceOpts: () => ({numwant: blob ? 0 : 2})});
  torrent.on('error', console.warn);
  if (!blob) {
    // HTTPS streams from the beginning. Ask peers for the other end so the
    // two can meet without ever waiting for a tracker or a slow connection.
    // WebTorrent merges adjacent selections. Keep only one window active
    // so it cannot reorder the entire download back to the HTTP direction.
    let end = Math.ceil(image.length / pieceLength);
    let pending = 0;
    function selectTail() {
      if (!end) return;
      pending = Math.min(4, end);
      torrent.select(end - pending, end - 1);
      end -= pending;
    }
    torrent.once('ready', selectTail);
    torrent.on('verified', index => {
      receive(index, pieces.get(index));
      if (--pending === 0) selectTail();
    });
  }
  image.swarm = torrent;
}

async function seed(image) {
  const response = await image.cache.match(image.key);
  if (!response || client.destroyed) return;
  const blob = await response.blob();
  if (blob.size !== image.length || client.destroyed) return;
  image.swarm?.destroy();
  // WebTorrent checks the store against the origin's piece hashes before
  // announcing it. Never trust cache membership alone as proof of content.
  join(image, blob);
}

async function start() {
  const response = await fetch(runtime + 'torrents', {credentials: 'omit'});
  if (!response.ok) throw Error('Image metadata: HTTP ' + response.status);
  for (const image of await response.json()) {
    const linux = image.file.startsWith('artifacts/');
    image.cache = await caches.open(linux ? 'archivebox-live-v1' : 'archivebox-wasmdroid-v1');
    image.key = runtime + image.file + '?sha256=' + image.sha256;
    images.set(image.key, image);
    await seed(image);
  }
}
const ready = start().catch(console.warn);

export async function download(key, receive) {
  await ready;
  const image = images.get(key);
  if (image && !client.destroyed && !image.swarm) join(image, null, receive);
}

export async function cached(key) {
  await ready;
  const image = images.get(key);
  if (image) await seed(image);
}

export async function linux(port, version) {
  await ready;
  const image = [...images.values()].find(image => image.file === 'artifacts/' + version + '/archivebox.erofs');
  if (!image || client.destroyed) return;
  async function send(index, bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    if (hex === image.checksums[index]) port.postMessage({index, bytes});
  }
  if (image.swarm) {
    const torrent = image.swarm;
    const read = index => torrent.store.get(index, (error, bytes) => { if (!error) void send(index, bytes); });
    torrent.on('verified', read);
    for (let index = 0; index < image.checksums.length; index++) {
      if (torrent.bitfield?.get(index)) read(index);
    }
    return;
  }
  port.onmessage = async ({data}) => {
    if (!(data instanceof Blob) || data.size !== image.length) return;
    // Replace stale boot ranges only after the new snapshot fits in the cache.
    await image.cache.put(image.key, new Response(data));
    for (const key of await image.cache.keys()) {
      if (key.url !== image.key) await image.cache.delete(key);
    }
    await cached(image.key);
    port.close();
  };
  join(image, null, send);
  port.postMessage({cache: true});
}
