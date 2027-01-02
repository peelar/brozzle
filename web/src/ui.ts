import { Effect } from "effect";
import { Mount, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ColorCost, DesignVersion, PrintCode, SpoolUse, Verification } from "../../src/api.ts";
import { colorName, PLAIN } from "../../src/colors.ts";
import { wordedCheck } from "../../src/design-name.ts";

export const DeveloperMode = <M>(h: Html.H<M>) =>
	h.a
		.attrs({ href: "https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode", target: "_blank", rel: "noopener noreferrer" })
		.children("Developer Mode");

export const PrintNote = <M>(h: Html.H<M>, note: string, code: PrintCode | undefined) => {
	switch (code) {
		case "start-unconfirmed":
			return h.span(
				"Start unconfirmed. Check the printer screen and plate before requeuing. If it didn’t start, check LAN Only Mode and ",
				DeveloperMode(h),
				".",
			);
		case "control-blocked":
			return h.span(
				"The printer refused the start. In its network settings, turn on LAN Only Mode, then ",
				DeveloperMode(h),
				". The print stays queued until you approve it again.",
			);
		default:
			return note;
	}
};

const wordmark = new URL("./wordmark.png", import.meta.url).href;

export const Wordmark = <M>(h: Html.H<M>, href: string, label = "Brozzle") =>
	h.a
		.class("wordmark")
		.attrs({ href, "aria-label": label })
		.children(h.img.attrs({ src: wordmark, alt: "", width: "132", height: "44" }));

type Glyph = { readonly stroke: string; readonly tint?: string; readonly fill?: string };

