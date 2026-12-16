import { BaseDisk, bundledBoot, bundledKernelUrl, createKernel, decodeSnapshot, encodeSnapshot, FlushTracker, HttpBase, loadKernelModule } from 'https://cdn.jsdelivr.net/npm/unkernel@0.3.0-261202-b033dc7/dist/web.mjs';
import { fetchArchiveBox } from './http.js?v=2';

let vm;
let ready = false;
let completed = 0;
const steps = 5;
const viewers = new Set();
const startup = {startedAt: Date.now()};
let booting;

// Keep the disk, in-memory image cache, Django process and private vsock in
// one worker. Each viewer gets its own stream ports and the current boot state.
function report(data) {
	Object.assign(startup, data);
	for (const viewer of viewers) viewer.postMessage(data);
}

function reportStatus(status) {
	report({ status, statusAt: Date.now(), completed, steps });
}

async function ethernet() {
	const url = new URL('./ethernet', self.location);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	const socket = new WebSocket(url);
	socket.binaryType = 'arraybuffer';
	await new Promise((resolve, reject) => {
		const timeout = AbortSignal.timeout(5000);
		timeout.addEventListener('abort', () => reject(timeout.reason), { once: true });
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', () => reject(new Error('Could not connect the guest network')), { once: true });
	});
	let kernel;
	socket.addEventListener('message', ({ data }) => kernel?.receiveFrame(new Uint8Array(data)));
	return {
		mac: new Uint8Array([0x52, 0x54, 0x00, 0x12, 0x34, 0x56]),
		attach(deviceKernel) { kernel = deviceKernel; },
		send(frame) {
			if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 1024 * 1024) socket.send(frame);
		},
		close() { socket.close(); },
	};
}

async function getBytes(path, options) {
	const response = await fetch(path, options);
	if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}

function runtimeAsset(path) {
	const url = new URL(path, self.location);
	// Keep the setup script and prefetch ranges aligned with the versioned worker.
	url.search = self.location.search;
	return url;
}

async function prefetchStartup(distro, ranges) {
	let next = 0;
	// Share HttpBase's pending ranges and cached blocks with the guest's own reads.
	await Promise.all(Array.from({ length: 4 }, async () => {
		while (!ready && next < ranges.length) {
			const [start, end] = ranges[next++];
			await distro.read(start, end - start);
		}
	}));
}

async function openGuestImage() {
	const plan = JSON.parse(new TextDecoder().decode(await getBytes(runtimeAsset('./startup-ranges.json'), { cache: 'no-cache' })));
	// Each image stays at an immutable URL while an open guest reads it.
	const artifacts = new URL(`./artifacts/${plan.version}/`, self.location);
	const [image, index] = await Promise.all([
		HttpBase.open(new URL('archivebox.erofs', artifacts).href, { strict: true }),
		getBytes(new URL('archivebox-index.sqlite3.gz', artifacts)),
	]);
	return { plan, image, index };
}

// WebTorrent pieces follow the startup plan, not filesystem order. Fill
// only missing read-only blocks, leaving all in-flight HTTP reads alone.
function shareStartup(distro, plan, prefetch) {
	const blocks = [];
	for (const [start, end] of plan.ranges) {
		for (let pos = start; pos < end; pos += distro.chunkSize) blocks.push(pos / distro.chunkSize);
	}
	const {port1, port2} = new MessageChannel();
	port1.onmessage = ({data}) => {
		if (data.cache) {
			prefetch.then(() => {
				if (!blocks.every(block => distro.chunks.has(block))) return;
				port1.postMessage(new Blob(blocks.map(block => distro.chunks.get(block))));
			}).catch(console.warn);
			return;
		}
		const block = blocks[data.index];
		if (block === undefined || distro.chunks.has(block) || distro.pending.has(block)) return;
		if (data.bytes?.length !== distro.chunkSize) return;
		distro.chunks.set(block, data.bytes);
	};
	viewers.values().next().value?.postMessage({type: 'image-port', version: plan.version}, [port2]);
}

// The shared guest outlives individual viewers. Move just its disk port
// when a tab closes, keeping outstanding block requests in submission order.
let diskOwner, diskPort, template, diskState, diskFailure;
const pending = new Map();
let sequence = 0;
const opened = Promise.withResolvers();

function diskError(error) {
	// Never acknowledge further I/O on a failed or replaced collection.
	diskFailure = error;
	diskPort?.close();
	ready = false;
	opened.reject(error);
	for (const request of pending.values()) request.reject(error);
	pending.clear();
	report({error: String(error)});
}

