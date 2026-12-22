import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { request } from "./studio.ts";
import { DeveloperMode } from "./ui.ts";

const Change = UiSchema.TaggedEnum({ Run: {}, Done: { result: Schema.String, error: Schema.String } });
const Test = Command.make("TestPrinterControl", { args: { printerId: Schema.Number } }, (body) =>
	request<{ result?: string; error?: string }>("printer-setup/test", body).pipe(
		Effect.match({
			onSuccess: ({ result, error }) => Change.Done({ result: result ?? "unknown", error: error ?? "" }),
			onFailure: (error) => Change.Done({ result: "", error }),
		}),
	),
);

export const PrinterControl = Html.component({
	name: "PrinterControl",
	props: Schema.Struct({ printerId: Schema.Number }),
	message: Change,
	model: Schema.Struct({ pending: Schema.Boolean, result: Schema.String, error: Schema.String }),
	restore: false,
}).make({
	init: () => ({ pending: false, result: "", error: "" }),
	update: {
		Run: ($) => ($.model.pending ? $.model : $.evolve({ pending: true, result: "", error: "" }).run(Test.make({ printerId: $.props.printerId }))),
		Done: ($, { result, error }) => $.evolve({ pending: false, result, error }),
	},
	view: (h, { pending, result, error }) => {
		const outcome = () => {
			switch (result) {
				case "accepted":
					return "Control confirmed. The printer accepted the command.";
				case "blocked":
					return h.span("Control blocked. In the printer’s network settings, enable LAN Only Mode, then ", DeveloperMode(h), ".");
				case "busy":
					return "The printer is busy. Wait until it’s idle to test control.";
				case "unavailable":
					return "Couldn’t safely resend the spool settings. No test was sent.";
				default:
					return h.span("Control unconfirmed. Check LAN Only Mode and ", DeveloperMode(h), " on the printer.");
			}
		};
		return h.details.class("printer-control").children(
			h.summary.class("text-button").children("Test printer control"),
			h.p("Resends the current external spool settings while the printer is idle. No print starts."),
			Button(h, { onPress: Change.Run(), props: { disabled: pending } })
				.class("button")
				.children(pending ? "Testing…" : "Run test"),
			h.p.attr("role", "status").children(error || (result && outcome())),
		);
	},
});
