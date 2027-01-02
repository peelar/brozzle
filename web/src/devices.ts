import { AsyncResult } from "effect/reactivity";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { device } from "./portal-common.ts";
import { AppRoute, Message, type Place, type StudioModel } from "./studio.ts";
import { Failed, Icon, type IconName } from "./ui.ts";

type H = Html.H<typeof Message.Type>;
type Child = View.Children<typeof Message.Type, never>[number];
/** The Mac app's window. Its preload says so, also on a studio elsewhere. */
const macApp = () => (typeof window === "undefined" ? undefined : window.brozzleDesktop);
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:|$)/;
/** The day is enough to tell one sign-in from another, and the year only when it isn't this one. */
const signedIn = (at: string) => {
	const day = new Date(at);
	const year = day.getFullYear() === new Date().getFullYear() ? {} : ({ year: "numeric" } as const);
	return `Signed in ${day.toLocaleDateString(undefined, { day: "numeric", month: "short", ...year })}`;
};

type Node = {
	icon: IconName;
	name: string;
	tag: Child;
	/** A few words about it, one line each. */
	about?: readonly Child[];
	/** What can be done with it: beside its name, or `below` what is said about it. */
	action?: Child;
	below?: Child;
	mark?: string;
};
/**
 * A box of the map. The studio and each device are drawn as one: a picture of what it is, its name with a tag, a few words
 * about it, and what can be done with it. A long name stays on one line, with the whole of it in a tooltip.
 */
const node = (h: H, { icon, name, tag, about = [], action, below, mark }: Node) =>
	h.div
		.class("map-node")
		.attr("data-mark", mark)
		.children(
			h.span.class("map-icon").children(Icon(h, icon)),
			h.div.class("map-text").children(
				h.div.class("map-name").children(h.strong.attr("title", name).children(name), tag),
				about.map((line) => line && h.small(line)),
				below,
			),
			action,
		);
const tag = (h: H, text: string) => h.span.class("status-text").children(text);

/** Which computer the studio is, said from where the reader sits. In the Mac app it also opens the window that changes studios. */
const studioNode = (h: H, { mac, here, name, address }: Place["studio"]) =>
	node(h, {
		icon: mac ? "laptop" : "server",
		name,
		tag: tag(h, "Studio"),
		about: [
			mac ? (here ? "In the Brozzle app on this Mac" : "In the Brozzle app on a Mac") : here ? "On this computer" : "Separate computer, always on",
			// The address other devices use, unless the name says it already.
			!LOOPBACK.test(address) && address !== name && h.span.class("map-address").attr("title", address).children(address),
		],
		// The app's preload opens the window on a click of this, as its Studio menu does. An older app doesn't.
		below: macApp()?.changeStudio && h.button.class("text-button").attrs({ type: "button", "data-desktop": "change-studio" }).children("Change studio…"),
		mark: "studio",
	});

/** The studio, and each device signed in to it with its sign-out. `adding` ends the list with the way to connect another. */
const map = (h: H, { signingOut }: StudioModel, { sessions, studio }: Place, adding: boolean) => {
	const signOut = (id: string | null) =>
		Button(h, { onPress: Message.ClickedSignOut({ id }), props: { disabled: signingOut } })
			// On a phone the icon alone stands for it, beside the device's name.
			.class("text-button", "sign-out")
			.attrs({ "data-do": id === null ? "logout" : "revoke", "aria-label": "Sign out", title: "Sign out" })
			.children(Icon(h, "signout"), h.span("Sign out"));
	// The Mac app signs its own window in to its own studio, so signing it out does nothing.
	const own = !!macApp() && studio.mac && studio.here;
	return h.div.class("map").children(
		studioNode(h, studio),
		h.ul.attr("aria-label", `Signed in to ${studio.name}`).children(
			// This one first, then the others as they signed in.
			sessions
				.toSorted((a, b) => Number(b.current) - Number(a.current))
				.map((s) => {
					const name = device(s.userAgent);
					const icon = /iPhone|iPad|Android/.test(name) ? "phone" : "laptop";
					return h.li.key(s.id).children(
						s.current
							? node(h, {
									icon,
									name,
									tag: tag(h, macApp() ? "This Mac" : "This device"),
									// The Mac app runs its own studio or uses another, never both.
									about: [macApp() && !own && "Its own studio is off"],
									below:
										macApp()?.releaseChannel &&
										h.button.class("text-button").attrs({ type: "button", "data-desktop": "release-channel" }).children("Release channel…"),
									action: !own && signOut(null),
									mark: "current",
								})
							: node(h, { icon, name, tag: false, about: [signedIn(s.createdAt)], action: signOut(s.id) }),
					);
				}),
			adding && h.li.key("add").children(h.a.class("text-button").attr("href", AppRoute.Connect.href()).children(Icon(h, "plus"), "Connect a device")),
		),
	);
};

/**
 * Settings → Devices. Read again every few seconds, so a device that pairs or signs out elsewhere shows up by itself.
 * Without `adding`, the panel that connects a device is on the page already.
 */
export const devicesView = (h: H, model: StudioModel, place: AsyncResult.AsyncResult<Place, string>, adding: boolean) =>
	h.section
		.key("devices")
		.class("devices")
		.attr("aria-label", "Devices")
		.children(
			AsyncResult.match(place, {
				onInitial: () => h.p.class("waiting").children(h.span.class("spinner"), "Looking for devices"),
				onFailure: () =>
					Failed(h, model.lost ? "Lost connection to the studio. Reconnecting…" : "Couldn’t load the device list. Retrying…", Message.ClickedRetryDevices()),
				onSuccess: ({ value }) => map(h, model, value, adding),
			}),
		);
