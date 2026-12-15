import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FILAMENT_NAMES, PROFILES, type SliceSettings } from "../../src/project.ts";
import { AppRoute, wire } from "./studio.ts";
import { Icon } from "./ui.ts";

type Defaults = Pick<SliceSettings, "profile" | "filament">;
const storageKey = () => `brozzle.slicing.${document.documentElement.dataset.library}`;

export function browserDefaults(): Defaults | undefined {
	try {
		const { profile, filament } = JSON.parse(localStorage.getItem(storageKey()) ?? "{}");
		if (Object.hasOwn(PROFILES, profile) && FILAMENT_NAMES.includes(filament) && PROFILES[profile].filaments[filament as Defaults["filament"]]) {
			return { profile, filament };
		}
	} catch {
		// The browser may block storage.
	}
}

export const RememberPrinter = Command.make("RememberPrinter", { args: { defaults: wire<Defaults>() } }, ({ defaults }) =>
	Effect.sync(() => {
		try {
			localStorage.setItem(storageKey(), JSON.stringify(defaults));
		} catch {
			// The active tab can still use the chosen settings.
		}
	}),
);

const Change = UiSchema.TaggedEnum({
	Printer: { value: Schema.String },
	Material: { value: Schema.String },
	Continue: {},
});
const Events = UiSchema.TaggedEnum({ Selected: { defaults: wire<Defaults>() } });

export const BrowserPrinter = Html.component({
	name: "BrowserPrinter",
	props: Schema.Struct({ settings: wire<SliceSettings>(), hasDesigns: Schema.Boolean }),
	model: wire<Defaults>(),
	message: Change,
	events: Events,
	restore: false,
}).make({
	init: ({ props }) => ({ profile: props.settings.profile, filament: props.settings.filament }),
	update: {
		Printer: ($, { value }) => {
			const filament = $.model.filament;
			return $.evolve({ profile: value, filament: PROFILES[value].filaments[filament] ? filament : "PLA" });
		},
		Material: ($, { value }) => $.evolve({ filament: FILAMENT_NAMES.find((name) => name === value) ?? "PLA" }),
		Continue: ($) => $.emit(Events.Selected({ defaults: $.model })),
	},
	view: (h, { profile, filament }) => {
		const { space, filaments } = PROFILES[profile];
		return h.main.class("onboarding").children(
			h.div.class("studio-choice").children(
				h.header.children(h.p.class("wordmark").children("Brozzle"), h.a.attr("href", AppRoute.ChatStart.href()).children(Icon(h, "back"), "Back")),
				h.section.children(
					h.h1("Choose a printer"),
					h.p("Set the defaults for slicing in this browser. To connect a real printer, use a self-hosted studio."),
					h.label.class("field").children(
						"Printer model",
						h.select.value(profile).on("change", ({ value }) => Change.Printer({ value })).children(
							Object.keys(PROFILES).map((name) => h.option.key(name).attr("value", name).children(name.replace(" 0.4 nozzle", ""))),
						),
					),
					h.p.class("meta").children(`${space.join(" × ")} mm · 0.4 mm nozzle · Textured PEI`),
					h.label.class("field").children(
						"Filament",
						h.select.value(filament).on("change", ({ value }) => Change.Material({ value })).children(
							FILAMENT_NAMES.filter((name) => filaments[name]).map((name) => h.option.key(name).attr("value", name).children(filaments[name]!.split(" @")[0])),
						),
					),
					h.button.class("button primary").on("click", () => Change.Continue()).children(h.props.hasDesigns ? "Save and view designs" : "Save and open a design", Icon(h, "next")),
				),
				h.footer.children(h.a.attr("href", h.props.hasDesigns ? AppRoute.Designs.href() : AppRoute.Open.href()).children("Skip for now")),
			),
		);
	},
});
