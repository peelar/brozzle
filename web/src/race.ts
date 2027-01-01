// A race between models in a chat: the agent's offer with the models to choose, and the race with every design on show.
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { AgentModel, Ask, Design, RaceView, RacerPick } from "../../src/api.ts";
import { liveModel, ModelView } from "./model-view.ts";
import { AppRoute, post, wire } from "./studio.ts";
import { duration, Icon, IconButton, size } from "./ui.ts";

const send = (path: string, body: object) => Effect.tryPromise({ try: (signal) => post(path, body, signal), catch: (error) => (error as Error).message });

const keyOf = ({ provider, model }: { provider: string; model: string }) => JSON.stringify([provider, model]);
const pickOf = ({ provider, id, name, providerName }: AgentModel): RacerPick => ({ provider, model: id, name, providerName });
const MOST = 4;

const OfferMessage = UiSchema.TaggedEnum({
	Swapped: { index: Schema.Number, racer: wire<RacerPick>() },
	Added: { racer: wire<RacerPick>() },
	Removed: { index: Schema.Number },
	Answered: { accept: Schema.Boolean },
	Failed: { error: Schema.String },
});
const AnswerOffer = Command.make(
	"AnswerRaceOffer",
	{ args: { chat: Schema.String, task: Schema.String, accept: Schema.Boolean, racers: wire<readonly { provider: string; model: string }[]>() } },
	(body) => send("race-offer", body).pipe(Effect.match({ onSuccess: () => Component.noop, onFailure: (error) => OfferMessage.Failed({ error }) })),
);

/** The agent's offer of a race. The person may swap the models, and only their tap starts it. */
export const RaceOffer = Html.component({
	name: "RaceOffer",
	props: Schema.Struct({ chat: Schema.String, ask: wire<Extract<Ask, { tool: "offer_race" }>>(), models: wire<readonly AgentModel[]>() }),
	model: Schema.Struct({ racers: wire<readonly RacerPick[]>(), busy: Schema.Boolean, error: Schema.String }),
	message: OfferMessage,
	restore: false,
}).make({
	init: ({ props }) => ({ racers: props.ask.racers, busy: false, error: "" }),
	update: {
		Swapped: ($, { index, racer }) => $.evolve({ racers: (racers) => racers.with(index, racer), error: "" }),
		Added: ($, { racer }) => $.evolve({ racers: (racers) => [...racers, racer], error: "" }),
		Removed: ($, { index }) => $.evolve({ racers: (racers) => racers.toSpliced(index, 1), error: "" }),
		Answered: ($, { accept }) =>
			$.model.busy
				? $.model
				: $.evolve({ busy: true, error: "" }).run(
						AnswerOffer.make({
							chat: $.props.chat,
							task: $.props.ask.task,
							accept,
							racers: $.model.racers.map(({ provider, model }) => ({ provider, model })),
						}),
					),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
	},
	view: (h, { racers, busy, error }) => {
		const { title } = h.props.ask;
		const offered = h.props.models.filter(({ textOnly }) => !textOnly);
		const isIn = (model: AgentModel) => racers.some((racer) => racer.provider === model.provider && racer.model === model.id);
		const next = offered.find((model) => model.recommendation && !isIn(model)) ?? offered.find((model) => !isIn(model));
		const choice = (racer: RacerPick, index: number) => {
			// Each model races once. The one picked here stays on its own list, also before the lists are loaded.
			const open = offered.filter((model) => !isIn(model) || (model.provider === racer.provider && model.id === racer.model)).map(pickOf);
			const list = open.some((one) => keyOf(one) === keyOf(racer)) ? open : [racer, ...open];
			const groups = [...Map.groupBy(list, ({ providerName }) => providerName)];
			return h.select
				.attrs({ "aria-label": `Model ${index + 1}`, disabled: busy ? "" : undefined })
				.value(keyOf(racer))
				.on("change", ({ value }) => OfferMessage.Swapped({ index, racer: list.find((one) => keyOf(one) === value) ?? racer }))
				.children(
					groups.map(([name, own]) =>
						h.optgroup
							.key(name)
							.attr("label", name)
							.children(
								own.map((one) =>
									h.option
										.key(keyOf(one))
										.attrs({ value: keyOf(one), selected: keyOf(one) === keyOf(racer) ? "" : undefined })
										.children(one.name),
								),
							),
					),
				);
		};
		return h.section
			.class("race-offer")
			.attr("aria-label", "Race between models")
			.children(
				h.p.class("race-title").children(`Race: ${title}`),
				h.p.class("meta").children("Each model makes its own design. You pick one. All of them use your plan or key."),
				h.ol.class("race-entrants").children(
					...racers.map((racer, index) =>
						h.li
							.key(`${index}`)
							.children(
								h.div.class("field").children(choice(racer, index)),
								racers.length > 2 &&
									IconButton(h, { icon: "close", label: `Leave out ${racer.name}`, disabled: busy, onPress: OfferMessage.Removed({ index }) }),
								!!racer.why && h.p.class("meta").children(racer.why),
							),
					),
					racers.length < MOST &&
						!!next &&
						h.li
							.key("add")
							.attr("data-open", "")
							.children(
								Button(h, { onPress: OfferMessage.Added({ racer: pickOf(next) }), props: { disabled: busy } })
									.class("race-add")
									.children(Icon(h, "plus"), "Add a model"),
							),
				),
				h.div.class("actions").children(
					Button(h, { onPress: OfferMessage.Answered({ accept: true }), props: { disabled: busy } })
						.class("button primary")
						.children("Start the race"),
					Button(h, { onPress: OfferMessage.Answered({ accept: false }), props: { disabled: busy } })
						.class("text-button")
						.children("Not now"),
				),
				error && h.p.class("note-error").attr("role", "alert").children(error),
			);
	},
});

