// Settings → Devices: notifications on this device, sent by the studio itself with Web Push.
import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { attempt, device, request } from "./portal-common.ts";

const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Why this browser can't get the studio's notifications, in a line. Nothing when it can. */
function obstacle(): string | undefined {
	if (window.brozzleDesktop) return "The Brozzle app shows these on this Mac by itself while it runs.";
	if (location.protocol !== "https:") return "Notifications need the studio’s HTTPS address. Open it there to turn them on.";
	if (isApple() && !isInstalled())
		return "On iPhone and iPad they work only in Brozzle on the Home Screen, on iOS 16.4 or later: Share → Add to Home Screen, then open it from there.";
	if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
		return isApple() ? "This needs iOS 16.4 or later." : "This browser can’t get notifications.";
	if (Notification.permission === "denied") return "Notifications are blocked for this site. Allow them in the browser’s settings, then come back.";
	return undefined;
}

const bytes = (base64url: string) => Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
const current = async () =>
	Notification.permission === "granted" ? ((await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription()) ?? null) : null;
const tell = (signal: AbortSignal, subscription: PushSubscription) =>
	request(signal, "/api/notifications/subscribe", { subscription: subscription.toJSON(), device: device(navigator.userAgent) });

const Change = UiSchema.TaggedEnum({
	Settled: { on: Schema.Boolean, note: Schema.String },
	Failed: { error: Schema.String },
	/** The switch was pressed. `permission` is the browser's answer when it asked, null when turning off. */
	Pressed: { permission: Schema.NullOr(Schema.String) },
	Test: {},
});

/** The studio forgets a device that signed out or that its push service gave up on. Being here, it is signed in again. */
const Load = Command.make("LoadNotifications", { args: {} }, () =>
	attempt(
		async (signal) => {
			const subscription = await current();
			if (subscription) await tell(signal, subscription);
			return Change.Settled({ on: !!subscription, note: "" });
		},
		({ reason }) => Change.Failed({ error: reason }),
	),
);
const TurnOn = Command.make("TurnOnNotifications", { args: {} }, () =>
	attempt(
		async (signal) => {
			const registration = await navigator.serviceWorker.register("/sw.js");
			await navigator.serviceWorker.ready;
			const { publicKey } = await request<{ publicKey: string }>(signal, "/api/notifications");
			// One made with another studio's key can't be reused.
			await (await registration.pushManager.getSubscription())?.unsubscribe();
			const made = await registration.pushManager
				.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) })
				.catch((error: Error) => Promise.reject(new Error(`This browser couldn’t sign up with its push service: ${error.message}.`)));
			await tell(signal, made);
			return Change.Settled({ on: true, note: "On. Send a test to see one." });
		},
		({ reason }) => Change.Failed({ error: reason }),
	),
);
const TurnOff = Command.make("TurnOffNotifications", { args: {} }, () =>
	attempt(
		async (signal) => {
			const subscription = await current();
			await subscription?.unsubscribe();
			if (subscription) await request(signal, "/api/notifications/unsubscribe", { endpoint: subscription.endpoint });
			return Change.Settled({ on: false, note: "" });
		},
		({ reason }) => Change.Failed({ error: reason }),
	),
);
const SendTest = Command.make("SendTestNotification", { args: {} }, () =>
	attempt(
		async (signal) => {
			const subscription = await current();
			if (!subscription) return Change.Settled({ on: false, note: "" });
			await request(signal, "/api/notifications/test", { endpoint: subscription.endpoint });
			return Change.Settled({ on: true, note: "Sent. It shows up in a few seconds." });
		},
		({ reason }) => Change.Failed({ error: reason }),
	),
);

/** A browser asks for permission only while the tap that asked is being handled, and iOS checks that strictly. */
const AskOnPress = Mount.makeStream("AskOnPress", {}, (button: HTMLButtonElement) =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const press = () => {
					if (button.disabled) return;
					if (button.getAttribute("aria-checked") === "true") return void Queue.offerUnsafe(queue, Change.Pressed({ permission: null }));
					void Notification.requestPermission().then((permission) => Queue.offerUnsafe(queue, Change.Pressed({ permission })));
				};
				button.addEventListener("click", press);
				return () => button.removeEventListener("click", press);
			}),
			(stop) => Effect.sync(stop),
		),
	),
);

export const Notifications = Html.component({
	name: "Notifications",
	message: Change,
	restore: false,
	model: Schema.Struct({ on: Schema.Boolean, busy: Schema.Boolean, note: Schema.String, error: Schema.String }),
}).make({
	init: ($) => {
		const ready = $.set({ on: false, busy: !obstacle(), note: "", error: "" });
		return obstacle() ? ready : ready.run(Load.make({}));
	},
	update: {
		Settled: ($, { on, note }) => $.evolve({ on, note, busy: false, error: "" }),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
		Pressed: ($, { permission }) => {
			if ($.model.busy) return $.model;
			const working = $.evolve({ busy: true, note: "", error: "" });
			if (permission === null) return working.run(TurnOff.make({}));
			if (permission === "granted") return working.run(TurnOn.make({}));
			return $.evolve({ error: obstacle() ?? "Notifications weren’t allowed. Allow them for this site, then try again." });
		},
		Test: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, note: "", error: "" }).run(SendTest.make({}))),
	},
	view: (h, { on, busy, note, error }) => {
		const blocked = obstacle();
		return h.section.class("notifications").children(
			h.h2("Notifications"),
			h.div.class("memory-mode").children(
				h.div.children(
					h.strong("Notifications on this device"),
					h.p.class("meta").children("When a print finishes, fails or is cancelled, and when a printer stops for filament or an error."),
				),
				!blocked &&
					h.button
						.class("switch")
						.disabled(busy)
						.attrs({ type: "button", role: "switch", "aria-label": "Notifications on this device", "aria-checked": on ? "true" : "false" })
						.onMount(AskOnPress({})),
			),
			on &&
				!blocked &&
				h.div.class("row").children(h.button.class("button").attr("type", "button").disabled(busy).on("click", Change.Test()).children("Send a test")),
			(blocked || error || note) &&
				h.p
					.class(error ? "problem" : "meta")
					.attr("role", "status")
					.children(blocked ?? (error || note)),
		);
	},
});