function attachDisk() {
	if (diskOwner || diskFailure || !template || !viewers.size) return;
	const owner = viewers.values().next().value;
	diskOwner = owner;
	const {port1, port2} = new MessageChannel();
	port1.onmessage = ({data}) => {
		if (diskFailure || diskOwner !== owner) return;
		if (data.error) return diskError(Error(data.error));
		if (data.size) {
			if (diskState && data.state.identity !== diskState.identity) return diskError(Error('ArchiveBox data disk changed'));
			diskState = data.state;
			diskPort = port1;
			opened.resolve(data);
			for (const request of pending.values()) port1.postMessage(request.message);
			return;
		}
		const request = pending.get(data.id);
		pending.delete(data.id);
		if (data.state) diskState = data.state;
		request.resolve(data.bytes);
	};
	owner.postMessage({type: 'data-disk', template}, [port2]);
}

async function dataDisk(module) {
	template = bundledBoot(module).datadisk;
	if (!template) throw Error('Missing Unkernel data disk template');
	attachDisk();
	const {size, flags} = await opened.promise;
	const flushes = new FlushTracker();
	function submit(op, offset, value) {
		if (diskFailure) return Promise.reject(diskFailure);
		const message = {id: ++sequence, op, offset, value};
		return new Promise((resolve, reject) => {
			pending.set(message.id, {message, resolve, reject});
			diskPort?.postMessage(message);
		});
	}
	return {
		size, flags, persistent: true,
		// Unkernel checks the generation synchronously. Its snapshot point
		// drains all I/O first, so the last disk reply includes every write.
		snapshotState: () => diskState,
		snapshotSeal() {
			return {state: diskState, done: submit('seal')};
		},
		async read(offset, views) {
			const bytes = await submit('read', offset, views.reduce((n, v) => n + v.length, 0));
			let start = 0;
			for (const view of views) {
				view.set(bytes.subarray(start, start + view.length));
				start += view.length;
			}
		},
		// A view can reference the entire guest RAM. Copy just the requested blocks.
		write: (offset, views) => submit('write', offset, views.map(view => view.slice())),
		discard: (offset, length) => submit('discard', offset, length),
		writeZeroes: (offset, length) => submit('writeZeroes', offset, length),
		get flushSeq() { return flushes.flushSeq; },
		whenFlushed: after => flushes.whenFlushed(after),
		async flush() {
			const seq = flushes.begin();
			await submit('flush');
			flushes.done(seq);
		},
	};
}

let snapshotFile, saving, savedGeneration;
async function readSnapshot() {
	if (!navigator.storage?.getDirectory) return;
	try {
		const root = await navigator.storage.getDirectory();
		snapshotFile = await root.getFileHandle('archivebox-linux.snapshot', {create: true});
		const file = await snapshotFile.getFile();
		if (!file.size) return;
		reportStatus('Resuming ArchiveBox…');
		const snapshot = decodeSnapshot(new Uint8Array(await file.arrayBuffer()));
		if (snapshot.ttys?.length === 1) return snapshot;
	} catch (error) {
		console.warn('Reading Linux snapshot', error);
	}
}

// Closing a tab can kill its disk worker before pagehide finishes. Save
// once the admin opens and after edits too. A later disk write advances
// Unkernel's generation so stale RAM can never replace a newer collection.
const visible = new Set();
let wake;
function checkpoint(force = false) {
	if (!ready || !diskPort || saving) return;
	if (!snapshotFile) return vm.sync().catch(console.error);
	if (!force && savedGeneration === diskState.gen) return;
	saving = vm.snapshot({
		async commit(snapshot, signal) {
			const bytes = encodeSnapshot(snapshot);
			const stream = await snapshotFile.createWritable();
			try {
				await stream.write(bytes);
				signal.throwIfAborted();
				await stream.close();
				savedGeneration = snapshot.disks[1].gen;
			} catch (error) {
				await stream.abort().catch(() => {});
				throw error;
			}
		},
		// Keep the disk at the saved generation while the last viewer
		// is in the background. A second visible viewer still needs the VM.
		hold() {
			if (visible.size) return 'continue';
			return new Promise(resolve => { wake = () => resolve('continue'); });
		},
	}).catch(error => console.warn('Saving Linux snapshot', error)).finally(() => { saving = wake = null; });
}

