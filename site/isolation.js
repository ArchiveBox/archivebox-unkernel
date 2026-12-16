self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
	// Workers require the same embedder policy as the isolated document.
	// Applying it only to navigation makes Chromium reject the Android worker.
	if (new URL(event.request.url).origin !== self.location.origin) return;
	event.respondWith((async () => {
		// Revalidate the HTML that selects the versioned scripts on each visit.
		const response = event.request.mode === 'navigate'
			? await fetch(event.request, {cache: 'no-cache'})
			: await fetch(event.request);
		const headers = new Headers(response.headers);
		const origin = 'https://vm.archivebox.io';
		headers.set('Cross-Origin-Opener-Policy', 'same-origin');
		headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
		headers.set('Permissions-Policy', `cross-origin-isolated=(self "${origin}")`);
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	})());
});