/** Shows each next picture once it has come, so that the one before stays meanwhile. */
const ShowStill = Mount.makeStream("ShowStill", { args: { src: Schema.String } }, (node: HTMLImageElement, _, changes) => {
	let asked = 0;
	let shown = 0;
	return changes.pipe(
		Stream.tap(({ src }) =>
			Effect.sync(() => {
				const turn = ++asked;
				const next = new Image();
				next.onload = () => {
					// A slow picture never takes the place of a newer one.
					if (turn < shown) return;
					shown = turn;
					node.src = src;
					node.hidden = false;
				};
				next.src = src;
			}),
		),
		Stream.drain,
	);
});

type Lane = RaceView["racers"][number];
/** What a model has to show now: what it saved last, or the open design while it works. */
const shapeOf = ({ chat, name, saved, draft, state }: Lane, designs: readonly Design[] | null) => {
	const design = saved && designs?.find(({ id }) => id === saved.design);
	const version = design?.versions.find(({ number }) => number === saved!.version);
	if (draft?.bodies && (state === "designing" || (!version && (!saved || designs === null)))) {
		const { stl, steps, plates, paint } = liveModel(chat, draft);
		return { still: `api/draft/${chat}/${draft.revision}/preview.png`, model: { stl, steps, plates, paint, view: chat, label: `${name}’s design in 3D` } };
	}
	if (!version) return undefined;
	const { stl, plates, paint, pictures } = version;
	return { still: pictures[0] ?? null, model: { stl, plates, paint, view: chat, label: `${name}’s design in 3D` } };
};

/** In a few words, how a model does. */
const standing = ({ state, saved, draft, endedAt }: Lane, startedAt: number, isGone: boolean) => {
	if (isGone) return "Deleted";
	if (state === "designing") return saved ? `Improving v${saved.version}` : draft?.bodies ? "Designing" : "Thinking";
	if (!saved) return state === "stopped" ? "Stopped" : "No design";
	return endedAt ? `Ready in ${duration(Math.max(1, Math.round((endedAt - startedAt) / 60_000)))}` : "Ready";
};

const RaceMessage = UiSchema.TaggedEnum({
	Looked: { index: Schema.Number },
	Picked: { index: Schema.Number },
	Stopped: {},
	Settled: {},
	Failed: { error: Schema.String },
});
const settled = Effect.match({ onSuccess: () => RaceMessage.Settled(), onFailure: (error: string) => RaceMessage.Failed({ error }) });
const Pick = Command.make("PickRacer", { args: { race: Schema.String, racer: Schema.Number } }, (body) => send("races/pick", body).pipe(settled));
const Stop = Command.make("StopRace", { args: { race: Schema.String } }, (body) => send("races/stop", body).pipe(settled));