async function boot() {
	let slot = performance.now();
	let bytes = 0;
	let distro;
	let kernelBytes = 0;
	const startupChunks = new Map();
	let startupBytes = 0;
	function measure() {
		const now = performance.now();
		const current = kernelBytes + (distro?.stats.bytes ?? 0);
		const speed = (current - bytes) * 1000 / (now - slot);
		// Only completed blocks from this image's startup plan advance the bar.
		// Opportunistic reads outside the plan still count as downloaded bytes.
		let loaded = 0;
		for (const [chunk, size] of startupChunks) if (distro.chunks.has(chunk)) loaded += size;
		report({ bytes: current, speed, loaded, total: startupBytes, measuredAt: Date.now(), completed, steps });
		slot = now;
		bytes = current;
	}
	const timer = setInterval(measure, 400);
	try {
		reportStatus('Downloading the virtual machine…');
		// The WASM download and network handshake do not depend on the guest disk.
		// Pass the response to Unkernel so its SMP selection and byte reporting still apply.
		const [kernel, net, setup, { plan, image, index }] = await Promise.all([
			fetch(bundledKernelUrl).then(response => {
				if (!response.ok) throw new Error(`${bundledKernelUrl}: HTTP ${response.status}`);
				return response;
			}),
			ethernet(),
			getBytes(runtimeAsset('./setup.sh')),
			openGuestImage(),
		]);
		distro = image;
		if (plan.imageSize !== distro.size) throw new Error('The ArchiveBox image does not match its startup ranges');
		for (const [start, end] of plan.ranges) {
			for (let offset = start; offset < end; offset += distro.chunkSize) {
				startupChunks.set(offset / distro.chunkSize, Math.min(distro.chunkSize, end - offset));
			}
		}
		startupBytes = [...startupChunks.values()].reduce((total, size) => total + size, 0);
		measure();
		// Compile once so the disk worker gets the template from this exact kernel.
		const cpus = self.crossOriginIsolated && typeof Worker === 'function' ? Math.min(4, navigator.hardwareConcurrency) : 1;
		reportStatus('Loading Linux kernel in WASM…');
		const module = await loadKernelModule(kernel, {
			smp: cpus > 1, what: 'kernel',
			onProgress(event) { if (event.stage === 'download') kernelBytes = event.loaded; },
		});
		const disk = await dataDisk(module);
		const options = {
			kernel: module,
			memoryMiB: 2048,
			// Shared memory keeps capture workers and Chromium on separate guest CPUs.
			cpus,
			distro: new BaseDisk(distro),
			disks: [disk],
			mounts: { '/mnt/archivebox': { 'setup.sh': setup, 'index.sqlite3.gz': index } },
			net,
			onProgress(event) {
				if (event.stage === 'instantiate') reportStatus('Starting the virtual machine…');
				if (event.stage === 'start') reportStatus('Booting Linux…');
			},
		};
		const restore = await readSnapshot();
		let process;
		if (restore) {
			try {
				// createKernel checks the kernel build, CPUs, mounts, image,
				// collection identity and generation before resuming the guest.
				vm = await createKernel({...options, restore, onProgress: undefined});
				// Replaying the previous boot's terminal would show startup
				// milestones again while the web server is already running.
				process = await vm.attach(restore.ttys[0], {replay: false});
				savedGeneration = restore.disks[1].gen;
			} catch (error) {
				console.warn('Resuming Linux snapshot', error);
				await vm?.stop();
			}
		}
		if (!process) {
			const prefetch = prefetchStartup(distro, plan.ranges);
			prefetch.catch(console.warn);
			shareStartup(distro, plan, prefetch);
			measure();
			vm = await createKernel(options);
			completed = 1;
			reportStatus('Waiting for Linux to accept commands…');
			const configureNetwork = await vm.exec('/bin/sh', ['-ec', `
				ethtool -K eth0 tso off sg off tx off
				printf 'nameserver 1.1.1.1\nnameserver 1.0.0.1\n' > /etc/resolv.conf
			`], { user: 'root' });
			if (configureNetwork.exitCode !== 0) throw new Error(configureNetwork.stderr);
			completed = 2;
			reportStatus('Opening the collection…');
			const guestOrigin = self.location.origin;
			process = await vm.spawn('/bin/bash', ['/mnt/archivebox/setup.sh', guestOrigin], { user: 'root', detachable: true });
		}
		const decoder = new TextDecoder();
		let pending = '';
		process.output.pipeTo(new WritableStream({ write(data) {
			const output = decoder.decode(data, { stream: true });
			console.debug(output);
			if (ready) return;
			// PTY chunks can split a line or a UTF-8 character. Keep only startup milestones in the UI.
			const lines = (pending + output).split(/[\r\n]+/);
			pending = lines.pop().slice(-4096);
			for (const line of lines) {
				if (line.startsWith('ARCHIVEBOX_STARTUP ')) reportStatus(line.slice('ARCHIVEBOX_STARTUP '.length));
				if (line.includes('Starting ArchiveBox webserver')) reportStatus('Starting the web server and workers…');
			}
		} })).catch(console.error);
		await Promise.race([waitForAdmin(), process.ended.then(() => { throw new Error('The ArchiveBox server exited'); })]);
		completed = 4;
		reportStatus('Connecting to ArchiveBox…');
		// Crawls keep writing after the HTTP request has returned. Flush
		// periodically too, since a closing tab can terminate workers immediately.
		setInterval(() => {
			if (!saving && diskPort) vm.sync().catch(console.error);
		}, 5000);
		ready = true;
		completed = 5;
		reportStatus('Ready');
		report({ ready, completed, steps });
	} finally {
		clearInterval(timer);
	}
}

