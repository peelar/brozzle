// Settings → Devices: the speech model this device can keep, so dictation doesn't wait for the studio.
import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { canRun, download, hasFailed, isKept, remove, retry } from "./nano.ts";
import { attempt } from "./portal-common.ts";

const State = Schema.Literals(["checking", "unable", "none", "downloading", "kept", "failed", "loading"]);
const Change = UiSchema.TaggedEnum({
	Found: { state: State },
	Download: {},
	Progress: { percent: Schema.Number },
	Failed: { error: Schema.String },
	Remove: {},
	Retry: {},
});

const Look = Command.make("LookForSpeechModel", { args: {} }, () =>
	attempt(
		async () => Change.Found({ state: !(await canRun()) ? "unable" : !(await isKept()) ? "none" : hasFailed() ? "failed" : "kept" }),
		({ reason }) => Change.Failed({ error: reason }),
	),
);
const Forget = Command.make("RemoveSpeechModel", { args: {} }, () =>
	attempt(
		async () => {
			await remove();
			return Change.Found({ state: "none" });
		},
		({ reason }) => Change.Failed({ error: reason }),
	),
);

const Retry = Command.make("RetrySpeechModel", { args: {} }, () =>
	attempt(
		async () => Change.Found({ state: (await retry()) ? "kept" : "failed" }),
		({ reason }) => Change.Failed({ error: reason }),
	),
);

/** Downloads while it is on the page. Leaving stops it, and the files that are complete stay. */
const Downloading = Mount.makeStream("DownloadingSpeechModel", {}, () =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const controller = new AbortController();
				let shown = -1;
				const tell = (change: typeof Change.Type) => !controller.signal.aborted && Queue.offerUnsafe(queue, change);
				download(controller.signal, (share) => {
					const percent = Math.floor(share * 100);
					if (percent !== shown) tell(Change.Progress({ percent: (shown = percent) }));
				}).then(
					() => tell(Change.Found({ state: "kept" })),
					(error: Error) => tell(Change.Failed({ error: error.message })),
				);
				return controller;
			}),
			(controller) => Effect.sync(() => controller.abort()),
		),
	),
);

export const PhoneSpeech = Html.component({
	name: "PhoneSpeech",
	message: Change,
	restore: false,
	model: Schema.Struct({ state: State, percent: Schema.Number, error: Schema.String }),
}).make({
	init: ($) => $.set({ state: "checking", percent: 0, error: "" }).run(Look.make({})),
	update: {
		Found: ($, { state }) => $.evolve({ state, error: "" }),
		Download: ($) => $.evolve({ state: "downloading", percent: 0, error: "" }),
		Progress: ($, { percent }) => $.evolve({ percent }),
		Failed: ($, { error }) => $.evolve({ state: "none", error }),
		Retry: ($) => $.evolve({ state: "loading" }).run(Retry.make({})),
		Remove: ($) => $.evolve({ error: "" }).run(Forget.make({})),
	},
	view: (h, { state, percent, error }) =>
		h.section
			.class("notifications")
			.attr("hidden", state === "checking" || state === "unable" ? "" : undefined)
			.children(
				...(state === "checking" || state === "unable"
					? []
					: [
							h.div.class("settings-heading").children(h.h2("Dictation on this device")),
							h.p
								.class("meta")
								.children(
									state === "kept" || state === "loading"
										? "This device transcribes what you dictate. The audio stays on it. If it can’t, the studio does it."
										: state === "failed"
											? "The speech model couldn’t load on this device, so the studio transcribes. Closing other apps may help."
											: "Get your text sooner: this device transcribes instead of the studio, and the audio stays on it. A one-time download of 272 MB, best on Wi-Fi.",
								),
							state === "none" &&
								h.div
									.class("actions")
									.children(h.button.class("button").attr("type", "button").on("click", Change.Download()).children("Download speech model")),
							(state === "kept" || state === "failed") &&
								h.div.class("actions").children(
									state === "failed" && h.button.class("button").attr("type", "button").on("click", Change.Retry()).children("Try again"),
									h.button
										.class(state === "failed" ? "text-button" : "button")
										.attr("type", "button")
										.on("click", Change.Remove())
										.children("Remove speech model"),
								),
							state === "loading" && h.p.class("meta").attr("role", "status").children("Loading the speech model…"),
							state === "downloading" &&
								h.p.key("downloading").class("meta").attr("role", "status").onMount(Downloading({})).children(`Downloading… ${percent}%. Keep this page open.`),
							error && h.p.class("problem").attr("role", "status").children(error),
						]),
			),
});
