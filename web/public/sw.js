// On a phone, the studio is only there while the computer is awake, Brozzle runs and Tailscale is on. When it isn't, pages
// say so and what to check, instead of the browser's own error. Nothing else is kept on the phone.
const KEPT = "brozzle-offline-1";
const OFFLINE = ["/offline.html", "/icon.svg"];

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(KEPT)
			.then((cache) => cache.addAll(OFFLINE))
			.then(() => self.skipWaiting()),
	);
});
self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((names) => Promise.all(names.filter((name) => name !== KEPT).map((name) => caches.delete(name))))
			.then(() => self.clients.claim()),
	);
});
self.addEventListener("fetch", (event) => {
	const { request } = event;
	const offline = () => caches.match(request.mode === "navigate" ? "/offline.html" : request);
	// Tailscale answers 502 while the studio itself isn't running.
	const answered = (response) => (response.status === 502 || response.status === 504 ? offline() : response);
	if (request.mode === "navigate" || OFFLINE.includes(new URL(request.url).pathname)) event.respondWith(fetch(request).then(answered, offline));
});
