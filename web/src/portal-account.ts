import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { type Access, attempt, codeField, credentials, date, notice, password, request, submit, wire } from "./portal-common.ts";

const AccountAction = Schema.Literals(["verify", "send-verification", "password"]);
const AccountMessage = UiSchema.TaggedEnum({
	Loaded: { me: wire<Access>() },
	Run: { action: AccountAction },
	Sent: {},
	Failed: { reason: Schema.String },
});
export function Account(root: HTMLElement, endSession: () => void) {
	const Run = Command.make("AccountAction", { args: { action: Schema.NullOr(AccountAction) } }, ({ action }) =>
		attempt(async (signal) => {
			if (action === "send-verification") {
				await request(signal, "/access/send-verification", {});
				root.querySelector<HTMLInputElement>("#verify input")?.focus();
				return AccountMessage.Sent();
			}
			if (action) await request(signal, "/access/" + action, credentials(root, action));
			if (action === "password") {
				endSession();
				return Component.noop;
			}
			return AccountMessage.Loaded({ me: await request<Access>(signal, "/access") });
		}, AccountMessage.Failed),
	);
	return Html.component({
		name: "Account",
		message: AccountMessage,
		restore: false,
		model: Schema.Struct({ me: Schema.NullOr(wire<Access>()), busy: Schema.Boolean, sent: Schema.Boolean, status: Schema.String }),
	}).make({
		init: ($) => $.set({ me: null, busy: false, sent: false, status: "" }).run(Run.make({ action: null })),
		update: {
			Loaded: ($, { me }) => $.evolve({ me, busy: false, sent: false }),
			Run: ($, { action }) =>
				$.model.busy ? $.model : $.evolve({ busy: true, status: "", sent: action !== "send-verification" && $.model.sent }).run(Run.make({ action })),
			Sent: ($) => $.evolve({ sent: true, busy: false }),
			Failed: ($, { reason }) => $.evolve({ busy: false, status: reason }),
		},
		view: (h, { me, busy, sent, status }) => {
			if (!me) return notice(h, status);
			if (!me.password)
				return h.p.children(
					"This studio has no password. Phones and other computers sign in with a code from ",
					h.a.attr("href", "/devices").children("Devices"),
					".",
				);
			return h.div.children(
				notice(h, status),
				h.div.attr("id", "view").children(
					h.h2(me.name ?? ""),
					h.p.children(me.email, me.mail && me.verified && h.small(" · Verified")),
					me.mail &&
						!me.verified &&
						h.section
							.key("verify")
							.attr("id", "verification")
							.children(
								h.h2("Verify your email"),
								h.p("Verify your address to recover your password by email."),
								h.form
									.attr("id", "verify")
									.on("submit", AccountMessage.Run({ action: "verify" }))
									.children(codeField(h, "Verification code"), submit(h, "Verify email", busy)),
								h.div.class("actions").children(
									h.button
										.disabled(busy)
										.on("click", AccountMessage.Run({ action: "send-verification" }))
										.children("Send verification code"),
									h.span
										.class("meta")
										.attr("role", "status")
										.children(sent && "Check your inbox for a new code."),
								),
							),
					h.section.key("password").children(
						h.h2("Change password"),
						h.form
							.attr("id", "password")
							.on("submit", AccountMessage.Run({ action: "password" }))
							.children(
								h.label.children("Current password", h.input.attrs({ type: "password", name: "current", required: "" })),
								password(h),
								submit(h, "Change password", busy),
							),
					),
				),
			);
		},
	});
}

