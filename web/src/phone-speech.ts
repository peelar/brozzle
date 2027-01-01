// The speech model this device can keep, so dictation doesn't wait for the studio: the offer in the chat, and its card in Settings → Devices.
import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { decline, download, got, retry, SIZE, type Speech, WatchSpeech } from "./nano.ts";
import { wire } from "./portal-common.ts";
import { Actions } from "./ui.ts";

const Change = UiSchema.TaggedEnum({ Found: { speech: wire<Speech>() }, Download: {}, Decline: {}, Retry: {} });
// What they do comes back through WatchSpeech.
const Act = Command.make("ChangeSpeechModel", { args: { act: wire<() => Promise<void>>() } }, ({ act }) =>
	Effect.promise(() => act().catch(() => {})).pipe(Effect.as(Component.noop)),
);
const shared = {
	message: Change,
	restore: false,
	model: Schema.Struct({ speech: Schema.NullOr(wire<Speech>()) }),
} as const;
type H = Html.H<typeof Change.Type>;
const watch = () => WatchSpeech({}).pipe(Mount.map((speech) => Change.Found({ speech })));
const press = (h: H, label: string, change: typeof Change.Type, look = "button") =>
	h.button.class(look).attr("type", "button").on("click", change).children(label);

export const PhoneSpeech = Html.component({ name: "PhoneSpeech", ...shared }).make({
	init: () => ({ speech: null }),
	update: {
		Found: ($, { speech }) => $.evolve({ speech }),
		Download: ($) => $.run(Act.make({ act: download })),
		Decline: ($) => $.run(Act.make({ act: decline })),
		Retry: ($) => $.run(Act.make({ act: retry })),
	},
	view: (h, { speech }) => {
		const { state, percent, error } = speech ?? { state: "checking", percent: 0, error: "" };
		const hidden = state === "checking" || state === "unable";
		return h.section
			.class("notifications")
			.attr("hidden", hidden ? "" : undefined)
			.onMount(watch())
			.children(
				...(hidden
					? []
					: [
							h.div.class("settings-heading").children(h.h2("Dictation on this device")),
							h.p
								.class("meta")
								.children(
									state === "kept" || state === "loading"
										? "This device transcribes what you dictate, and the audio stays on it. The studio is slower but makes fewer mistakes in some languages, such as Polish. Going back to it deletes the model from this device."
										: state === "failed"
											? "The speech model couldn’t load on this device, so the studio transcribes. Closing other apps may help. Using the studio instead deletes the model from this device."
											: `Get your text sooner: this device transcribes instead of the studio, and the audio stays on it. It makes more mistakes in some languages, such as Polish. A one-time download of ${SIZE}, best on Wi-Fi.`,
								),
							state === "downloading" &&
								h.p.class("meta").attr("role", "status").children(`Downloading… ${percent}%. Keep Brozzle open. The studio transcribes until it’s done.`),
							state === "loading" && h.p.class("meta").attr("role", "status").children("Loading the speech model…"),
							state !== "loading" &&
								Actions(
									h,
									state === "none"
										? press(h, "Download speech model", Change.Download())
										: state === "downloading"
											? press(h, "Stop download", Change.Decline())
											: state === "failed" && press(h, "Try again", Change.Retry()),
									(state === "kept" || state === "failed") &&
										press(h, "Use the studio instead", Change.Decline(), state === "failed" ? "text-button" : "button"),
								),
							error && h.p.class("problem").attr("role", "status").children(error),
						]),
			);
	},
});

/** What the microphone in the message box has to say. `offer` is false while the person does something else, and only a running download still shows. */
const momentOf = (speech: Speech | null, offer: boolean) => {
	if (speech?.state === "downloading") return "downloading";
	if (!speech || !offer) return;
	if (speech.state === "kept" && speech.isNew) return "done";
	if (speech.state === "none" && !speech.declined) return speech.error ? "failed" : "offer";
};
const offered = { props: Schema.Struct({ offer: Schema.Boolean }), ...shared };

/** The microphone's words above the message box, until the person answers. Its arrow points at the button that `.dictate` names. */
export const SpeechOffer = Html.component({ name: "SpeechOffer", ...offered }).make({
	init: () => ({ speech: null }),
	update: {
		Found: ($, { speech }) => $.evolve({ speech }),
		Download: ($) => $.run(Act.make({ act: download })),
		Decline: ($) => $.run(Act.make({ act: decline })),
		Retry: ($) => $.model,
	},
	view: (h, { speech }) => {
		const moment = momentOf(speech, h.props.offer);
		const no = press(h, "Nah", Change.Decline(), "text-button");
		return h.section
			.class("speech-offer")
			.attrs({ "aria-label": "Faster dictation", "data-moment": moment, hidden: moment ? undefined : "" })
			.onMount(watch())
			.children(
				moment === "offer" && [
					h.strong("I can type faster"),
					h.div.children(h.span(`On this device, ${SIZE}`), press(h, "Go on then", Change.Download(), "text-button"), no),
					h.span.class("speech-arrow").children(
						h.svg.attr("aria-hidden", "true").children(
							// Only the line stretches with the room it has. The head keeps its shape.
							h.svg.attrs({ viewBox: "0 0 60 100", preserveAspectRatio: "none" }).children(h.path.attr("d", "M6 9C46 0 40 66 22 93")),
							h.svg.attr("y", "100%").children(h.path.attr("d", "M21-19V-6L34-11")),
						),
					),
				],
				moment === "downloading" &&
					h.div.children(
						h.span.attr("role", "status").children(`${got(speech!.percent)}. Keep Brozzle open.`),
						press(h, "Stop", Change.Decline(), "text-button"),
					),
				moment === "done" && h.strong.attr("role", "status").children("All ears."),
				moment === "failed" && [
					h.strong("Dropped it."),
					h.div.children(h.span.attr("role", "status").children(speech!.error), press(h, "Pick it up", Change.Download(), "text-button"), no),
				],
			);
	},
});

/** Behind the icon of the Dictate button: it fills up with the download. */
export const SpeechFill = Html.component({ name: "SpeechFill", ...offered }).make({
	init: () => ({ speech: null }),
	update: { Found: ($, { speech }) => $.evolve({ speech }), Download: ($) => $.model, Decline: ($) => $.model, Retry: ($) => $.model },
	view: (h, { speech }) => {
		const moment = momentOf(speech, h.props.offer);
		return h.span
			.class("speech-fill")
			.attrs({ "aria-hidden": "true", "data-moment": moment, style: `--got: ${speech?.percent ?? 0}%` })
			.onMount(watch())
			.children(moment === "done" && h.svg.attr("viewBox", "-60 -60 120 120").children(h.path.attr("d", "M0-34V-52M17-31 27-47M-17-31-27-47")));
	},
});
