import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";

type Glyph = { readonly stroke: string; readonly tint?: string; readonly fill?: string };

// Drawn on a 24 px grid with a blunt workshop marker.
const ICONS = {
	chat: {
		stroke: "M4.5 5.5A1.5 1.5 0 0 1 6 4h12a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 18 16h-7.5L6 20v-4a1.5 1.5 0 0 1-1.5-1.5zM8.5 8.8h7M8.5 12h4.2",
		tint: "M6 4h12a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 18 16h-7.5L6 20v-4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 6 4z",
	},
	designs: {
		stroke: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM4.2 7.5L12 12l7.8-4.5M12 12v9",
		tint: "M12 3l7.8 4.5L12 12 4.2 7.5z",
	},
	prints: {
		stroke: "M4 7h3M17 7h3M7 4.5h10v5H7zM10 9.5l2 3.8 2-3.8M4.5 19.5h15M8.5 19.5v-2.5h7v2.5",
		tint: "M7 4.5h10v5H7zM8.5 19.5v-2.5h7v2.5z",
	},
	send: { stroke: "M12 19V5.5M6.5 11L12 5.5 17.5 11" },
	stop: { stroke: "", fill: "M8.5 6.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z" },
	attach: { stroke: "M19.5 11.2l-8.1 8.1a4.8 4.8 0 0 1-6.8-6.8l8.8-8.8a3.2 3.2 0 0 1 4.5 4.5l-8.5 8.5a1.6 1.6 0 0 1-2.3-2.3l7.4-7.4" },
	topic: {
		stroke: "M12.5 4.5H6A1.5 1.5 0 0 0 4.5 6v12A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-6.5M18 3.8l2.2 2.2-8.2 8.2-3 .8.8-3z",
		tint: "M18 3.8l2.2 2.2-8.2 8.2-3 .8.8-3z",
	},
	plus: { stroke: "M12 5v14M5 12h14" },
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

export const IconButton = <M>(
	h: Html.H<M>,
	{ icon, label, onPress, disabled }: { icon: IconName; label: string; onPress?: M; disabled?: boolean },
) =>
	Button(h, { onPress, props: { disabled } })
		.class("icon-button")
		.attrs({ "aria-label": label, title: label })
		.children(Icon(h, icon));

/** A paint line with drips, drawn once along an edge. */
export const Drips = <M>(h: Html.H<M>) =>
	h.svg
		.class("drips")
		.attrs({ viewBox: "0 0 220 58", "aria-hidden": "true" })
		.children(
			h.path.attr(
				"d",
				"M0 0h220v8c-8 1-13-1-19 2-4 2-3 10-3 18 0 4.5-1.5 7.5-4 7.5s-4-3-4-7.5c0-7 1-16-5-18-10-3-22 2-32 1-6-1-5 11-5 25 0 7-1.2 13-4.5 13s-4.5-6-4.5-13c0-13 1.5-23-6-25-11-2-20 3-31 1.5-5-.7-4 5-4 10.5 0 4-1.2 6.5-3.5 6.5s-3.5-2.5-3.5-6.5c0-6 .5-11-5.5-11.5-12-1-20 2.5-30 1-5.5-.8-4.5 6.5-4.5 15 0 4.5-1.5 7.5-4 7.5s-4-3-4-7.5c0-8.5 1-15-5-16.5C30 9 14 12 0 10z",
			),
			h.circle.attrs({ cx: "143.5", cy: "54", r: "2.4" }),
			h.circle.attrs({ cx: "194", cy: "40.5", r: "1.9" }),
		);

/** A spray-painted scribble with the one line a blank view needs. */
export const Blank = <M, C extends View.Children<M> = []>(h: Html.H<M>, title: string, text: string, children?: C) =>
	h.div.class("blank").children(h.p.class("tag").children(title), h.p(text), children);

export const Failed = <M>(h: Html.H<M>, text: string, onRetry: M) =>
	h.div.class("problem").attr("role", "alert").children(text, IconButton(h, { icon: "reload", label: "Try again", onPress: onRetry }));

/** A design or print without a picture keeps its place. */
export const Picture = <M>(h: Html.H<M>, src: string | null | undefined) =>
	src ? h.img.class("picture").attrs({ src, alt: "", loading: "lazy" }) : h.div.class("picture missing").children(Icon(h, "designs"));

export const duration = (minutes: number) => {
	const hours = Math.floor(minutes / 60);
	return [hours > 0 && `${hours} h`, (minutes % 60 > 0 || hours === 0) && `${Math.round(minutes % 60)} min`].filter(Boolean).join(" ");
};
export const weight = (grams: number) => `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`;
export const size = (mm: readonly number[]) => `${mm.map((side) => +side.toFixed(1)).join(" × ")} mm`;

const dates = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const date = (iso: string) => dates.format(new Date(iso));
