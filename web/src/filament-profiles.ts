import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { AlertDialog, Button } from "effect/ui/kit";
import type { AddedFilament, DirectPrinter } from "../../src/api.ts";
import { materialsFor, presetFor, ProfileSelect } from "./filament-choice.ts";
import { availablePrinters, load, post, request, wire } from "./studio.ts";
import { Icon, IconButton } from "./ui.ts";

const FileInput = Html.ref("FilamentFile", "input");
const Change = UiSchema.TaggedEnum({
	Default: { profile: Schema.String, type: Schema.String, name: Schema.String },
	Loaded: { printers: wire<readonly DirectPrinter[]>(), filaments: wire<readonly AddedFilament[]>(), said: Schema.String },
	Failed: { error: Schema.String },
	Choose: {},
	Picked: { file: Schema.instanceOf(File) },
	AskedRemove: { name: Schema.NullOr(Schema.String) },
	ConfirmedRemove: {},
});

const refresh = (said: string) =>
	Effect.all({ filaments: load<readonly AddedFilament[]>("/api/filaments"), printers: availablePrinters() }).pipe(
		Effect.mapError(() => "Couldn’t load the filament profiles. Try again."),
		Effect.map((data) => Change.Loaded({ ...data, said })),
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
const SaveDefault = Command.make(
	"SaveFilamentDefault",
	{ args: { profile: Schema.String, type: Schema.String, name: Schema.String } },
	({ profile, type, name }) =>
		request("filaments/default", { profile, type, name }).pipe(
			Effect.flatMap(() => refresh("Default saved.")),
			settle,
		),
);

export const FilamentProfiles = Html.component({
	name: "FilamentProfiles",
	props: Schema.Struct({}),
	message: Change,
	model: Schema.Struct({
		printers: wire<readonly DirectPrinter[]>(),
		filaments: Schema.NullOr(wire<readonly AddedFilament[]>()),
		busy: Schema.Boolean,
		said: Schema.String,
		error: Schema.String,
		/** The one a dialog asks about. */
		removing: Schema.NullOr(Schema.String),
	}),
	restore: false,
}).make({
	init: ($) => $.set({ printers: [], filaments: null, busy: true, said: "", error: "", removing: null }).run(Read.make()),
	update: {
		Default: ($, { profile, type, name }) => $.evolve({ busy: true, said: "", error: "" }).run(SaveDefault.make({ profile, type, name })),
		Loaded: ($, { printers, filaments, said }) => $.evolve({ printers, filaments, said, busy: false, error: "" }),
		Failed: ($, { error }) => $.evolve({ busy: false, said: "", error }),
		Choose: ($) => $.run(HtmlCommand.ShowPicker.make({ ref: FileInput }).pipe(Command.asNoop)),
		Picked: ($, { file }) => $.evolve({ busy: true, said: "", error: "" }).run(Add.make({ file })),
		AskedRemove: ($, { name }) => $.evolve({ removing: name }),
		ConfirmedRemove: ($) =>
			$.model.removing === null ? $.model : $.evolve({ removing: null, busy: true, said: "", error: "" }).run(Remove.make({ name: $.model.removing })),
	},
	view: (h, { printers, filaments, busy, said, error, removing }) =>
		h.section.attr("aria-labelledby", "filament-profiles").children(
			h.header(
				h.h2.attr("id", "filament-profiles").children("Filament profiles"),
				h.span.class("gap"),
				Button(h, { onPress: Change.Choose(), props: { disabled: busy } })
					.class("button")
					.attrs({ "aria-label": "Import profile", title: "Import a Bambu Studio profile (.json or .zip)" })
					.children(Icon(h, "plus"), "Import"),
			),
			h.input
				.ref(FileInput)
				.attrs({ type: "file", hidden: "", accept: ".json,.zip,.bbsflmt", "aria-label": "Filament profile file" })
				.value("")
				.on("change", ({ files: [file] }) => (file ? Change.Picked({ file }) : undefined)),
			filaments && !printers.length && h.p.class("meta").children("Connect a supported printer to choose defaults for new prints."),
			[...new Map(printers.map((p) => [p.profile, p])).values()].map((target) =>
				h.div
					.key(target.profile)
					.class("filament-defaults")
					.children(
						h.p.class("meta").children(`Defaults for new prints on ${printerNames([target.profile])}`),
						materialsFor(target.profile, target).map((type) => {
							const { preset, presets } = presetFor(target, type, null);
							return (
								preset &&
								h.label
									.key(type)
									.class("field")
									.children(
										h.span(type),
										ProfileSelect(h, type, preset, presets, (name) => Change.Default({ profile: target.profile, type, name }), busy),
									)
							);
						}),
					),
			),
			!!filaments?.length && h.h3("Imported profiles"),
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
			h.p.class("meta", "filament-status").attr("role", "status").children(said),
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