async function waitForAdmin() {
	const signal = AbortSignal.timeout(240_000);
	while (!signal.aborted) {
		try {
			const socket = await vm.connect(5797, { signal });
			await Promise.allSettled([socket.readable.cancel(), socket.writable.close()]);
			return;
		} catch {
			await new Promise(resolve => setTimeout(resolve, 750));
		}
	}
	throw signal.reason;
}

// A phone can join long after the admin has opened. Check the mobile
// credentials on first use, without delaying the web viewer's startup.
let mobileLogin;
async function signIn() {
	const guestOrigin = 'http://live.archivebox.io';
	// Validate the persisted token through the running server. Starting a second
	// Django process on every visit repeats imports and configuration loading.
	const response = await fetchArchiveBox(vm, {
		path: '/api/v1/auth/check_api_token', method: 'POST',
		headers: [['Content-Type', 'application/json']], credentials: false,
		body: new TextEncoder().encode(JSON.stringify({token:'3c15c64f0ad0416bbd7d64f9e7ebd990'})).buffer,
	}, guestOrigin);
	if (!response.ok) throw new Error(`Demo sign-in: HTTP ${response.status}`);
	const authentication = await response.json();
	if (!authentication.success || authentication.username !== 'demo') {
		// This public demo token exists only in the visitor's private browser VM.
		// Use the normal ORM so API authentication and permissions stay intact.
		const result = await vm.exec('/bin/bash', ['-ec', `source /opt/archivebox/env.sh
cd /home/user/archivebox
archivebox shell -c "from django.contrib.auth import get_user_model; from archivebox.api.models import APIToken; APIToken.objects.get_or_create(token='3c15c64f0ad0416bbd7d64f9e7ebd990', defaults={'created_by':get_user_model().objects.get(username='demo'), 'expires':None})"`], {user:'user'});
		if (result.exitCode !== 0) throw new Error(result.stderr);
	}
}

async function receive({ data, ports: [port], currentTarget: viewer }) {
	if (data.type === 'boot' || data.type === 'visibility') {
		if (data.hidden) visible.delete(viewer);
		else {
			visible.add(viewer);
			wake?.();
		}
		if (data.type === 'visibility') {
			if (!visible.size) checkpoint(true);
			return;
		}
		viewers.add(viewer);
		attachDisk();
		viewer.postMessage(startup);
		if (!booting) {
			const run = async () => {
				try { await boot(); }
				catch (error) { report({error: String(error)}); throw error; }
			};
			// The lock also excludes older, dedicated workers during upgrades.
			booting = navigator.locks ? new Promise((resolve, reject) => {
				navigator.locks.request('archivebox-live', async () => {
					await run();
					resolve();
					await vm.exited;
				}).catch(reject);
			}) : run();
			booting.catch(console.error);
		}
		return;
	}
	if (data.type === 'disk-error' && viewer === diskOwner) return diskError(Error(data.error || 'ArchiveBox disk worker failed'));
	if (data.type === 'detach') {
		viewers.delete(viewer);
		visible.delete(viewer);
		if (viewer === diskOwner) {
			diskPort?.close();
			diskOwner = diskPort = null;
			attachDisk();
		}
		viewer.close();
		if (!visible.size && viewers.size) checkpoint(true);
		return;
	}
	if (data.type === 'gateway-port' && port) {
		try {
			await booting;
			await (mobileLogin ??= signIn());
			const {connectAndroid} = await import('./relay.js?v=4');
			connectAndroid(vm, port);
			viewer.postMessage({androidReady:true});
		} catch (error) {
			viewer.postMessage({error:String(error)});
		}
		return;
	}
	if (data.type === 'admin-ready') return checkpoint();
	if (data.type !== 'archivebox-request' || !port) return;
	try {
		if (!ready) throw new Error('ArchiveBox is starting');
		const response = await fetchArchiveBox(vm, data);
		// A refresh immediately after a successful edit must see the edit.
		if (!['GET', 'HEAD', 'OPTIONS'].includes(data.method) && response.status < 400) {
			await vm.sync();
			checkpoint();
		}
		response.headers.delete('Set-Cookie');
		port.postMessage({
			body: response.body,
			status: response.status,
			statusText: response.statusText,
			headers: [...response.headers],
		}, response.body ? [response.body] : []);
	} catch {
		port.postMessage({ unavailable: true });
	} finally {
		port.close();
	}
}

if ('onconnect' in self) {
	self.onconnect = ({ports: [port]}) => { port.onmessage = receive; };
} else {
	self.onmessage = receive;
}