type Session = { id: string; current: boolean; userAgent?: string; createdAt: string };
type Reach = { address?: string; tailscale?: "missing" | "signed-out" | "no-https" | "ready" };
const device = (agent = "") => {
	const named = (names: Record<string, RegExp>) => Object.entries(names).find(([, mark]) => mark.test(agent))?.[0];
	const app = named({ "Brozzle app": /Electron\//, Edge: /Edg/, Firefox: /Firefox|FxiOS/, Chrome: /Chrome|CriOS/, Safari: /Safari/ });
	const on = named({ iPhone: /iPhone/, iPad: /iPad/, Android: /Android/, Mac: /Macintosh/, Windows: /Windows/, Linux: /Linux/ });
	return [app ?? "Browser", on].filter(Boolean).join(" · ");
};
const blocked = {
	missing: [
		"Install Tailscale on this computer and on the other device. Sign in to both with the same account.",
		"https://tailscale.com/download",
		"Get Tailscale",
	],
	"signed-out": ["Tailscale isn’t connected on this computer. Open it and sign in."],
	"no-https": ["Turn on HTTPS certificates in Tailscale’s DNS settings.", "https://login.tailscale.com/admin/dns", "Open DNS settings"],
};
const Action = Schema.Literals(["revoke", "logout", "phone-on", "phone-off", "new-code", "copy", "refresh"]);
const Args = { action: Action, id: Schema.optional(Schema.String) };
const Message = UiSchema.TaggedEnum({
	Loaded: { app: Schema.Boolean, sessions: wire<Session[]>() },
	Reach: { reach: wire<Reach>() },
	Run: Args,
	Showing: {},
	Finished: { text: Schema.String },
	Copied: {},
	Failed: { reason: Schema.String },
});
const sessions = async (signal: AbortSignal) => (await request<{ sessions: Session[] }>(signal, "/settings")).sessions;
// Tailscale can be slow to answer, and the rest of the page doesn't need it.
const Phone = Command.make("PhoneAddress", {}, () =>
	attempt(
		async (signal) => Message.Reach({ reach: await request<Reach>(signal, "/phone") }),
		() => Message.Reach({ reach: {} }),
	),
);

export function Devices(connect: boolean, endSession: () => void) {
	// Pairing credentials live only in this tab's command and mounts, never in messages or models.
	let pairing: { link: string; qr: string } | undefined;
	const Run = Command.make("DeviceAction", { args: Args }, ({ action, id }) =>
		attempt(async (signal) => {
			if (action === "copy") {
				await navigator.clipboard.writeText(pairing!.link);
				return Message.Copied();
			}
			if (action === "phone-on" || action === "phone-off") await request(signal, "/access/phone", { on: action === "phone-on" });
			if (action === "phone-on" || action === "new-code") {
				pairing = await request(signal, "/access/new-code", {});
				return Message.Showing();
			}
			if (action === "revoke") await request(signal, "/access/revoke", { id });
			if (action === "logout") {
				await request(signal, "/access/logout", {});
				endSession();
				return Component.noop;
			}
			const { app } = await request<Access>(signal, "/access");
			return Message.Loaded({ app, sessions: await sessions(signal) });
		}, Message.Failed),
	);
	const Link = Mount.make("LoginLink", {}, (node: HTMLSpanElement) =>
		Effect.sync(() => {
			node.textContent = pairing!.link;
			return Component.noop;
		}),
	);
	const Watch = Mount.make("Pairing", { args: { ids: Schema.Array(Schema.String) } }, (node: HTMLDivElement, { ids }) =>
		Effect.gen(function* () {
			const svg = new DOMParser().parseFromString(pairing!.qr, "image/svg+xml");
			node.replaceChildren(svg.documentElement);
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					pairing = undefined;
				}),
			);
			const until = Date.now() + 10 * 60000;
			while (Date.now() < until) {
				yield* Effect.sleep(2000);
				const devices = yield* Effect.promise((signal) => sessions(signal).catch(() => []));
				const added = devices.find((s) => !ids.includes(s.id));
				if (added) return Message.Finished({ text: "Connected · " + device(added.userAgent) });
			}
			return Message.Finished({ text: "" });
		}),
	);
	return Html.component({
		name: "Devices",
		message: Message,
		restore: false,
		model: Schema.Struct({
			app: Schema.Boolean,
			sessions: Schema.NullOr(wire<Session[]>()),
			reach: Schema.NullOr(wire<Reach>()),
			wanted: Schema.Boolean,
			showing: Schema.Boolean,
			busy: Schema.Boolean,
			status: Schema.String,
		}),
	}).make({
		init: ($) =>
			$.set({ app: false, sessions: null, reach: null, wanted: connect, showing: false, busy: false, status: "" }).run(Run.make({ action: "refresh" })),
		update: {
			Loaded: ($, { app, sessions }) => $.evolve({ app, sessions, reach: null, busy: false, showing: false }).run(Phone.make()),
			Reach: ($, { reach }) => {
				const found = $.evolve({ reach });
				if (!$.model.wanted || $.model.busy || (reach.tailscale && reach.tailscale !== "ready") || (!reach.address && !reach.tailscale)) return found;
				return found.evolve({ wanted: false, busy: true }).run(Run.make({ action: reach.address ? "new-code" : "phone-on" }));
			},
			Run: ($, { action, id }) => ($.model.busy ? $.model : $.evolve({ busy: true, status: "" }).run(Run.make({ action, id }))),
			Showing: ($) => $.evolve({ showing: true, wanted: false, busy: false }),
			Copied: ($) => $.evolve({ busy: false, status: "Copied" }),
			Finished: ($, { text }) => $.evolve({ showing: false, status: text, busy: true }).run(Run.make({ action: "refresh" })),
			Failed: ($, { reason }) => $.evolve({ busy: false, status: reason }),
		},
		view: (h, { app, reach, wanted, sessions, busy, showing, status }) => {
			if (!sessions) return notice(h, status);
			const button = (action: typeof Action.Type, label: string, primary = false, id?: string) =>
				h.button
					.class(primary && "primary")
					.disabled(busy)
					.attrs({ type: "button", "data-do": action })
					.on("click", Message.Run({ action, id }))
					.children(label);
			const connection = () => {
				if (!reach) return h.p.class("meta").attr("role", "status").children("Checking…");
				const { address, tailscale } = reach;
				if (showing)
					return [
						h.div.class("login-code").children(
							h.div
								.class("qr")
								.attrs({ role: "img", "aria-label": "QR code that opens Brozzle on another device" })
								.onMount(Watch({ ids: sessions.map((s) => s.id) })),
							h.div.children(
								h.p(
									"Scan this with a phone’s camera, or copy the link and open it in a browser on another computer. It signs in one device and works for 10 minutes.",
								),
								h.p.children(
									tailscale && "The other device needs Tailscale too, signed in to the same account. ",
									"On a phone, add Brozzle to the home screen from the Share menu afterwards, and it opens like an app.",
								),
								h.div.class("actions").children(button("copy", "Copy link"), button("refresh", "Done")),
							),
						),
						h.span.attrs({ id: "login-link", hidden: "" }).onMount(Link()),
					];
				if ((tailscale && tailscale !== "ready") || (!tailscale && !address)) {
					const [hint, href, label] = tailscale ? blocked[tailscale] : ["This studio has no address for other devices yet."];
					return [
						h.p(hint),
						h.div
							.class("actions")
							.children(
								href && h.a.class("button primary").attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(label),
								button("refresh", "Check again"),
							),
					];
				}
				return address
					? [
							h.p(
								tailscale
									? "The other device needs Tailscale too. Keep this computer awake and Brozzle running."
									: "Sign in a phone or another computer with a code, without a password.",
							),
							h.div.class("actions").children(button("new-code", "Show QR code", true), tailscale && button("phone-off", "Turn off")),
						]
					: [
							h.p("Open this studio on your phone or another computer, at home or away. Only devices in your Tailscale network can reach it."),
							h.div.class("actions").children(button("phone-on", "Turn on", true)),
						];
			};
			return h.div.children(
				notice(h, status),
				h.div.attr("id", "view").children(
					(!reach || wanted || !!reach.address || !!reach.tailscale) &&
						h.section.key("connect").attr("id", "connect").children(h.h2("Connect a device"), connection()),
					h.section.key("devices").children(
						h.h2("Devices"),
						sessions.map((s) =>
							h.div
								.key(s.id)
								.class("row")
								.children(
									h.span.children(h.strong(device(s.userAgent)), s.current && " · This device", h.br, h.small(date(s.createdAt))),
									s.current ? !app && button("logout", "Sign out") : button("revoke", "Sign out", false, s.id),
								),
						),
					),
				),
			);
		},
	});
}
