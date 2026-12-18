// The studio's notifications as the Mac's own. What a phone gets as a push, the app hears on the studio's notice stream,
// signed in as its window is, and shows while it runs, also with the window closed.
import { net, Notification, session } from "electron";

/** The notices in a piece of an event stream, and what is left of it for the next piece. */
function readNotices(text) {
	const blocks = text.split("\n\n");
	const rest = blocks.pop();
	const notices = blocks.flatMap((block) => {
		const lines = block.split("\n");
		const data = lines.find((line) => line.startsWith("data: "));
		if (!lines.includes("event: notice") || !data) return [];
		try {
			return [JSON.parse(data.slice(6))];
		} catch {
			return [];
		}
	});
	return { notices, rest };
}

/**
 * Follows the studio at `origin` until the returned function is called. `open(path)` shows a page of it, and
 * `pause(alert)` pauses the print of a watcher's alert, for the person's click on Pause.
 */
export function followNotices(origin, open, pause) {
	let stopped = false;
	let request;
	let timer;
	// A notification that is collected can't be clicked any more.
	const showing = new Set();
	const show = ({ title, body, url, alert }) => {
		if (!Notification.isSupported()) return;
		const isAlert = typeof alert === "string" && /^[a-f0-9-]{36}$/.test(alert);
		const notification = new Notification({ title, body, ...(isAlert && { actions: [{ type: "button", text: "Pause" }] }) });
		showing.add(notification);
		notification.on("click", () => open(typeof url === "string" && url.startsWith("/") ? url : "/"));
		if (isAlert) notification.on("action", () => pause(alert));
		notification.on("close", () => showing.delete(notification));
		notification.show();
	};
	const again = () => {
		if (!stopped) timer = setTimeout(connect, 10_000);
	};
	function connect() {
		let text = "";
		let ended = false;
		const end = () => {
			if (ended) return;
			ended = true;
			again();
		};
		request = net.request({ url: new URL("/api/notifications/stream", origin).href, session: session.defaultSession, useSessionCookies: true });
		request.on("response", (response) => {
			if (response.statusCode !== 200) return response.on("data", () => {}).on("end", end);
			response.on("data", (chunk) => {
				const read = readNotices(text + chunk.toString("utf8"));
				text = read.rest;
				read.notices.forEach(show);
			});
			response.on("end", end);
			response.on("error", end);
		});
		request.on("error", end);
		request.end();
	}
	connect();
	return () => {
		stopped = true;
		clearTimeout(timer);
		request?.abort();
	};
}