// Drawn on a 24 px grid with a blunt workshop marker.
export const ICONS = {
	more: { stroke: "M5 12h.2M12 12h.2M19 12h.2" },
	palette: { stroke: "M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4" },
	chat: {
		stroke: "M4.5 5.5A1.5 1.5 0 0 1 6 4h12a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 18 16h-7.5L6 20v-4a1.5 1.5 0 0 1-1.5-1.5zM8.5 8.8h7M8.5 12h4.2",
		tint: "M6 4h12a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 18 16h-7.5L6 20v-4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 6 4z",
	},
	designs: {
		stroke: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM4.2 7.5L12 12l7.8-4.5M12 12v9",
		tint: "M12 3l7.8 4.5L12 12 4.2 7.5z",
	},
	slicing: { stroke: "M4 18.5h16M5.5 14.3h13M7 10.1h10M9 5.9h6", tint: "M7 10.1h10l3 8.4H4z" },
	prints: {
		stroke: "M4 7h3M17 7h3M7 4.5h10v5H7zM10 9.5l2 3.8 2-3.8M4.5 19.5h15M8.5 19.5v-2.5h7v2.5",
		tint: "M7 4.5h10v5H7zM8.5 19.5v-2.5h7v2.5z",
	},
	send: { stroke: "M12 19V5.5M6.5 11L12 5.5 17.5 11" },
	stop: { stroke: "", fill: "M8.5 6.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z" },
	mic: { stroke: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6" },
	photo: { stroke: "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM3 17l5-5 4 4 4-5 5 6M13 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0" },
	attach: { stroke: "M19.5 11.2l-8.1 8.1a4.8 4.8 0 0 1-6.8-6.8l8.8-8.8a3.2 3.2 0 0 1 4.5 4.5l-8.5 8.5a1.6 1.6 0 0 1-2.3-2.3l7.4-7.4" },
	markup: {
		stroke: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3M14 20c2-1.5 3.5-1.5 6 0",
		tint: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z",
	},
	edit: { stroke: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5zM13.5 7l3 3", tint: "M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z" },
	compose: {
		stroke: "M12.5 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-6.5M18 3.8l2.2 2.2-8.2 8.2-3 .8.8-3z",
		tint: "M18 3.8l2.2 2.2-8.2 8.2-3 .8.8-3z",
	},
	menu: { stroke: "M4 8.5h16M4 15.5h10" },
	plus: { stroke: "M12 5v14M5 12h14" },
	ruler: { stroke: "M3.5 16.5l13-13 4 4-13 13zM7.5 12.5l2 2M10.5 9.5l1.5 1.5M13.5 6.5l2 2" },
	close: { stroke: "M6.5 6.5l11 11M17.5 6.5l-11 11" },
	down: { stroke: "M12 5v13.5M6.5 13L12 18.5 17.5 13" },
	next: { stroke: "M9.5 6l6 6-6 6" },
	back: { stroke: "M14.5 6l-6 6 6 6" },
	check: { stroke: "M5 12.8l4.5 4.7L19 7" },
	alert: {
		stroke: "M12 4L20.8 19.2a.9.9 0 0 1-.8 1.3H4a.9.9 0 0 1-.8-1.3zM12 9.8v4.2M12 17.2h.01",
		tint: "M12 4L20.8 19.2a.9.9 0 0 1-.8 1.3H4a.9.9 0 0 1-.8-1.3z",
	},
	tool: { stroke: "M14.5 6.5a4.5 4.5 0 0 1 5-2l-2.5 3 1.5 2 3-1a4.5 4.5 0 0 1-6 4.5L8 20.5 3.5 16 11 8.5" },
	download: { stroke: "M12 4.5V15M7 10.5l5 5 5-5M5 19.5h14" },
	code: { stroke: "M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5M13.2 6l-2.4 12" },
	file: {
		stroke: "M6.5 3.5h7l4.5 4.5v12a1 1 0 0 1-1 1h-10.5a1 1 0 0 1-1-1v-15.5a1 1 0 0 1 1-1zM13.5 3.5v4.5h4.5",
		tint: "M13.5 3.5l4.5 4.5h-4.5z",
	},
	clock: { stroke: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3.2 2" },
	undo: { stroke: "M8.5 5L4 9.5 8.5 14M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3" },
	redo: { stroke: "M15.5 5L20 9.5 15.5 14M19.5 9.5H10a5.5 5.5 0 0 0 0 11h3" },
	save: {
		stroke: "M5.5 4h10.8L20 7.7v10.8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4zM8 4v5h7V4M8 20v-6h8v6",
		tint: "M8 20v-6h8v6z",
	},
	share: { stroke: "M12 14.5V4M7.5 8L12 3.5 16.5 8M6.5 11.5H5v9h14v-9h-1.5" },
	adjust: { stroke: "M4 7h9M18.5 7H20M4 17h1.5M11 17h9M15.7 4.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zM8.3 14.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z" },
	open: {
		stroke: "M3.5 18.5v-13A1.5 1.5 0 0 1 5 4h4.5l2 2.5H18A1.5 1.5 0 0 1 19.5 8v2M3.5 18.5L6.5 10H22l-3 9a1 1 0 0 1-1 .7H4.7a1.2 1.2 0 0 1-1.2-1.2z",
		tint: "M3.5 18.5L6.5 10H22l-3 9a1 1 0 0 1-1 .7H4.7z",
	},
	fit: { stroke: "M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" },
	archive: {
		stroke: "M3.5 4.5h17v4h-17zM5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10M10 12.5h4",
		tint: "M3.5 4.5h17v4h-17z",
	},
	unarchive: {
		stroke: "M3.5 4.5h17v4h-17zM5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10M12 17.5v-6M9.5 14l2.5-2.5 2.5 2.5",
		tint: "M3.5 4.5h17v4h-17z",
	},
	signout: { stroke: "M13.5 4.5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h7.5M10 12h10M16.5 8.5L20 12l-3.5 3.5" },
	trash: { stroke: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10 11v5M14 11v5" },
	settings: {
		stroke:
			"M10 3h4l.6 2.4 1.8.8 2.2-1.1 2.1 3.6-1.9 1.7v3.2l1.9 1.7-2.1 3.6-2.2-1.1-1.8.8L14 21h-4l-.6-2.4-1.8-.8-2.2 1.1-2.1-3.6 1.9-1.7v-3.2L3.3 8.7l2.1-3.6 2.2 1.1 1.8-.8zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
	},
	devices: {
		stroke:
			"M10.5 16.5H4.5A1.5 1.5 0 0 1 3 15V6A1.5 1.5 0 0 1 4.5 4.5h12A1.5 1.5 0 0 1 18 6v1.5M6.5 20h4M15 10.5h4.5a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H15a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z",
		tint: "M15 10.5h4.5a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H15a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1z",
	},
	server: {
		stroke:
			"M5 4.5h14a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM5 13.5h14a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1zM7.5 7.5h.2M7.5 16.5h.2M12 7.5h4.5M12 16.5h4.5",
		tint: "M5 4.5h14a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z",
	},
	laptop: { stroke: "M6 5h12a1 1 0 0 1 1 1v9.5H5V6a1 1 0 0 1 1-1zM5 15.5L2.8 19h18.4L19 15.5", tint: "M5 15.5L2.8 19h18.4L19 15.5z" },
	phone: {
		stroke: "M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3zM10.5 17.8h3",
		tint: "M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3z",
	},
	search: { stroke: "M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM15 15l5 5" },
	plug: { stroke: "M9 3.5v4.5M15 3.5v4.5M5.5 8h13M7 8v3.5a5 5 0 0 0 10 0V8M12 16.5v4", tint: "M7 8h10v3.5a5 5 0 0 1-10 0z" },
	unplug: { stroke: "M9 3.5v4.5M15 3.5v4.5M5.5 8h13M7 8v3.5a5 5 0 0 0 10 0V8M12 16.5v4M3.5 3.5l17 17" },
	copy: {
		stroke: "M9 8.5h9.5a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1zM15.5 5.5v-.5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h.5",
	},
	minus: { stroke: "M5 12h14" },
	pause: { stroke: "M9 5.5v13M15 5.5v13" },
	reload: { stroke: "M19.5 5.5v5h-5M19 10.5a7.5 7.5 0 1 0 1 4.5" },
} satisfies Record<string, Glyph>;
export type IconName = keyof typeof ICONS;

export const Icon = <M>(h: Html.H<M>, name: IconName) => {
	const glyph: Glyph = ICONS[name];
	return h.svg
		.class("icon")
		.attrs({ viewBox: "0 0 24 24", "aria-hidden": "true" })
		.children(
			glyph.tint && h.path.class("icon-tint").attr("d", glyph.tint),
			glyph.fill && h.path.class("icon-fill").attr("d", glyph.fill),
			glyph.stroke !== "" && h.path.attr("d", glyph.stroke),
		);
};

/** What was made shows a bought part at a size that was measured or corrected since. */
export const resizedNote = (names: readonly string[], what: "instructions" | "picture") =>
	`${names.join(", ")} ${names.length === 1 ? "has" : "have"} another size in the project now. Ask for ${what === "picture" ? "a new picture" : "new instructions"}.`;

export const IconButton = <M>(h: Html.H<M>, { icon, label, onPress, disabled }: { icon: IconName; label: string; onPress?: M; disabled?: boolean }) =>
	Button(h, { onPress, props: { disabled } }).class("icon-button").attrs({ "aria-label": label, title: label }).children(Icon(h, icon));

export const IconLink = <M>(h: Html.H<M>, { icon, label, href }: { icon: IconName; label: string; href: string }) =>
	h.a
		.class("icon-button", icon === "back" && "back")
		.attrs({ href, "aria-label": label, title: label })
		.children(Icon(h, icon));

type Action<M> = View.Content<M> | "" | false | null | undefined;

/**
 * The buttons that answer a card, dialog or form: what to do with it, then the other way out. There is no room for a third.
 * An action on one thing in the card goes beside that thing: a row in its list, an icon button, or the ⋯ menu.
 */
export const Actions = <M>(h: Html.H<M>, first: Action<M>, second?: Action<M>) => h.div.class("actions").children(first, second);

/** "Turned 90° about X", or nothing for the saved orientation. */
export const turned = (rotation?: readonly number[]) => {
	const turns = (rotation ?? []).flatMap((degrees, axis) => (degrees % 360 ? [`${degrees}° about ${"XYZ"[axis]}`] : []));
	return turns.length ? `Turned ${turns.join(", then ")}` : undefined;
};

/** What may go wrong with a print, before it starts: how much there is to know, and all of it once opened. */
export const Warnings = <M>(h: Html.H<M>, warnings: readonly string[] = [], ignoresFilamentCheck = false) => {
	const all = ignoresFilamentCheck ? [...warnings, "Filament check is off. This starts even if the spool is wrong or runs out."] : warnings;
	return (
		all.length > 0 &&
		h.details
			.class("warnings")
			.children(
				h.summary.class("text-button").children(Icon(h, "alert"), `Warnings (${all.length})`),
				h.ul(all.map((warning) => h.li.key(warning).children(warning))),
			)
	);
};

/** The checks a version was saved without passing. Always open, since the version looks finished. */
export const NotMet = <M>(h: Html.H<M>, report: Verification | undefined) => {
	const lacking = report?.checks.filter(({ unmet }) => unmet) ?? [];
	return (
		lacking.length > 0 &&
		h.div
			.class("not-met")
			.children(
				h.p.children(Icon(h, "alert"), h.strong("Saved, but it doesn’t pass every check")),
				h.ul(lacking.map(({ detail }) => h.li.key(detail).children(wordedCheck(detail)))),
			)
	);
};

/**
 * A file's name, which wraps between its parts, before an underscore or a dot, rather than after a hyphen inside one.
 * A screen reader would read each part as a word, so it reads the whole name from a hidden copy instead.
 */
export const FileName = <M>(h: Html.H<M>, name: string) =>
	h.span
		.class("file-name")
		.children(
			h.span.attr("aria-hidden", "true").children(name.split(/(?=[_.])/).map((part, index) => h.span.key(String(index)).children(part))),
			h.span.class("hidden").children(name),
		);

/** An empty or missing screen: a faded card with what belongs here, what is missing, and at most one way on. */
export const Blank = <M, C extends View.Children<M> = []>(h: Html.H<M>, icon: IconName, title: string, text: string, children?: C) =>
	h.figure
		.class("empty-library")
		.children(h.span.class("sketch-card").attr("aria-hidden", "true").children(Icon(h, icon)), h.figcaption.children(h.strong(title), h.p(text), children));

export const Failed = <M>(h: Html.H<M>, text: string, onRetry: M) =>
	h.div
		.class("problem")
		.attr("role", "alert")
		.children(text, IconButton(h, { icon: "reload", label: "Try again", onPress: onRetry }));

/** A design or print without a picture keeps its place. */
export const Picture = <M>(h: Html.H<M>, src: string | null | undefined) =>
	src ? h.img.class("picture").attrs({ src, alt: "", loading: "lazy" }) : h.div.class("picture missing").children(Icon(h, "designs"));

const HideBroken = Mount.make("HideBroken", {}, (image: HTMLImageElement) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const hide = () => image.toggleAttribute("data-broken", true);
			image.addEventListener("error", hide);
			return hide;
		}),
		(hide) => Effect.sync(() => image.removeEventListener("error", hide)),
	).pipe(Effect.andThen(Effect.never)),
);

/** Where a design with colors is sliced or approved, whose picture would promise more than the printer does. */
export const OneFilament = <M>(h: Html.H<M>) => h.p.class("meta").children("Prints in one filament, without the design’s colors.");

export const Swatch = <M>(h: Html.H<M>, color: string | null) =>
	h.span.class("swatch").attrs({ "aria-hidden": "true", ...(color ? { style: `background: ${color}` } : { "data-unknown": "" }) });

/** The spool that prints each color of the design, and what the changes cost. A design in colors without them says that it prints in one. */
export const PrintColors = <M>(h: Html.H<M>, { spools, colorCost }: { spools?: readonly SpoolUse[]; colorCost?: ColorCost }, isColored = false) => {
	if (!spools) return isColored && OneFilament(h);
	return h.div
		.class("print-colors")
		.children(
			h.ul
				.attr("aria-label", "Spools")
				.children(
					spools.map(({ design, name, color }) =>
						h.li
							.key(design ?? "")
							.children(
								Swatch(h, design ?? PLAIN),
								h.span(design ? sentence(colorName(design)) : "The rest"),
								Icon(h, "next"),
								Swatch(h, color),
								h.span.children(h.strong(name), ` ${colorName(color)}`),
							),
					),
				),
			colorCost
				? h.p
						.class("meta")
						.children(`Color changes add ${duration(colorCost.minutes)} and ${weight(colorCost.grams)}. Stay near the printer for your first color print.`)
				: spools.length > 1 && new Set(spools.map(({ tray }) => tray)).size === 1 && OneFilament(h),
		);
};
const sentence = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** What a slice or a print is of, next to its name. Its icon shows where there is no picture, or none that loads. */
export const DesignPicture = <M>(h: Html.H<M>, src: string | null, icon: IconName = "designs") =>
	h.span
		.class("design-picture")
		.attr("aria-hidden", "true")
		.children(Icon(h, icon), src !== null && h.img.key(src).attrs({ src, alt: "" }).onMount(HideBroken({})));

/** The plates of a version to choose from by how they look and what they are called. `onPick` gets their number, or nothing for all of them where `isWhole` offers that. */
export const PlateStrip = <M>(
	h: Html.H<M>,
	{ plates = [], pictures }: Pick<DesignVersion, "plates" | "pictures">,
	picked: number | undefined,
	onPick: (plate: number | undefined) => M,
	isWhole = false,
) => {
	const tile = (number: number | undefined, name: string, picture: string | null) =>
		h.button
			.key(String(number ?? "all"))
			.class("plate-tile")
			.attrs({ type: "button", "aria-pressed": `${number === picked}` })
			.on("click", onPick(number))
			.children(DesignPicture(h, picture), h.span(name));
	return h.div
		.class("plate-strip")
		.attrs({ role: "group", "aria-label": "Plates" })
		.children(
			isWhole && tile(undefined, "All plates", pictures[0] ?? null),
			plates.map(({ number, name, picture }) => tile(number, name, picture)),
		);
};

export const duration = (minutes: number) => {
	const hours = Math.floor(minutes / 60);
	return [hours > 0 && `${hours} h`, (minutes % 60 > 0 || hours === 0) && `${Math.round(minutes % 60)} min`].filter(Boolean).join(" ");
};
export const weight = (grams: number) => `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`;
export const size = (mm: readonly number[]) => `${mm.map((side) => +side.toFixed(1)).join(" × ")} mm`;

const dates = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const date = (at: string | number) => dates.format(new Date(at));
const times = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
/** A time of day, such as 18:30, on the reader's own clock. */
export const clock = (at: string | number) => times.format(new Date(at));
/** What a planned pause says: where, when if that is known, and what it is for if that was said. */
export const plannedPause = (layer: number, at: string | number | null, reason?: string) =>
	`Pauses at layer ${layer}${at === null ? "" : ` (about ${clock(at)})`}${reason ? `: ${reason}` : ""}`;
