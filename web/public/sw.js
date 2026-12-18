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

// A notification from the studio itself, encrypted for this browser. Each push shows one: iOS stops the pushes of an
// app that shows none.
self.addEventListener("push", (event) => {
	const notice = event.data?.json() ?? {};
	event.waitUntil(
		self.registration.showNotification(notice.title ?? "Brozzle", {
			body: notice.body,
			tag: notice.tag,
			renotify: !!notice.tag,
			icon: "/icon-180.png",
			badge: "/icon-180.png",
			data: { url: notice.url ?? "/" },
		}),
	);
});
// A tap opens the page the notification is about, in the app's window when one is open.
self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const target = new URL(event.notification.data?.url ?? "/", self.location.origin).href;
	event.waitUntil(
		(async () => {
			const windows = await self.clients.matchAll({ type: "window" });
			const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
			if (!open) return self.clients.openWindow(target);
			await open.focus();
			if (open.url !== target) await open.navigate(target).catch(() => self.clients.openWindow(target));
		})(),
	);
});
