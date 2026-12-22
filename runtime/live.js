const loading = document.getElementById('loading');
const status = document.getElementById('status');
const elapsed = document.getElementById('elapsed');
const progress = document.getElementById('progress');
const progressLabel = document.getElementById('progress-label');
const percent = document.getElementById('percent');
const downloaded = document.getElementById('downloaded');
const speed = document.getElementById('speed');
const eta = document.getElementById('eta');
const frame = document.getElementById('admin');
const retry = document.getElementById('retry');
let startedAt = Date.now();
let statusAt = startedAt;
let downloadETA = 0;
let downloadProgress;
const previousStartup = Number(localStorage.getItem('archivebox-live-startup'));
// A cold start of this image took 99 seconds on the reference Chrome run.
const expectedStartup = previousStartup > 0 ? previousStartup : 99_000;
// Cold Chrome runs spent different amounts of time loading the CLI, starting
// workers, and rendering the first admin page. Estimate each step separately.
const stepSeconds = new Map([
	['Preparing the virtual machine…', 5],
	['Downloading the virtual machine…', 10],
	['Loading Linux kernel in WASM…', 5],
	['Resuming ArchiveBox…', 5],
	['Starting the virtual machine…', 5],
	['Booting Linux…', 10],
	['Waiting for Linux to accept commands…', 30],
	['Opening the collection…', 8],
	['Restoring the demo collection…', 8],
	['Creating the demo collection…', 60],
	['Migrating the collection…', 60],
	['Loading ArchiveBox…', 25],
	['Starting the web server and workers…', 25],
	['Opening the admin…', 30],
	['Signing in to ArchiveBox…', 15],
]);
let attemptedLogin = false;
let showingAdmin = false;
let worker;
const android = new URLSearchParams(location.search).get('android') === '1';
const androidOrigin = document.referrer.startsWith('https://android.archivebox.io/')
	? 'https://android.archivebox.io' : 'https://live.archivebox.io';
const clock = setInterval(showTiming, 1000);

function runtimeAsset(path) {
	const url = new URL(path, import.meta.url);
	// The CDN can still have the old worker after an HTML deploy.
	url.search = new URL(import.meta.url).search;
	return url;
}

function adminPath(path) {
	// Check the normalized path too, so a pasted link can't leave the
	// admin via a different origin, a dot segment or a runtime URL.
	if (!path?.startsWith('/')) return;
	let url;
	try { url = new URL(path, location.origin); } catch { return; }
	if (url.origin !== location.origin || url.pathname === '/admin/login/') return;
	if (url.pathname.startsWith('/admin/') || url.pathname === '/add/') {
		return url.pathname + url.search + url.hash;
	}
}

function followAdmin() {
	if (parent === window) return;
	let previous;
	function report() {
		const doc = frame.contentDocument;
		if (!doc || doc.readyState === 'loading') return;
		const path = adminPath(doc.location.pathname + doc.location.search + doc.location.hash);
		if (!path || path === previous) return;
		previous = path;
		parent.postMessage({type: 'archivebox-path', path}, 'https://live.archivebox.io');
	}
	// A new document replaces its Navigation object. Search and sidebar
	// filters also change history in place without loading a new document.
	function watch() {
		frame.contentDocument?.defaultView.navigation?.addEventListener('currententrychange', report);
		report();
	}
	frame.addEventListener('load', watch);
	watch();
	if (!window.navigation) setInterval(report, 300);
}

function showAdmin() {
	if (showingAdmin) return;
	showingAdmin = true;
	showStartup({ status: 'Opening the admin…', statusAt: Date.now() });
	// The web views share the same Django cookie jar. Serialize the initial
	// login so one form submission cannot invalidate a second tab's CSRF token.
	const open = () => new Promise(resolve => {
		let loginPage;
		// The admin may still be fetching assets after Django has rendered a usable document.
		const poll = setInterval(() => {
			const doc = frame.contentDocument;
			if (!doc || doc === loginPage || doc.readyState === 'loading' || doc.URL === 'about:blank') return;
			const form = doc.querySelector('form:has(input[name="username"]):has(input[name="password"])');
			if (!attemptedLogin && doc.location.pathname === '/admin/login/' && form) {
				attemptedLogin = true;
				loginPage = doc;
				showStartup({ status: 'Signing in to ArchiveBox…', statusAt: Date.now() });
				form.elements.username.value = 'demo';
				form.elements.password.value = 'demo';
				// Django's own form carries the CSRF token and creates the normal session.
				form.requestSubmit();
				return;
			}
			if (doc.location.pathname === '/admin/') {
				localStorage.setItem('archivebox-live-startup', String(Date.now() - startedAt));
			}
			clearInterval(poll);
			clearInterval(clock);
			frame.hidden = false;
			loading.hidden = true;
			followAdmin();
			worker.postMessage({type: 'admin-ready'});
			resolve();
		}, 100);
		frame.src = adminPath(new URLSearchParams(location.search).get('path')) || '/admin/';
	});
	if (navigator.locks) navigator.locks.request('archivebox-login', open).catch(failed);
	else open();
}

