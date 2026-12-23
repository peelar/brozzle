// The speech model this device can keep, so dictation doesn't wait for the studio: the offer in the chat, and its card in Settings → Devices.
import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { decline, download, retry, type Speech, WatchSpeech } from "./nano.ts";
import { wire } from "./portal-common.ts";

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
											: "Get your text sooner: this device transcribes instead of the studio, and the audio stays on it. It makes more mistakes in some languages, such as Polish. A one-time download of 272 MB, best on Wi-Fi.",
								),
							state === "downloading" &&
								h.p.class("meta").attr("role", "status").children(`Downloading… ${percent}%. Keep Brozzle open. The studio transcribes until it’s done.`),
							state === "loading" && h.p.class("meta").attr("role", "status").children("Loading the speech model…"),
							state !== "loading" &&
								h.div
									.class("actions")
									.children(
										state === "none" && press(h, "Download speech model", Change.Download()),
										state === "downloading" && press(h, "Stop download", Change.Decline()),
										state === "failed" && press(h, "Try again", Change.Retry()),
										(state === "kept" || state === "failed") &&
											press(h, "Use the studio instead", Change.Decline(), state === "failed" ? "text-button" : "button"),
									),
							error && h.p.class("problem").attr("role", "status").children(error),
						]),
			);
	},
});

/** Above the message box until the person answers it, and while the model downloads. `offer` is false while they do something else. */
export const SpeechOffer = Html.component({ name: "SpeechOffer", props: Schema.Struct({ offer: Schema.Boolean }), ...shared }).make({
	init: () => ({ speech: null }),
	update: {
		Found: ($, { speech }) => $.evolve({ speech }),
		Download: ($) => $.run(Act.make({ act: download })),
		Decline: ($) => $.run(Act.make({ act: decline })),
		Retry: ($) => $.model,
	},
	view: (h, { speech }) => {
		const isDownloading = speech?.state === "downloading";
		const isOffered = speech?.state === "none" && !speech.declined && h.props.offer;
		return h.section
			.class("speech-offer")
			.attrs({ "aria-label": "Faster dictation", hidden: isDownloading || isOffered ? undefined : "" })
			.onMount(watch())
			.children(
				...(isDownloading
					? [
							h.p.attr("role", "status").children(`Downloading the speech model… ${speech.percent}%. Keep Brozzle open.`),
							press(h, "Stop", Change.Decline(), "text-button"),
						]
					: isOffered
						? [
								h.p.children(
									h.strong(speech.error ? "Couldn’t get the speech model" : "Get dictated text sooner"),
									h.span(speech.error || "Let this device transcribe. 272 MB, once, best on Wi-Fi."),
								),
								h.div
									.class("actions")
									.children(press(h, speech.error ? "Try again" : "Download", Change.Download()), press(h, "No thanks", Change.Decline(), "text-button")),
							]
						: []),
			);
	},
});