/** The race: every model's design next to the others as it grows, and the one the person looks at in 3D above them. */
export const RaceCard = Html.component({
	name: "RaceCard",
	props: Schema.Struct({ race: wire<RaceView>(), designs: Schema.NullOr(wire<readonly Design[]>()) }),
	model: Schema.Struct({ looked: Schema.NullOr(Schema.Number), busy: Schema.Boolean, error: Schema.String }),
	message: RaceMessage,
	restore: false,
}).make({
	init: () => ({ looked: null, busy: false, error: "" }),
	update: {
		Looked: ($, { index }) => $.evolve({ looked: index }),
		Picked: ($, { index }) =>
			$.model.busy ? $.model : $.evolve({ looked: index, busy: true, error: "" }).run(Pick.make({ race: $.props.race.id, racer: index })),
		Stopped: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Stop.make({ race: $.props.race.id }))),
		Settled: ($) => $.evolve({ busy: false }),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
	},
	view: (h, { looked, busy, error }) => {
		const { race, designs } = h.props;
		const { racers, startedAt, picked } = race;
		const shapes = racers.map((racer) => shapeOf(racer, designs));
		const isGone = racers.map(({ saved }) => !!saved && designs !== null && !designs.some(({ id }) => id === saved.design));
		const first = shapes.findIndex((shape) => shape !== undefined);
		const at = looked ?? picked ?? Math.max(first, 0);
		const racer = racers[at]!;
		const model = shapes[at]?.model;
		const isRunning = race.endedAt === undefined && racers.some(({ state }) => state === "designing");
		const ready = racers.filter(({ saved }) => saved).length;
		const isPicked = picked === at;
		const facts = [racer.providerName, racer.saved && size(racer.saved.size), racer.ranOn && `${racer.ranOn} answered in its place`]
			.filter(Boolean)
			.join(" · ");
		return h.section
			.class("race")
			.attrs({ "aria-label": `Race: ${race.title}`, "data-running": isRunning ? "" : undefined })
			.children(
				h.div.class("race-head").children(
					h.p.class("race-title").children(race.title),
					h.p.class("meta").attr("role", "status").children(`${ready} of ${racers.length} ready`),
					isRunning &&
						Button(h, { onPress: RaceMessage.Stopped(), props: { disabled: busy } })
							.class("text-button")
							.children(Icon(h, "stop"), "Stop"),
				),
				h.div.class("race-stage").children(
					model
						? ModelView(h, { ...model, isInline: true }, []).key(racer.chat)
						: h.p
								.key("empty")
								.class("race-empty meta")
								.children(
									isGone[at]
										? "Its design was deleted."
										: racer.state === "designing"
											? "The shape appears here as it is built."
											: (racer.error ?? "It was stopped before it had a design."),
								),
				),
				h.div
					.class("race-lanes")
					.attrs({ role: "group", "aria-label": "Designs", "data-count": `${racers.length}` })
					.children(
						racers.map((one, index) => {
							const still = shapes[index]?.still;
							return h.button
								.key(one.chat)
								.class("race-lane")
								.attrs({ type: "button", "aria-pressed": `${index === at}`, "data-state": one.state })
								.on("click", RaceMessage.Looked({ index }))
								.children(
									h.span
										.class("race-still")
										.attr("aria-hidden", "true")
										.children(
											Icon(h, "designs"),
											!!still &&
												h.img
													.key("still")
													.attrs({ alt: "", hidden: "" })
													.onMount(ShowStill({ src: still })),
										),
									h.strong(one.name),
									h.span
										.class("meta")
										.children(index === picked && Icon(h, "check"), index === picked ? "Your pick" : standing(one, startedAt, isGone[index]!)),
								);
						}),
					),
				h.div.class("race-about").children(
					h.p.children(h.strong(racer.name), h.span.class("meta").children(facts)),
					!!racer.said && racer.state !== "designing" && h.p(racer.said),
					racer.saved &&
						!isGone[at] &&
						h.div.class("actions").children(
							!isPicked &&
								Button(h, { onPress: RaceMessage.Picked({ index: at }), props: { disabled: busy } })
									.class("button", picked === undefined && "primary")
									.children(picked === undefined ? "Pick this one" : "Pick this one instead"),
							h.a
								.class(isPicked ? "button" : "text-button")
								.attr("href", AppRoute.Design.href({ params: { id: racer.saved.design }, search: { v: racer.saved.version, chat: race.chat } }))
								.children("Open design"),
						),
					error && h.p.class("note-error").attr("role", "alert").children(error),
				),
			);
	},
});