function showStartup(data) {
	// Forward initial phases and shared-owner updates as well as worker downloads.
	if (android) parent.postMessage({type:'archivebox-progress', ...data}, androidOrigin);
	if (data.error) return failed(data.error);
	if (data.startedAt) startedAt = data.startedAt;
	if (data.status && status.textContent !== data.status) {
		status.textContent = data.status;
		statusAt = data.statusAt ?? Date.now();
	}
	if (data.bytes != null) {
		downloaded.textContent = size(data.bytes);
		speed.textContent = `${size(data.speed)} / s`;
		downloadETA = data.speed > 0 ? (data.measuredAt ?? Date.now()) + (data.total - data.loaded) / data.speed * 1000 : 0;
		if (data.total) downloadProgress = data.loaded / data.total;
	}
	showTiming();
	if (!android && data.ready) showAdmin();
}

function showTiming() {
	const now = Date.now();
	const stepElapsed = Math.max(0, (now - statusAt) / 1000);
	elapsed.textContent = `${Math.floor(stepElapsed)} s`;

	const downloading = downloadProgress < 1;
	const stepEstimate = stepSeconds.get(status.textContent) ?? 30;
	const fraction = stepElapsed / stepEstimate;
	// After the estimate, keep advancing toward completion at a slower rate.
	// Only a real startup event advances to the next step.
	const estimate = fraction <= 1 ? 0.8 * fraction : 1 - 0.2 / fraction;
	const label = downloading ? 'Startup download' : 'Estimated step progress';
	if (progressLabel.textContent !== label) progressLabel.textContent = label;
	progress.value = downloading ? downloadProgress : estimate;
	percent.textContent = `${Math.floor(progress.value * 100)}%`;

	const remaining = Math.max(downloadETA, startedAt + expectedStartup) - now;
	eta.textContent = remaining > 0 ? `~${Math.ceil(remaining / 1000)} s` : '—';
}

async function start() {
	showStartup({status: 'Preparing the virtual machine…'});
	await navigator.serviceWorker.register(runtimeAsset('./sw.js'), { scope: '/', updateViaCache: 'none' });
	await navigator.serviceWorker.ready;
	// Use one stable URL across image refreshes. An open collection continues
	// reading its original immutable image until the last client disconnects.
	const url = new URL('./kernel.js?v=shared10', import.meta.url);
	const options = {type: 'module', name: 'archivebox-live'};
	const shared = typeof SharedWorker === 'function';
	// A reload briefly leaves the VM without a viewer. Keep it available
	// for the new document to reattach its disk instead of cold-booting
	// when background writes have advanced past the last RAM snapshot.
	const owner = shared ? new SharedWorker(url, {...options, extendedLifetime: true}) : new Worker(url, options);
	worker = shared ? owner.port : owner;
	owner.addEventListener('error', event => failed(event.message));
	if (android) {
		addEventListener('message', ({source, origin, data, ports}) => {
			if (source !== parent || origin !== androidOrigin || data?.type !== 'gateway-port' || !ports[0]) return;
			worker.postMessage(data, [ports[0]]);
		});
		parent.postMessage({type:'archivebox-gateway-ready'}, androidOrigin);
	}
	navigator.serviceWorker.addEventListener('message', ({ source, data, ports }) => {
		if (source === navigator.serviceWorker.controller && data?.type === 'archivebox-request') {
			worker.postMessage(data, ports);
		}
	});
	let disk;
	worker.addEventListener('message', ({ data, ports }) => {
		if (data.type === 'data-disk') {
			// Chromium's SharedWorker cannot spawn workers or open OPFS sync
			// handles. Give its disk a dedicated worker owned by one viewer.
			disk = new Worker(runtimeAsset('./disk.js'), {type: 'module', name: 'kwdata'});
			disk.onerror = event => worker.postMessage({type: 'disk-error', error: event.message});
			disk.postMessage(data, ports);
			return;
		}
		if (data.type === 'image-port') {
			if (parent !== window) parent.postMessage(data, 'https://live.archivebox.io', ports);
			return;
		}
		showStartup(data);
	});
	document.addEventListener('visibilitychange', () => {
		worker.postMessage({type: 'visibility', hidden: document.hidden});
	});
	if (shared) worker.start();
	worker.postMessage({type: 'boot', hidden: document.hidden});
	addEventListener('pagehide', () => {
		disk?.terminate();
		worker.postMessage({type: 'detach'});
	}, {once: true});
	addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}

function size(bytes) {
	return bytes && bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}

function failed(error) {
	console.error('ArchiveBox Live', error);
	clearInterval(clock);
	status.textContent = 'ArchiveBox could not start.';
	elapsed.hidden = true;
	progressLabel.parentElement.hidden = true;
	progress.hidden = true;
	retry.hidden = false;
}

start().catch(failed);
