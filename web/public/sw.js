// On a phone, the studio is only there while the computer is awake, Brozzle runs and Tailscale is on. When it isn't, pages
// say so and what to check, instead of the browser's own error. The page itself keeps
// the speech model a person downloaded, in a cache of its own that updates leave alone.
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
			.then((names) => Promise.all(names.filter((name) => name.startsWith("brozzle-offline-") && name !== KEPT).map((name) => caches.delete(name))))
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
// app that shows none. An alert of the print watcher brings what the camera saw and Pause, where the browser shows them.
self.addEventListener("push", (event) => {
	const notice = event.data?.json() ?? {};
	event.waitUntil(
		(async () => {
			const alert = notice.alert && { actions: [{ action: "pause", title: "Pause" }], requireInteraction: true, image: await picture(notice.alert) };
			await self.registration.showNotification(notice.title ?? "Brozzle", {
				body: notice.body,
				tag: notice.tag,
				renotify: !!notice.tag,
				icon: "/icon-180.png",
				badge: "/icon-180.png",
				data: { url: notice.url ?? "/", alert: notice.alert },
				...alert,
			});
		})(),
	);
});
/** A push carries about 4 KB, so the picture comes from the studio, with this browser's sign-in. */
async function picture(id) {
	try {
		const response = await fetch(`/api/alerts/${id}.jpg`, { signal: AbortSignal.timeout(4000) });
		if (!response.ok) return undefined;
		const bytes = new Uint8Array(await response.arrayBuffer());
		let text = "";
		for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
		return `data:image/jpeg;base64,${btoa(text)}`;
	} catch {
		return undefined;
	}
}
// Pause is the person's tap, sent as the Printing page's Pause would be. Any other tap opens the page the notification
// is about, in the app's window when one is open.
self.addEventListener("notificationclick", (event) => {
	const { notification } = event;
	notification.close();
	const { url = "/", alert } = notification.data ?? {};
	if (event.action === "pause" && alert) return void event.waitUntil(pause(alert, notification.tag));
	const target = new URL(url, self.location.origin).href;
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
async function pause(alert, tag) {
	const response = await fetch("/api/alerts/pause", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ id: alert }),
	}).catch(() => undefined);
	const answer = await response?.json().catch(() => ({}));
	await self.registration.showNotification(response?.ok ? "Paused" : "Not paused", {
		body: response?.ok
			? "Look at the printer, then resume or stop the print there."
			: (answer?.error ?? "The studio can't be reached. Open Brozzle to pause it."),
		tag,
		icon: "/icon-180.png",
		data: { url: "/prints" },
	});
}
