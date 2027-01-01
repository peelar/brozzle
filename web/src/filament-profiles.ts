import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { AlertDialog, Button } from "effect/ui/kit";
import type { AddedFilament } from "../../src/api.ts";
import { load, post, request, wire } from "./studio.ts";
import { Icon, IconButton } from "./ui.ts";

const FileInput = Html.ref("FilamentFile", "input");
const Change = UiSchema.TaggedEnum({
	Loaded: { filaments: wire<readonly AddedFilament[]>(), said: Schema.String },
	Failed: { error: Schema.String },
	Choose: {},
	Picked: { file: Schema.instanceOf(File) },
	AskedRemove: { name: Schema.NullOr(Schema.String) },
	ConfirmedRemove: {},
});

const refresh = (said: string) =>
	load<readonly AddedFilament[]>("/api/filaments").pipe(
		Effect.mapError(() => "Couldn’t load the filament profiles. Try again."),
		Effect.map((filaments) => Change.Loaded({ filaments, said })),
	);
const settle = Effect.catch((error: string) => Effect.succeed(Change.Failed({ error })));
const Read = Command.make("ReadFilaments", {}, () => refresh("").pipe(settle));
const Add = Command.make("AddFilaments", { args: { file: Schema.instanceOf(File) } }, ({ file }) =>
	Effect.tryPromise({
		try: (signal) => {
			const form = new FormData();
			form.set("file", file);
			return post<{ added: string[] }>("filaments/add", form, signal);
		},
		catch: (error) => (error as Error).message,
	}).pipe(
		Effect.flatMap(({ added }) => refresh(added.length === 1 ? `${added[0]} added.` : `${added.length} profiles added.`)),
		settle,
	),
);
const Remove = Command.make("RemoveFilament", { args: { name: Schema.String } }, ({ name }) =>
	request("filaments/remove", { name }).pipe(
		Effect.flatMap(() => refresh("")),
		settle,
	),
);

const printerNames = (printers: readonly string[]) => printers.map((printer) => printer.replace("Bambu Lab ", "").replace(" 0.4 nozzle", "")).join(", ");
const outside = (href: string) => ({ href, target: "_blank", rel: "noopener noreferrer" });

/** Settings → Printer: the filament presets added from manufacturers' files. New print and the agent offer them. */
export const FilamentProfiles = Html.component({
	name: "FilamentProfiles",
	props: Schema.Struct({}),
	message: Change,
	model: Schema.Struct({
		filaments: Schema.NullOr(wire<readonly AddedFilament[]>()),
		busy: Schema.Boolean,
		said: Schema.String,
		error: Schema.String,
		/** The one a dialog asks about. */
		removing: Schema.NullOr(Schema.String),
	}),
	restore: false,
}).make({
	init: ($) => $.set({ filaments: null, busy: true, said: "", error: "", removing: null }).run(Read.make()),
	update: {
		Loaded: ($, { filaments, said }) => $.evolve({ filaments, said, busy: false, error: "" }),
		Failed: ($, { error }) => $.evolve({ busy: false, said: "", error }),
		Choose: ($) => $.run(HtmlCommand.ShowPicker.make({ ref: FileInput }).pipe(Command.asNoop)),
		Picked: ($, { file }) => $.evolve({ busy: true, said: "", error: "" }).run(Add.make({ file })),
		AskedRemove: ($, { name }) => $.evolve({ removing: name }),
		ConfirmedRemove: ($) =>
			$.model.removing === null ? $.model : $.evolve({ removing: null, busy: true, said: "", error: "" }).run(Remove.make({ name: $.model.removing })),
	},
	view: (h, { filaments, busy, said, error, removing }) =>
		h.section.attr("aria-labelledby", "filament-profiles").children(
			h.header(h.h2.attr("id", "filament-profiles").children("Filament profiles")),
			h.input
				.ref(FileInput)
				.attrs({ type: "file", hidden: "", accept: ".json,.zip,.bbsflmt", "aria-label": "Filament profile file" })
				.value("")
				.on("change", ({ files: [file] }) => (file ? Change.Picked({ file }) : undefined)),
			h.p(
				"Nothing to set up. Prints use Bambu Lab’s profile for the material. Overture, Polymaker, SUNLU, eSUN and generic ones are built in too, to pick in New print.",
			),
			h.h3("Is your filament missing?"),
			h.p.class("meta").children("Some makers publish a profile for Bambu Studio. Download the one for your printer and add the file here."),
			h.div.class("actions", "filament-files").children(
				Button(h, { onPress: Change.Choose(), props: { disabled: busy } })
					.class("button")
					.children(Icon(h, "plus"), "Add profile file"),
				h.a.class("text-button").attrs(outside("https://www.esun3d.com/parameters-download/")).children("eSUN downloads"),
				h.a.class("text-button").attrs(outside("https://presets.polymaker.com/")).children("Polymaker downloads"),
			),
			!!filaments?.length &&
				h.ul
					.class("printers", "filament-profiles")
					.attr("aria-label", "Added filament profiles")
					.children(
						filaments.map(({ name, label, type, printers }) =>
							h.li
								.key(name)
								.children(
									h.div.children(h.strong(label), h.span.class("meta").children(`${type} · ${printerNames(printers)}`)),
									IconButton(h, { icon: "trash", label: `Remove ${name}`, onPress: Change.AskedRemove({ name }), disabled: busy }),
								),
						),
					),
			h.p.class("meta").attr("role", "status").children(said),
			error && h.p.class("note-error").attr("role", "alert").children(error),
			AlertDialog(h, {
				key: "remove",
				props: { open: removing !== null },
				onEmit: {
					RequestedOpen: () => undefined,
					RequestedClose: () => Change.AskedRemove({ name: null }),
					Settled: () => undefined,
				},
				view: (dialog) =>
					dialog
						.portal(h.div)
						?.children(
							dialog.backdrop(h.div.class("backdrop")),
							dialog
								.viewport(h.div.class("viewport"))
								.children(
									dialog
										.popup(h.div.class("popup"))
										.children(
											dialog.title(h.h2.class("tag")).children("Remove this profile?"),
											dialog.description(h.p).children(`${removing ?? ""} is no longer offered for new prints. Files already sliced with it stay as they are.`),
											h.div
												.class("actions")
												.children(
													Button(h, { onPress: Change.ConfirmedRemove() }).class("button danger").children(Icon(h, "trash"), "Remove"),
													dialog.initialFocus(dialog.close(h.button.class("button"))).children("Cancel"),
												),
										),
								),
						) ?? h.div.class("hidden"),
			}),
		),
});
