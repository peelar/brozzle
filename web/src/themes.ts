import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import type { Html } from "effect/ui/html";

export const themes = ["Overdrive", "Afterglow", "Block Party"] as const;
export const Theme = Schema.Literals(themes);
type Theme = typeof Theme.Type;

export function initialTheme(): Theme {
	try {
		const saved = localStorage.getItem("brozzle.theme");
		return themes.find((name) => name === saved) ?? themes[0];
	} catch {
		return themes[0];
	}
}

export function applyTheme(theme: Theme) {
	document.documentElement.dataset.theme = theme;
	document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.documentElement).getPropertyValue("--wall-dark").trim());
}

export const SetTheme = Command.make("SetTheme", { args: { theme: Theme } }, ({ theme }) =>
	Effect.sync(() => {
		applyTheme(theme);
		try {
			localStorage.setItem("brozzle.theme", theme);
		} catch {
			// The theme still works for this session with storage blocked.
		}
		return Component.noop;
	}),
);

// Project a stack of hollow cross sections onto an isometric build plate.
function slices(theme: Theme) {
	return Array.from({ length: 42 }, (_, layer) => {
		const t = layer / 41;
		const outline = Array.from({ length: 120 }, (_, i) => {
			const angle = i * Math.PI / 60;
			const twist = angle + t * 1.15;
			const radius = theme === "Overdrive"
				? (i % 10 < 5 ? 105 : 83) * (1 - 0.18 * Math.sin(t * Math.PI))
				: theme === "Afterglow"
					? 82 + 17 * Math.cos(5 * twist) + 10 * Math.cos(t * 2 * Math.PI)
					: 87 + 16 * Math.cos(8 * twist);
			const a = theme === "Overdrive" ? angle + t * 0.62 : angle;
			return [radius * Math.cos(a), radius * Math.sin(a) * 0.48].map((n) => n.toFixed(1)).join(",");
		});
		return { d: "M" + outline.join("L") + "Z M-42 0a42 20 0 1 0 84 0a42 20 0 1 0-84 0Z", y: 180 - layer * 2.7 };
	});
}


export const Specimen = <M>(h: Html.H<M>, theme: Theme) =>
	h.svg.key(theme).class("specimen").attrs({ viewBox: "0 0 320 270", "aria-hidden": "true" }).children(
		h.path.class("plate").attr("d", "M8 181 160 108 312 181 160 254Z M8 187 160 260 312 187 M8 181v6M312 181v6M160 254v6"),
		slices(theme).map(({ d, y }, i) =>
			h.path.key(String(i)).class("slice").attrs({ d, transform: `translate(160 ${y})`, "fill-rule": "evenodd" }),
		),
		h.path.class("registration").attr("d", "M12 32V14H30 M290 14H308V32 M12 238V256H30 M290 256H308V238 M6 135H18 M302 135H314"),
	);
