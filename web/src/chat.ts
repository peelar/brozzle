import { AsyncResult } from "effect/reactivity";
import { projectLink } from "./project-editor.ts";
import { Fit } from "./fit.ts";
import { type PastChat, repeatedSteps } from "./chat-steps.ts";
import { checksOf, designCard, designCards, WORDS, withoutPictures } from "./chat-design.ts";
import { outcomeCard } from "./outcome.ts";
import { instructionsLink } from "./instructions.ts";
import { Checks } from "./checks.ts";
import { LiveCamera } from "./camera.ts";
import { dimensionForm, Dimensions, OWN } from "./dimensions.ts";
import { about, ChatMarkUp } from "./markup.ts";
import { DesignPicker } from "./design-picker.ts";
import { Dictate } from "./dictation.ts";
import { WarmSpeech } from "./nano.ts";
import { SpeechFill, SpeechOffer } from "./phone-speech.ts";
import { Effect, Option, Queue, Schema, type Scope, Stream } from "effect";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { Button, Collapsible, Dialog, FileDrop, Popover, Progress, VirtualKeyboard } from "effect/ui/kit";
import type { AgentChoices, AgentModel, AgentPick, Ask, AssistantPart, ChatEntry, Design, MessageReference, Project, Print, Slice } from "../../src/api.ts";
import { effortName, fitEffort, recommendedAgentModels } from "../../src/portable.ts";
import { awaiting, SwipeToMenu } from "./chats.ts";
import { designOf, printSubject, refOf, subjectOf } from "../../src/design-name.ts";
import { isDeclined } from "./printing.ts";
import { gcodeLink, printPage, slicedFacts, slicedFile } from "./print-page.ts";
import { firstRun, printerStep, signIn } from "./connections.ts";
import { AppRoute, type ChatTool, CHIP, type Draft, draftOf, Message, post, referenceKey, type Result, StudioDef, type StudioModel, wire } from "./studio.ts";
import {
	Actions,
	Blank,
	clock,
	DesignPicture,
	PrintColors,
	duration,
	FileName,
	Icon,
	IconButton,
	type IconName,
	PrintNote,
	turned,
	size,
	plannedPause,
	Warnings,
	weight,
	Wordmark,
} from "./ui.ts";
import { RaceCard, RaceOffer } from "./race.ts";
import { Crumbs, crumbs, here, PageHeader, wayBack } from "./trail.ts";
import { versionOf } from "./versions.ts";
import { poster } from "./poster.ts";
import { Specimen } from "./specimen.ts";
import { newId } from "./insecure.ts";
import { isLocal as isLocalDesign } from "./store.ts";
import { EditMessage, InlineBox, labelOf, messageTemplate } from "./inline-message.ts";

type H = Html.H<typeof Message.Type>;
type Call = Extract<AssistantPart, { type: "call" }>;

export const LogEnd = Html.ref("LogEnd", "div");
export const MessageBox = Html.ref("MessageBox", "textarea");
export const ActiveReference = Html.ref("ActiveReference", "button");

const NEAR_BOTTOM = 60;
/** What a reader scrolls with. `pointerdown` is the scrollbar. */
const HANDS = ["touchmove", "wheel", "keydown", "pointerdown"] as const;

/** Follows the conversation while the reader is at its end. Reports when they leave or come back. */
const FollowEnd = Mount.makeStream("FollowEnd", {}, (node: HTMLElement) =>
	Stream.callback<boolean>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				// Where the reader left this chat in this history entry. Going back returns there, once enough of it has come in.
				const entry = here();
				let place = entry.top;
				let following = place === undefined;
				// Returning from another view remounts this log at the end but keeps the old chat state.
				let reported: boolean | undefined;
				let last = 0;
				let touched = -Infinity;
				/** Runs while something the reader opened slides open. Its first pixels still leave the end near. */
				let opening: ReturnType<typeof setTimeout> | undefined;
				const isNear = () => node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_BOTTOM;
				const follow = (next: boolean) => {
					if (next && opening) return;
					following = next;
					if (reported !== next) Queue.offerUnsafe(queue, (reported = next));
				};
				const onScroll = () => {
					if (place !== undefined) {
						if (node.scrollTop === last) return;
						place = undefined;
					}
					// The chat also moves by itself when its content changes, so only a move up by hand means leaving.
					if (isNear()) follow(true);
					else if (node.scrollTop < last && performance.now() - touched < 1000) follow(false);
					last = node.scrollTop;
					entry.top = isNear() ? undefined : last;
				};
				const onTouch = () => void (touched = performance.now());
				// Something the reader opens grows downwards, away from the button they pressed. A print's warnings
				// grow upwards instead, which keeps the answer to it in sight below them.
				const onClick = ({ target }: MouseEvent) => {
					if ((target as Element).closest("[aria-expanded], :not(.warnings) > summary, .outcome button")) {
						following = false;
						clearTimeout(opening);
						opening = setTimeout(() => {
							opening = undefined;
							follow(isNear());
						}, 500);
					}
				};
				const observer = new ResizeObserver(() => {
					if (place !== undefined) {
						node.scrollTop = place;
						last = node.scrollTop;
					} else if (following) node.scrollTop = node.scrollHeight;
					follow(isNear());
				});
				observer.observe(node);
				observer.observe(node.firstElementChild!);
				node.addEventListener("scroll", onScroll, { passive: true });
				node.addEventListener("click", onClick);
				for (const type of HANDS) node.addEventListener(type, onTouch, { passive: true });
				return () => {
					clearTimeout(opening);
					observer.disconnect();
					node.removeEventListener("scroll", onScroll);
					node.removeEventListener("click", onClick);
					for (const type of HANDS) node.removeEventListener(type, onTouch);
				};
			}),
			(stop) => Effect.sync(stop),
		),
	),
);

const ShowFile = Mount.make("ShowFile", { args: { file: Schema.instanceOf(File) } }, (image: HTMLImageElement, { file }) =>
	Effect.acquireRelease(
		Effect.sync(() => (image.src = URL.createObjectURL(file))),
		(url) => Effect.sync(() => URL.revokeObjectURL(url)),
	).pipe(Effect.andThen(Effect.never)),
);

/**
 * Gives the text the width of the message box, with the controls in a row under it, on a phone and once the text needs
 * more than one line between them. It is always measured between them, so the answer never depends on the layout it
 * replaces and can't flip back and forth. Only an attribute changes, so typing goes on undisturbed. It starts before the
 * commit, so that the box is never painted in the wrong layout.
 */
const FitPrompt = Mount.make("FitPrompt", { beforeCommit: true }, (prompt: HTMLElement) =>
	// Not a scoped resource, which a mount that starts before the commit can't need.
	Effect.callback<never>(() => {
		const phone = matchMedia("(max-width: 430px)");
		const fit = () => {
			const text = prompt.querySelector<HTMLElement>(".grow")!;
			// Held while the box is measured, so that the conversation above doesn't move.
			prompt.style.minHeight = `${prompt.offsetHeight}px`;
			prompt.removeAttribute("data-stacked");
			// A long model name may leave too little room even for the placeholder. One line is 44 px tall.
			prompt.toggleAttribute("data-stacked", phone.matches || text.clientWidth < 220 || text.scrollHeight > 50);
			prompt.style.minHeight = "";
		};
		fit();
		// Typed, pasted, dictated and filled in text, and the model's name in the controls.
		const content = new MutationObserver(fit);
		content.observe(prompt, { subtree: true, childList: true, characterData: true, attributeFilter: ["data-text"] });
		let width = prompt.clientWidth;
		const size = new ResizeObserver(() => {
			// The next frame, because a new height inside this callback is reported as a loop.
			if (width !== (width = prompt.clientWidth)) requestAnimationFrame(fit);
		});
		size.observe(prompt);
		document.fonts.addEventListener("loadingdone", fit);
		return Effect.sync(() => {
			content.disconnect();
			size.disconnect();
			document.fonts.removeEventListener("loadingdone", fit);
		});
	}),
);

const isLocal = (url: string) => new URL(url, document.baseURI).origin === location.origin;
/** Another page of the studio, such as a shared design's, loads in full instead of as the app's Not Found. */
const isAppPage = (url: string) => {
	const { pathname, search } = new URL(url, document.baseURI);
	return Option.exists(AppRoute.parse(pathname + search), (route) => route._tag !== "NotFound");
};
/** A design's views end in `.png`; a chat's pictures are under `/api/images/`. */
const isPicture = (url: string) => {
	const { pathname } = new URL(url, document.baseURI);
	return pathname.startsWith("/api/images/") || /\.(png|jpe?g|gif|webp|avif)$/i.test(pathname);
};
const plain = (content: readonly Markdown.Inline[]): string =>
	content.map((node) => ("value" in node ? node.value : "content" in node ? plain(node.content) : node._tag === "Image" ? node.alt : "")).join("");

const markdown = (h: H, text: string) =>
	Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
		views: {
			// The studio's own links stay in the page, so that the Mac app never needs a second window: a picture opens larger over it, a page in its place.
			Link: (h, { url, content: words }, content) =>
				!isLocal(url)
					? h.a.attrs({ href: url, target: "_blank", rel: "noopener noreferrer" }).children(content)
					: isPicture(url)
						? ChatPicture(h, { key: url, props: { src: url, label: "Enlarge picture", text: plain(words) || url } })
						: h.a.attrs({ href: url, rel: isAppPage(url) ? undefined : "external" }).children(content),
			// The CSP allows only our own pictures.
			Image: (h, { url, alt }) =>
				isLocal(url) ? h.img.attrs({ src: url, alt }) : h.a.attrs({ href: url, target: "_blank", rel: "noopener noreferrer" }).children(alt || url),
			Table: (h, node, header, rows) => h.div.class("table").children(Markdown.defaultViews.Table(h, node, header, rows)),
			// A short cell, such as a name or a place, stays on one line where the table has room, so the long column wraps instead.
			TableCell: (h, cell, content, alignment, isHeader) =>
				(isHeader ? h.th : h.td)
					.class(plain(cell.content).length <= 20 && "short")
					.style({ textAlign: alignment === "None" ? undefined : alignment.toLowerCase() })
					.children(content),
		},
	}).class("prose");

const ZoomMessage = UiSchema.TaggedEnum({ Requested: { open: Schema.Boolean } });

/** A picture in the chat, or a link to one (`text`), opens larger over it, in the page, so that the Mac app has nothing to send to a browser. */
const ChatPicture = Html.component({
	name: "ChatPicture",
	props: Schema.Struct({ src: Schema.String, label: Schema.String, text: Schema.NullOr(Schema.String) }),
	model: Schema.Struct({ open: Schema.Boolean }),
	message: ZoomMessage,
	restore: false,
}).make({
	init: () => ({ open: false }),
	update: { Requested: ($, { open }) => $.evolve({ open }) },
	view: (h, { open }) =>
		Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => ZoomMessage.Requested({ open: true }),
				RequestedClose: () => ZoomMessage.Requested({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.span.children(
					h.props.text === null
						? dialog.trigger(h.button.class("picture-thumb").attr("aria-label", h.props.label)).children(h.img.attrs({ src: h.props.src, alt: "" }))
						: dialog.trigger(h.button.class("picture-link")).children(h.props.text),
					dialog
						.portal(h.div)
						?.children(
							dialog.backdrop(h.div.class("backdrop dark")),
							dialog
								.viewport(h.div.class("viewport"))
								.children(
									dialog
										.popup(h.div.class("zoom"))
										.children(
											dialog.title(h.h2.class("hidden")).children(h.props.label),
											h.img.class("picture").attrs({ src: h.props.src, alt: "" }),
											dialog.close(h.button.class("icon-button").attr("aria-label", "Close")).children(Icon(h, "close")),
										),
								),
						),
				),
		}),
});

const pictures = (h: H, urls: readonly string[]) =>
	urls.length > 0 &&
	h.div
		.class("pictures")
		.children(urls.map((src, index) => ChatPicture(h, { key: `${index}-${src}`, props: { src, label: `Enlarge picture ${index + 1}`, text: null } })));

const pretty = (text: string) => {
	try {
		return JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		return text;
	}
};

/** What the person sees of a tool: what it does while it runs, and what to say when it stops early. Other tools show only what they made. */
const TOOLS: Record<string, { doing: string; stopped: string }> = {
	...Object.fromEntries(
		// A chat from before the agent modelled itself has one design call for a whole part.
		["design", "new_design", "open_design", "call_command", "batch", "set_colors", "save_version"].map((name) => [
			name,
			{ doing: "Designing", stopped: "The design stopped before it finished." },
		]),
	),
	slice_model: { doing: "Slicing", stopped: "The slicing stopped before it finished." },
	request_print: { doing: "Asking to print", stopped: "The print request stopped before it reached you." },
	add_to_queue: { doing: "Queueing", stopped: "Queueing stopped before it finished." },
	camera_snapshot: { doing: "Peeking through the camera", stopped: "The camera picture didn’t come through." },
	sleep: { doing: "Planning to come back", stopped: "Couldn’t plan to come back." },
	notify_user: { doing: "Notifying you", stopped: "The notification didn’t go out." },
	get_printer_status: { doing: "Checking the printer", stopped: "Checking the printer stopped before it finished." },
	print_history: { doing: "Checking past prints", stopped: "Couldn’t look up past prints." },
	inspect_print: { doing: "Checking the print and its settings", stopped: "Couldn’t inspect that print." },
	search_threads: { doing: "Searching past chats", stopped: "Couldn’t search past chats." },
	read_thread: { doing: "Reading a past chat", stopped: "Couldn’t read that chat." },
	make_instructions: { doing: "Making instructions", stopped: "The instructions stopped before they were finished." },
	show_in_use: { doing: "Setting the scene", stopped: "The picture stopped before it was finished." },
	check_assembly: { doing: "Checking the fit", stopped: "The fit check stopped before it finished." },
	save_part: { doing: "Saving the part’s sizes", stopped: "The part wasn’t saved." },
	note_project: { doing: "Noting it in the project", stopped: "The note wasn’t kept." },
	inspect_mesh: { doing: "Inspecting the model", stopped: "Inspecting the model stopped before it finished." },
	preview_remix: { doing: "Changing the model", stopped: "Changing the model stopped before it finished." },
	save_remix: { doing: "Saving the model", stopped: "Saving the model stopped before it finished." },
};

/** The harness answers a call it cut short with this, instead of the tool's own words. */
const isCutShort = (text: string) => /^<harness>[\s\S]*was aborted/.test(text);

/** The words to show for a call that failed, or nothing when the agent's answer covers it. A design that fails always ended early. */
const failure = ({ name }: Call, { isError, text }: Result) => {
	const tool = TOOLS[name];
	return isError && tool && (name === "design" || isCutShort(text)) ? tool.stopped : undefined;
};

const CallFailedMessage = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean } });

const CallFailed = Html.component({
	name: "CallFailed",
	props: Schema.Struct({ call: wire<Call>(), result: wire<Result>(), text: Schema.String }),
	model: Schema.Struct({ open: Schema.Boolean }),
	message: CallFailedMessage,
	restore: false,
}).make({
	init: () => ({ open: false }),
	update: { Toggled: (_, { open }) => ({ open }) },
	view: (h, { open }) => {
		const { call, result, text } = h.props;
		return Collapsible(h, {
			props: { open },
			onEmit: { Toggled: ({ open }) => CallFailedMessage.Toggled({ open }), Settled: () => undefined },
			view: (collapsible) =>
				collapsible
					.root(h.div.class("call-failed").attr("role", "alert"))
					.children(
						h.div
							.class("call-failed-line")
							.children(Icon(h, "alert"), h.p(text), collapsible.trigger(h.button.class("call-details")).children("Details", Icon(h, "next"))),
						collapsible
							.panel(h.div.class("call-panel"))
							?.children(
								h.h4(call.name),
								h.pre.attr("tabindex", "0").children(JSON.stringify(call.args, null, 2)),
								h.h4("Failed with"),
								h.pre.attr("tabindex", "0").children(pretty(result.text)),
							),
					),
		});
	},
});

const doing = (parts: readonly AssistantPart[], { results, live }: StudioModel) => {
	const running = parts.findLast((part): part is Call => part.type === "call" && !results[part.id]);
	return `${(running && TOOLS[running.name]?.doing) ?? (live.modeling ? "Designing" : "On it")}…`;
};

/** `picture` is of the design it is about, and stands in the icon's place. */
const jobLink = (h: H, { icon, title, meta, href, picture }: { icon: IconName; title: string; meta: string; href: string; picture?: string | null }) =>
	h.a
		.class("job-link")
		.attr("href", href)
		.children(
			picture === undefined ? Icon(h, icon) : DesignPicture(h, picture, icon),
			h.span.class("job-link-text").children(h.strong(title), h.span.class("meta").children(meta)),
			Icon(h, "next"),
		);

/** The design page sends talk about it back to `chat`. */
const savedLink = (h: H, { design, version: v, size: mm }: NonNullable<Result["saved"]>, chat: string | null, designs: readonly Design[]) => {
	const plates = designs.find(({ id }) => id === design)?.versions.find(({ number }) => number === v)?.plates;
	return jobLink(h, {
		icon: "designs",
		title: `Saved v${v}`,
		meta: plates ? `${plates.length} plates` : size(mm),
		href: AppRoute.Design.href({ params: { id: design }, search: { v, ...(chat !== null && { chat }) } }),
	});
};

/** The past chats a reply read: a link to the one, or one line that opens to the links of several. */
const pastChats = (h: H, chats: readonly PastChat[]) => {
	const href = (id: string) => AppRoute.Chat.href({ params: { id } });
	const [first, ...others] = chats;
	if (!others.length) return jobLink(h, { icon: "chat", title: first!.title, meta: "Read past chat", href: href(first!.id) });
	return h.details
		.class("past-chats") // Leave the open state to the browser so it survives re-renders.
		.children(
			h.summary
				.class("job-link")
				.children(
					Icon(h, "chat"),
					h.span
						.class("job-link-text")
						.children(h.strong(`Read ${chats.length} past chats`), h.span.class("meta").children(chats.map(({ title }) => title).join(" · "))),
					Icon(h, "next"),
				),
			chats.map(({ id, title }) => h.a.key(id).attr("href", href(id)).children(h.span(title), Icon(h, "next"))),
		);
};

const outcome = (h: H, { id, name }: Call, result: Result | undefined, designs: readonly Design[]) => {
	if (!result) return false;
	if (result.isError || name !== "slice_model") return false;
	let made: Record<string, unknown>;
	try {
		made = JSON.parse(result.text) as Record<string, unknown>;
	} catch {
		return false;
	}
	const { print_time_minutes: minutes, filament_grams: grams } = made;
	if (typeof minutes !== "number" || typeof grams !== "number") return false;
	const cost = `${duration(minutes)}, ${weight(grams)}`;
	const href = AppRoute.Slicing.href({ search: { job: id } });
	if (typeof made.name !== "string") return jobLink(h, { icon: "slicing", title: "Sliced", meta: cost, href });
	// Results from before they said which design it was are told by the file's name.
	const from = made.design as { design_id: string; version: number; plate?: number } | null | undefined;
	const subject = subjectOf(made.name, from === undefined ? designOf(made.name, designs) : from && refOf({ ...from, design: from.design_id }), designs);
	return jobLink(h, { icon: "slicing", title: subject.name, meta: `Sliced · ${cost}`, href, picture: subject.picture });
};

const slicing = (h: H, { chat, slices }: StudioModel, designs: readonly Design[]) =>
	slices.filter((slice) => slice.chat === chat && slice.status === "slicing").map((slice) => sliceProgress(h, slice, designs));
const sliceProgress = (h: H, { id, file, design, stage, progress }: Slice, designs: readonly Design[]) => {
	const { name, picture } = subjectOf(file, design, designs);
	return h.a
		.key(id)
		.class("job-link")
		.attr("href", AppRoute.Slicing.href({ search: { job: id } }))
		.children(
			DesignPicture(h, picture, "slicing"),
			h.span
				.class("job-link-text")
				.children(
					h.strong(name),
					h.span.class("meta").children(["Slicing", stage, progress !== null && `${Math.round(progress)}%`].filter(Boolean).join(" · ")),
				),
			Icon(h, "next"),
			Progress(h, {
				key: id,
				props: { value: progress, valueText: stage ?? "Starting" },
				view: (bar) =>
					bar
						.root(h.div.class("progress").attr("aria-label", `Slicing ${name}`))
						.children(bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill")))),
			}),
		);
};

/** When the agent set itself to come back, and what for, from what `sleep` answered. */
function wakeUp(text: string): { at: string; note: string } | undefined {
	try {
		const { at, note } = JSON.parse(text) as Record<string, unknown>;
		return typeof at === "string" && typeof note === "string" && !Number.isNaN(Date.parse(at)) ? { at, note } : undefined;
	} catch {
		return undefined;
	}
}

const NONE: ReadonlySet<string> = new Set();
/** `taken` is what shows elsewhere in place of these parts, see `DesignCards` and `repeatedSteps`. */
const assistantParts = (
	h: H,
	chat: string | null,
	parts: readonly AssistantPart[],
	results: StudioModel["results"],
	designs: readonly Design[],
	taken = NONE,
) =>
	parts.map((part, index) => {
		if (part.type === "text") {
			const text = taken.has(WORDS) ? "" : withoutPictures(part.text, taken);
			return text.trim() !== "" && h.div.key(`${index}`).children(markdown(h, text));
		}
		if (taken.has(part.id)) return false;
		const result = results[part.id];
		const visual = result?.visual;
		if (visual?.kind === "project") {
			const { assembly } = visual;
			// The chat's header names its project, so a save says so in a line.
			if (visual.part) {
				const { id, name } = visual.part;
				return jobLink(h, { icon: "plug", title: name, meta: `Sizes · ${visual.name}`, href: projectLink(visual.id, "sizes", id) }).key(part.id);
			}
			if (!assembly)
				return (
					h.p
						.key(part.id)
						.class("meta")
						// One run of text, since the line lays its children side by side.
						.children(h.span.children("Kept in ", h.a.attr("href", projectLink(visual.id)).children(visual.name)))
				);
			return jobLink(h, {
				icon: "designs",
				title: visual.name,
				meta: `Fit check · ${checksOf(assembly)}`,
				href: projectLink(visual.id, "assembly", assembly.pin),
			}).key(part.id);
		}
		if (part.name === "note_project" && !result?.isError) {
			const { project, text } = part.args as { project?: string; text?: string };
			return (
				result &&
				h.p
					.key(part.id)
					.class("meta")
					.children(
						h.span.children(
							typeof project === "string" ? h.a.attr("href", projectLink(project, "notes")).children(result.text.replace(/\.$/, "")) : result.text,
							!!text && result.text.startsWith("Noted") && `: ${text}`,
						),
					)
			);
		}
		// The race has a row of its own, see `log`.
		if (visual?.kind === "race") return false;
		if (visual) {
			const design = designs.find((d) => d.id === visual.design);
			const version = design?.versions.find((v) => v.number === visual.version);
			if (!design || !version) return h.p.key(part.id).class("meta").children("Waiting for the saved version…");
			if (visual.kind === "instructions") {
				const guide = design.instructions?.find((g) => g.id === visual.id);
				return guide
					? jobLink(h, {
							icon: "designs",
							title: guide.title,
							meta: `Assembly · ${guide.steps.length} ${guide.steps.length === 1 ? "step" : "steps"} · v${guide.version}`,
							href: instructionsLink(design.id, guide.id),
						}).key(part.id)
					: h.p.key(part.id).class("meta").children("Waiting for the instructions…");
			}
			if (visual.kind === "checks") {
				return version.verification
					? Checks(h, { key: part.id, props: { report: version.verification, stl: version.stl, paint: version.paint, version: version.number } })
					: h.p.key(part.id).class("meta").children("This version has no saved checks.");
			}
			const test = design.fits?.find((f) => f.id === visual.id);
			return test
				? Fit(h, { key: part.id, props: { test, current: versionOf(design).number } })
				: savedLink(h, { design: design.id, version: version.number, size: version.size }, chat, designs);
		}
		if (part.name === "remember_preference" && !result?.isError) {
			return (
				result &&
				h.p
					.key(part.id)
					.class("meta")
					.children(result.text, " ", h.a.attrs({ href: "/memories", rel: "external" }).children("Manage memories"))
			);
		}
		if (part.name === "sleep" && !result?.isError) {
			const wake = result && wakeUp(result.text);
			return (
				wake &&
				h.p
					.key(part.id)
					.class("meta wake-up")
					.children(Icon(h, "clock"), h.span(`Comes back about ${clock(wake.at)}: ${wake.note}`))
			);
		}
		if (part.name === "ask_choice") return result ? oldQuestion(h, part, result) : false;
		// A taken offer shows as the saved project's card that follows.
		if (part.name === "offer_project" && !result?.isError)
			return !!result?.text.startsWith("The user tapped Not now") && h.p.key(part.id).class("meta").children("Not kept in a project");
		if (part.name === "offer_race" && !result?.isError)
			return !!result?.text.startsWith("The user tapped Not now") && h.p.key(part.id).class("meta").children("No race");
		if (part.name === "ask_dimensions" && !result?.isError) {
			if (!result) return false;
			return h.p
				.key(part.id)
				.class("meta")
				.children(result.text.startsWith("The user skipped measurements.") ? "Measurements skipped" : result.text);
		}
		const stopped = result && failure(part, result);
		const made = outcome(h, part, result, designs);
		const shown = result && pictures(h, result.pictures);
		return (
			(stopped || made || shown) &&
			h.div
				.key(part.id)
				.class("call")
				.children(stopped && CallFailed(h, { key: part.id, props: { call: part, result, text: stopped } }), made, shown)
		);
	});

const referenceIcon = { chat: "chat", design: "designs", project: "open" } as const;
const userMessage = (h: H, text: string, files: readonly string[], urls: readonly string[], references?: readonly MessageReference[]) =>
	h.div
		.class("bubble")
		.children(
			text !== "" && h.p(text),
			references?.length
				? h.ul.class("files").children(references.map((item) => h.li.key(referenceKey(item)).children(Icon(h, referenceIcon[item.kind]), labelOf(item))))
				: undefined,
			files.length > 0 && h.ul.class("files").children(files.map((name, index) => h.li.key(`${index}`).children(Icon(h, "file"), name))),
			pictures(h, urls),
		);

const entryView = (
	h: H,
	entry: ChatEntry,
	chat: string | null,
	results: StudioModel["results"],
	designs: readonly Design[],
	print: Print | undefined,
	taken: string,
) => {
	const row = h.li.key(entry.id).class(`entry ${entry.type}`);
	switch (entry.type) {
		case "user":
			return row.children(userMessage(h, entry.text, entry.files, entry.pictures, entry.references));
		case "assistant":
			return row.children(
				assistantParts(h, chat, entry.parts, results, designs, new Set(taken.split(" "))),
				entry.error && h.p.class("note-error").children(entry.error),
			);
		case "event":
			if (entry.job && print) {
				const { name, picture } = printSubject(print, designs);
				return row.children(
					DesignPicture(h, picture, "prints"),
					h.div.class("print-feedback").children(
						h.a
							.class("text-button")
							.attr("href", AppRoute.PrintJob.href({ params: { id: entry.job } }))
							.children(print.finished ? `${name} · ${print.note}` : name),
						print.finished ? outcomeCard(h, entry.job, print, print.chat) : h.p(entry.text),
					),
				);
			}
			return row.children(Icon(h, entry.wake ? "clock" : entry.race ? "designs" : "prints"), h.span(entry.text));
		case "topic":
			return row.children(h.span("New topic"));
		// Shown with its call.
		case "result":
			return row.attr("hidden", "");
	}
};

/** What the agent said while it corrected its design. The newest shows while the work goes on, and all of them on demand. */
const remarksOf = (h: H, remarks: readonly string[], isLive: boolean) => {
	const now = isLive ? remarks.at(-1) : undefined;
	const earlier = now === undefined ? remarks : remarks.slice(0, -1);
	return [
		earlier.length > 0 &&
			h.details
				.key("remarks")
				.class("remarks")
				.children(
					h.summary.class("text-button").children(`${earlier.length} ${earlier.length === 1 ? "note" : "notes"} on the way`),
					earlier.map((text, index) => h.div.key(`${index}`).children(markdown(h, text))),
				),
		now !== undefined && h.div.key("now").children(markdown(h, now)),
	];
};

const PRINT_STATUS = {
	awaiting_approval: "Your call",
	starting: "Starting",
	waiting: "Waiting",
	printing: "Printing",
	done: "Closed",
} as const;

/** The buttons while it asks, on its card and its page. Afterwards how the print goes or went. */
const answer = (h: H, job: string, print: Print, isAnswered: boolean) => {
	const { status, note, code, progress } = print;
	return h.div.class("approval-foot").children(
		status === "awaiting_approval"
			? [
					Button(h, { onPress: Message.ClickedDecision({ job, allow: true }), props: { disabled: isAnswered } })
						.class("button primary")
						.children("Plate is clear, print it"),
					Button(h, { onPress: Message.ClickedDecision({ job, allow: false }), props: { disabled: isAnswered } })
						.class("button")
						.children("Not now"),
				]
			: Progress(h, {
					key: job,
					props: { value: status === "printing" ? progress : status === "done" ? null : 0, valueText: note },
					view: (bar) =>
						status === "done"
							? h.p(
									isDeclined(print) ? "Nothing was printed. It stayed in the queue." : PrintNote(h, note, code),
									code && h.span(" ", h.a.attr("href", AppRoute.Printer.href()).children("Test control in Settings")),
								)
							: bar
									.root(h.div.class("progress").attr("aria-label", "Print progress"))
									.children(
										h.p(h.span(note), status === "printing" && progress !== null && h.strong(`${Math.round(progress)}%`)),
										bar.track(h.div.class("track")).children(bar.indicator(h.div.class("fill"))),
									),
				}),
	);
};

/** Where the print will pause for the person. Before the approval it would start now, so the clock time counts from now. */
const pauses = (h: H, { facts, status }: Print) =>
	(facts.pauses ?? []).map(({ layer, minutes, reason }) =>
		h.p.class("approval-pause").children(Icon(h, "pause"), plannedPause(layer, status === "awaiting_approval" ? Date.now() + minutes * 60_000 : null, reason)),
	);

const sticker = (h: H, print: Print) =>
	h.span
		.class("sticker")
		.attr("role", "status")
		.children(isDeclined(print) ? "Declined" : PRINT_STATUS[print.status]);

const estimates = ({ facts }: Print) => ({
	time: facts.minutes === null ? "Unknown" : duration(facts.minutes),
	grams: facts.grams === null ? "Unknown" : weight(facts.grams),
});

/** A job in its chat shows its facts only while it asks. Once answered, it is compact and links to its page, which has them. */
const approvalCard = (h: H, job: string, print: Print, designs: readonly Design[] | null, isAnswered: boolean) => {
	const { facts, status } = print;
	const subject = printSubject(print, designs);
	const { name, picture, isDeleted } = subject;
	const href = AppRoute.PrintJob.href({ params: { id: job } });
	const isAsking = status === "awaiting_approval";
	const fact = (label: string, value: string) => h.div(h.dt(label), h.dd(value));
	const { time, grams } = estimates(print);
	const orientation = turned(facts.rotation);
	return h.section
		.key(job)
		.class("approval approval-linked", isAsking ? "approval-pending" : "approval-compact")
		.attrs({ "aria-label": `Print ${name}`, "data-status": status })
		.children(
			h.header(
				!isAsking && DesignPicture(h, picture, "prints"),
				h.h2(
					h.a
						.class("approval-job-link")
						.attrs({ href, "aria-label": `Open print job: ${name}` })
						.children(isAsking ? "Print this?" : name, Icon(h, "next")),
				),
				!isAsking && sticker(h, print),
			),
			isAsking && [
				h.div.children(
					// It stays in sight while the rest of the card scrolls, since the chat opens at the buttons.
					h.a
						.class("approval-design")
						.attrs({ href, tabindex: "-1" })
						.children(
							DesignPicture(h, picture, "prints"),
							h.span.children(h.strong(name), isDeleted && h.span.class("meta").children("Its design was deleted.")),
						),
					h.div
						.class("approval-details")
						.children(
							h.div
								.class("approval-facts")
								.children(
									h.dl.class("approval-estimates").children(fact("Time", time), fact("Weight", grams), fact("Printer", facts.printer)),
									h.dl(fact("Filament", facts.filament)),
									h.details.children(
										h.summary.class("text-button").children("Print settings"),
										h.dl(
											fact("Layer height", facts.layer),
											fact("Build plate", facts.plate),
											orientation && fact("Orientation", orientation),
											h.div(h.dt("File"), h.dd(FileName(h, facts.file))),
										),
									),
								),
							print.camera && LiveCamera(h, print.camera, facts.printer, "Build plate · Live"),
						),
				),
				PrintColors(h, facts, subject.isColored),
				...pauses(h, print),
				Warnings(h, print.warnings, facts.ignoresFilamentCheck),
			],
			answer(h, job, print, isAnswered),
		);
};

const printJob = (h: H, job: string, print: Print, model: StudioModel, designs: readonly Design[] | null, isLoading: boolean) => {
	const { facts, status, local, camera } = print;
	const subject = printSubject(print, designs);
	const isAsking = status === "awaiting_approval";
	const { time, grams } = estimates(print);
	const file = slicedFile(model, local?.fileId, { ...(local?.mode && { mode: local.mode }), filament: facts.filament });
	const reply = answer(h, job, print, model.decided.includes(job));
	return printPage(h, {
		id: job,
		label: `Print ${subject.name}`,
		subject,
		isLoading,
		gcode: file?.gcode,
		state: status,
		status: sticker(h, print),
		news: isAsking ? [] : [reply, ...(status === "done" ? [] : pauses(h, print))],
		essentials: [
			["Time", time],
			["Weight", grams],
			["Filament", facts.filament],
			["Printer", facts.printer],
		],
		next: isAsking
			? [
					PrintColors(h, facts, subject.isColored),
					...pauses(h, print),
					Warnings(h, print.warnings, facts.ignoresFilamentCheck),
					camera && LiveCamera(h, camera, facts.printer, "The plate now, live"),
					reply,
				]
			: [],
		details: [
			["Layer height", facts.layer],
			["Build plate", facts.plate],
			["Orientation", turned(facts.rotation)],
			...slicedFacts(file?.sliced, facts.filament),
			["File", FileName(h, facts.file)],
		],
		foot: file && gcodeLink(h, file.gcode, facts.file).class("text-button"),
	});
};

export const printJobView = StudioDef.fragment((h, model: StudioModel, job: string) => {
	const print = model.prints[job];
	const designs = AsyncResult.getOrElse(h.queries.designs, () => null);
	return h.main.class("page").children(
		PageHeader(h, {
			back: wayBack(model, designs ?? [], print ? AppRoute.Chat({ params: { id: print.chat } }) : AppRoute.Prints()),
			of: crumbs.printing(),
			title: "Print job",
		}),
		print
			? printJob(h, job, print, model, designs, AsyncResult.isInitial(h.queries.designs))
			: model.chats === null
				? h.div.attrs({ "aria-busy": "true", "aria-label": "Loading the print job" })
				: Blank(h, "prints", "Print job missing", "It was deleted, or the link is wrong."),
	);
});

/** Open prints of this chat, and those answered on this page until the next message. */
const openPrints = ({ chat, prints, decided }: StudioModel) =>
	Object.entries(prints)
		.filter(([job, print]) => print.chat === chat && (print.status !== "done" || decided.includes(job)))
		.sort(([a], [b]) => Number(a) - Number(b));

/** Named one by one, so that an iPhone hands over a JPEG. The agent can't read its HEIC photos. */
export const PHOTOS = ["image/jpeg", "image/png", "image/webp"];

const STARTERS = [
	{ text: "Design a wall hook for headphones", icon: "designs" },
	{ text: "Slice this file for PLA", icon: "palette" },
	{ text: "What is the printer doing?", icon: "prints" },
] as const;
const PRINTERLESS_STARTERS = [
	{ text: "Design a wall hook for headphones", icon: "designs" },
	{ text: "Design a box with a lid, 80 × 50 × 30 mm", icon: "designs" },
	{ text: "Design a stand for a phone", icon: "designs" },
] as const;

const greetings = [
	{ src: "/cookin.svg", alt: "cookin’?" },
	{ src: "/brewin.svg", alt: "brewin’?" },
	{ src: "/buildin.svg", alt: "buildin’?" },
	{ src: "/whippin.svg", alt: "whippin’ up?" },
];

// Pick once when the empty studio opens, so typing never changes the lettering.
const Greeting = Html.component({
	name: "Greeting",
	props: Schema.Struct({}),
	model: Schema.Number,
	message: Schema.Never,
	restore: false,
}).make({
	init: () => Math.floor(Math.random() * greetings.length),
	update: ($) => $.model,
	view: (h, index) => h.h2.class("tag").children("What are we ", h.span.class("lettering").children(h.img.attrs(greetings[index]!))),
});

const providerNotice = (h: H) =>
	h.div
		.class("first-step")
		.children(
			h.p.class("meta").children("Built-in chat needs an AI provider."),
			h.a.class("text-button").attr("href", AppRoute.Agents.href()).children("Connect a provider"),
		);

const welcome = StudioDef.fragment((h, model: StudioModel, designs: readonly Design[]) => {
	const onboarding = firstRun(model, h.queries.designs) === true;
	const { account, connection, mcpChosen } = model;
	const isReady = connection?.step === "ready";
	if (mcpChosen && account?.signedIn === false) return h.div.class("welcome setup").children(providerNotice(h));
	if (account?.signedIn === false || onboarding) {
		return h.div
			.class("welcome setup")
			.children(
				account?.signedIn === false
					? h.div
							.class("first-step")
							.children(
								onboarding && h.p.class("eyebrow").children("Step 1 of 2"),
								h.h2("Connect AI"),
								!account.providers.some((provider) => provider.link) &&
									h.p(onboarding ? "Use your paid ChatGPT plan to design parts in chat." : "No AI provider is connected to this studio. Connect one to chat."),
								signIn(h, account, onboarding),
							)
					: printerStep(h),
			);
	}
	if (model.chat === null) {
		const activity = poster(h, model, designs);
		if (activity) return activity;
	}
	return h.div.class("welcome").children(
		h.div
			.class("intro")
			.children(
				Greeting(h, { props: {} }),
				h.p(
					isReady
						? "Describe a part or attach a model. Brozzle designs it, slices it and queues it. Only you start a print."
						: "Describe a part or attach a model. Save your design, slice it and download the files to print yourself.",
				),
			),
		h.lazy(Specimen),
		h.div.class("starters").children(
			(isReady ? STARTERS : PRINTERLESS_STARTERS).map(({ text, icon }) =>
				Button(h, { onPress: Message.UpdatedText({ text }) })
					.key(text)
					.class("button")
					.children(Icon(h, icon), h.span(text), Icon(h, "next")),
			),
		),
	);
});

/** A failed run also leaves its error in the answer, where it is shown already. */
const lastError = (entries: readonly ChatEntry[]) => {
	const last = entries.at(-1);
	return last?.type === "assistant" ? last.error : undefined;
};

/** The saved designs the chat made or has open, the latest first. */
const designsOf = (model: StudioModel, designs: readonly Design[]) => {
	const ids = (model.entries ?? []).flatMap((entry) =>
		entry.type !== "result" ? [] : (entry.saved?.design ?? (entry.visual && "design" in entry.visual ? entry.visual.design : [])),
	);
	return [...new Set([...ids.reverse(), model.openDesign?.base?.id])].flatMap((id) => designs.find((design) => design.id === id) ?? []);
};

const waitingFor = (h: H, key: string) => h.p.key(key).class("meta").children("Loading the design…");

/** What a paused call of the agent asks the person to do. Answering it goes back to the call. */
const asked = (h: H, chat: string, ask: Ask, designs: readonly Design[], models: readonly AgentModel[]) => {
	if (ask.tool === "ask_dimensions") return dimensionForm(h, chat, ask);
	if (ask.tool === "offer_project") return ProjectOffer(h, { key: ask.task, props: { chat, ask } });
	if (ask.tool === "offer_race") return RaceOffer(h, { key: ask.task, props: { chat, ask, models } });
	const design = designs.find(({ id }) => id === ask.design);
	const version = design?.versions.find(({ number }) => number === ask.version);
	if (!design || !version) return waitingFor(h, ask.task);
	const answer = { chat, task: ask.task };
	return ChatMarkUp(h, { key: ask.task, props: { design, version: ask.version, request: ask.request, asked: answer } });
};

const LETTERS = ["A", "B", "C", "D"];
const option = <M>(h: Html.H<M>, index: number, text: string) => [h.span.class("question-letter").children(LETTERS[index]!), h.span(text)];

/** A question of a tool there once was, with the pick as the person's reply. One that ended without an answer lists its options. */
const oldQuestion = (h: H, part: Call, result: Result) => {
	const { question, options } = (part.args ?? {}) as { question?: string; options?: string[] };
	const letter = /^The user chose ([A-D]):/.exec(result.text)?.[1];
	const index = letter ? LETTERS.indexOf(letter) : -1;
	return h.div
		.key(part.id)
		.class("question")
		.children(
			question && h.p.class("question-text").children(question),
			result.isError
				? h.p.class("meta").children(options?.join(" · "))
				: h.div
						.class("bubble question-reply")
						.children(index >= 0 && options?.[index] ? h.p.children(option(h, index, options[index])) : h.p.class("meta").children("Answered in a message")),
		);
};

const OfferMessage = UiSchema.TaggedEnum({ Answered: { accept: Schema.Boolean }, Failed: { error: Schema.String } });
const AnswerOffer = Command.make("AnswerProjectOffer", { args: { chat: Schema.String, task: Schema.String, accept: Schema.Boolean } }, (body) =>
	Effect.tryPromise({ try: (signal) => post("project-offer", body, signal), catch: (e) => (e as Error).message }).pipe(
		Effect.match({ onSuccess: () => Component.noop, onFailure: (error) => OfferMessage.Failed({ error }) }),
	),
);

/** The agent's offer to keep the chat in a project. Only a tap on the primary lets it save one. */
const ProjectOffer = Html.component({
	name: "ProjectOffer",
	props: Schema.Struct({ chat: Schema.String, ask: wire<Extract<Ask, { tool: "offer_project" }>>() }),
	model: Schema.Struct({ busy: Schema.Boolean, error: Schema.String }),
	message: OfferMessage,
	restore: false,
}).make({
	init: () => ({ busy: false, error: "" }),
	update: {
		Answered: ($, { accept }) =>
			$.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(AnswerOffer.make({ chat: $.props.chat, task: $.props.ask.task, accept })),
		Failed: ($, { error }) => $.evolve({ busy: false, error }),
	},
	view: (h, { busy, error }) => {
		const { name, project, contents } = h.props.ask;
		return h.section
			.class("project-offer")
			.attr("aria-label", "Project")
			.children(
				h.p.class("project-offer-title").children(project ? `This belongs in ${name}` : "This sounds like a project"),
				h.p.class("meta").children(project ? contents : `${name}: ${contents}`),
				Actions(
					h,
					Button(h, { onPress: OfferMessage.Answered({ accept: true }), props: { disabled: busy } })
						.class("button primary")
						.children(project ? `Add to ${name}` : "Create project"),
					Button(h, { onPress: OfferMessage.Answered({ accept: false }), props: { disabled: busy } })
						.class("text-button")
						.children("Not now"),
				),
				error && h.p.class("note-error").attr("role", "alert").children(error),
			);
	},
});

/** What the person opened from the + menu. What it makes goes into his message. */
const own = (h: H, tool: ChatTool, designs: readonly Design[]) => {
	const close = () => Message.OpenedTool({ tool: null });
	if (tool.kind === "measure")
		return Dimensions(h, {
			key: `measure-${tool.photo}`,
			props: { chat: null, part: { ...OWN, title: tool.photo ? "Measure from a photo" : "Measure", photo: tool.photo } },
			onEmit: { Done: ({ text }) => Message.MadeWithTool({ text, files: [] }), Closed: close },
		});
	const design = designs.find(({ id }) => id === tool.design);
	if (!design) return waitingFor(h, `tool-${tool.design}`);
	const version = versionOf(design);
	return ChatMarkUp(h, {
		key: `markup-${design.id}`,
		props: { design, version: version.number, request: null, asked: null },
		onEmit: { Done: ({ file }) => Message.MadeWithTool({ text: about(design, version.number), files: [file] }), Closed: close },
	});
};

/** Use only the suggestions from the current turn, after the tool has succeeded. */
export const suggestedReplies = (model: StudioModel) => {
	const { chat, live, results } = model;
	const { sending, text, files, references } = draftOf(model, chat);
	if (
		chat === null ||
		live.busy ||
		live.failure ||
		live.ask ||
		live.queued.length ||
		model.tool ||
		model.voice ||
		model.account?.signedIn === false ||
		sending ||
		text ||
		files.length ||
		references.length ||
		openPrints(model).some(([job, print]) => print.status === "awaiting_approval" && !model.decided.includes(job))
	)
		return [];
	const entries = model.entries ?? [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (entry.type === "result") continue;
		if (entry.type !== "assistant" || entry.error) break;
		const call = entry.parts.findLast((part) => part.type === "call" && part.name === "suggest_replies" && results[part.id]?.isError === false);
		if (call?.type !== "call") continue;
		const replies = (call.args as { replies?: unknown } | null)?.replies;
		return Array.isArray(replies)
			? [...new Set(replies.filter((reply): reply is string => typeof reply === "string").map((reply) => reply.replaceAll(CHIP, "").trim()))]
					.filter((reply) => reply.length > 0 && reply.length <= 90)
					.slice(0, 4)
			: [];
	}
	return [];
};

const NO_DESIGNS: readonly Design[] = [];
const log = StudioDef.fragment((h, model: StudioModel) => {
	const { draft, busy, failure, queued } = model.live;
	const entries = model.entries ?? [];
	const loaded = AsyncResult.getOrElse(h.queries.designs, () => null);
	const designs = loaded ?? NO_DESIGNS;
	const builds = AsyncResult.getOrElse(h.queries.projects, () => []);
	const { openDesign } = model;
	const { after, taken } = designCards(entries, model.live.modeling && openDesign?.bodies ? openDesign : null, ({ design, version }) => {
		const { bodies = [], paint } = designs.find(({ id }) => id === design)?.versions.find(({ number }) => number === version) ?? {};
		return bodies.length > 1 || !!paint;
	});
	const steps = repeatedSteps(entries, model.chat);
	const lastAnswer = entries.findLastIndex(({ type }) => type === "assistant");
	const answer = entries[lastAnswer];
	const cards = openPrints(model);
	const isSignedOut = model.account?.signedIn === false;
	const isBlank = model.account !== null && model.entries?.length === 0 && !busy && cards.length === 0 && queued.length === 0;
	const suggestions = suggestedReplies(model);
	return (
		h.div
			// Each chat begins at its end.
			.key(model.chat ?? "new")
			.class("log")
			.attrs({ role: "log", "aria-label": "Conversation", tabindex: "0" })
			.onMount(FollowEnd({}).pipe(Mount.map((atBottom) => Message.ScrolledLog({ atBottom }))))
			.children(
				h.div.class("log-content").children(
					isBlank && welcome(h, model, designs),
					h.ol.class("entries").children(
						// h.lazy keys each row by its first argument. The chat id is the same for every row.
						entries.flatMap((entry) => [
							h.lazy(
								entryView,
								entry,
								model.chat,
								model.results,
								designs,
								entry.type === "event" && entry.job ? model.prints[entry.job] : undefined,
								[...(taken.get(entry.id) ?? []), ...(steps.taken.get(entry.id) ?? [])].join(" "),
							),
							...(entry.type === "result" && entry.visual?.kind === "race"
								? model.races
										.filter(({ id }) => entry.visual?.kind === "race" && id === entry.visual.id)
										.map((race) =>
											h.li
												.key(`race-${race.id}`)
												.class("entry assistant")
												.children(RaceCard(h, { key: race.id, props: { race, designs: loaded } })),
										)
								: []),
							...(steps.chats.has(entry.id)
								? [
										h.li
											.key(`chats-${entry.id}`)
											.class("entry assistant")
											.children(pastChats(h, steps.chats.get(entry.id)!)),
									]
								: []),
							...(after.get(entry.id) ?? []).map((card) =>
								h.li
									.key(card.key)
									.class("entry assistant")
									.children(
										designCard(h, card, {
											chat: model.chat!,
											openDesign,
											isBusy: busy,
											designs: loaded,
											builds,
											onGo: (request) => Message.ClickedVersion({ request }),
										}),
										remarksOf(h, card.remarks, card.isLive),
									),
							),
						]),
					),
					model.live.ask && model.chat && asked(h, model.chat, model.live.ask, designs, AsyncResult.getOrElse(h.queries.agents, () => null)?.models ?? []),
					busy &&
						!model.live.ask &&
						h.div
							.class("entry assistant")
							.attr("aria-live", "off")
							.children(
								assistantParts(h, model.chat, draft, model.results, designs),
								h.p
									.class("working")
									.children(
										h.span.class("rattle").attr("aria-hidden", "true"),
										doing([...(answer?.type === "assistant" ? answer.parts : []), ...draft], model),
									),
							),
					slicing(h, model, designs),
					queued.map((message, index) =>
						h.div
							.key(`queued-${index}`)
							.class("entry user queued")
							.children(userMessage(h, message.text, message.files, [], message.references), h.span.class("queued-note").children(Icon(h, "clock"), "Next up")),
					),
					failure && !isSignedOut && failure !== lastError(entries) && h.p.class("problem").attr("role", "alert").children(failure),
					cards.map(([job, print]) => approvalCard(h, job, print, designs, model.decided.includes(job))),
					suggestions.length > 0 &&
						h.div.attrs({ role: "group", "aria-label": "Suggested replies" }).children(
							h.p.class("meta").children("Suggested replies"),
							h.div.class("suggested-replies").children(
								suggestions.map((text) =>
									Button(h)
										.key(text)
										.class("text-button")
										.on("click", () => Message.SubmittedMessage({ id: newId(), suggestion: { chat: model.chat, text } }))
										.children(Icon(h, "send"), text),
								),
							),
						),
					// What the person opened comes last, where the + menu that opened it is.
					model.tool && own(h, model.tool, designs),
					model.account?.signedIn === false &&
						!isBlank &&
						(model.mcpChosen
							? providerNotice(h)
							: h.section.class("first-step").attr("aria-label", "Sign in").children(h.h2("Sign in to go on"), signIn(h, model.account))),
					h.div.ref(LogEnd),
				),
			)
	);
});

/** What the message box takes, dropped or picked. */
export const ATTACHABLE = [".stl", ".step", ".stp", ".3mf", ".txt", ".md", ".csv", ".json", ...PHOTOS];
/** The + menu of the message box: files, and the things the person makes in the chat for the agent. */
const chatTools = (h: H, open: boolean, hasDesigns: boolean, disabled: boolean) => {
	const item = (key: string, icon: IconName, label: string, press: typeof Message.Type, detail?: string) =>
		Button(h, { onPress: press })
			.key(key)
			.class("design-action")
			.children(Icon(h, icon), detail ? h.span.class("tool-label").children(label, h.span.class("meta").children(detail)) : label);
	return Popover(h, {
		props: { open, side: "top", align: "start", sideOffset: 6 },
		onEmit: {
			RequestedOpen: () => Message.ToggledTools({ open: true }),
			RequestedClose: () => Message.ToggledTools({ open: false }),
			Settled: () => undefined,
		},
		view: (popup) =>
			h.div.class("chat-tools").children(
				popup
					.trigger({
						element: h.button
							.class("icon-button")
							.attrs({ "aria-label": "Add", title: "Attach, measure or draw on a design", disabled: disabled ? "" : undefined }),
					})
					.children(Icon(h, "plus")),
				popup
					.portal(h.div)
					?.children(
						popup
							.positioner(h.div)
							.children(
								popup
									.popup(h.div.class("design-actions chat-tools-menu"))
									.children(
										popup.title(h.h2.class("hidden")).children("Add to the chat"),
										item("files", "attach", "Attach files", Message.ClickedAttach({ photos: false }), "Models, pictures, text"),
										item("photos", "photo", "Add photos", Message.ClickedAttach({ photos: true })),
										hasDesigns && item("designs", "designs", "Designs", Message.ToggledDesigns({ open: true }), "Draw on one or add it"),
										item("reference", "open", "Reference", Message.OpenedReferences(), "@ Chat or project"),
										h.hr.key("tools-line"),
										item("measure", "ruler", "Measure", Message.OpenedTool({ tool: { kind: "measure", photo: false } })),
										item("photo-measure", "fit", "Measure from a photo", Message.OpenedTool({ tool: { kind: "measure", photo: true } }), "With a paper square"),
									),
							),
					),
			),
	});
};

/**
 * The model and effort of the open chat, as quiet words in the message box that open a menu. A chat starts with the
 * defaults from Settings, and a pick holds for it from its next message on. The shortlist doesn't change that pick.
 */
const agentControl = (h: H, model: StudioModel, choices: AgentChoices | null, disabled: boolean) => {
	if (!choices || model.account?.signedIn === false) return false;
	const own = model.chat === null ? model.newAgent : (model.chats?.find(({ id }) => id === model.chat)?.agent ?? {});
	const { models, providers, chat: defaults } = choices;
	const find = (pick: AgentPick) =>
		pick.model
			? pick.provider
				? models.find((m) => m.provider === pick.provider && m.id === pick.model)
				: models.find((m) => m.id === pick.model)
			: undefined;
	const current = find(own) ?? find(defaults) ?? models[0];
	if (!current) return false;
	const effort = fitEffort(current.efforts, own.effort ?? defaults.effort);
	const defaultEffort = fitEffort(current.efforts, defaults.effort);
	const multiProvider = providers.length > 1;
	const ambiguousName = multiProvider && models.filter((m) => m.name === current.name).length > 1;
	const triggerModel = ambiguousName ? `${current.providerName} · ${current.name}` : current.name;
	const recommended = recommendedAgentModels(models);
	const item = (key: string, label: string, chosen: boolean, isDefault: boolean, pick: AgentPick, provider?: string) =>
		Button(h, { onPress: Message.PickedAgent({ pick }) })
			.key(key)
			.class("design-action")
			.attr("aria-pressed", chosen ? "true" : "false")
			.children(
				h.span.class("agent-check").children(chosen && Icon(h, "check")),
				h.span
					.class("tool-label")
					.children(label, (provider || isDefault) && h.span.class("meta").children([provider, isDefault && "Default"].filter(Boolean).join(" · "))),
			);
	const modelItem = (m: AgentModel) =>
		item(
			`model-${m.provider}-${m.id}`,
			m.name,
			m.provider === current.provider && m.id === current.id,
			m.provider === defaults.provider && m.id === defaults.model,
			{ provider: m.provider, model: m.id },
			multiProvider ? m.providerName : undefined,
		);
	return Popover(h, {
		// Its own ids, so that it isn't placed against the + menu's trigger.
		props: { open: model.agentMenu, id: "agent-menu", triggerId: "agent-choice", side: "top", align: "end", sideOffset: 6 },
		onEmit: {
			RequestedOpen: () => Message.ToggledAgentMenu({ open: true }),
			RequestedClose: () => Message.ToggledAgentMenu({ open: false }),
			Settled: () => undefined,
		},
		view: (popup) =>
			h.div.class("agent-choice").children(
				popup
					.trigger({
						element: h.button.class("text-button", "quiet").attrs({
							id: "agent-choice",
							"aria-label": `Model: ${triggerModel}${current.efforts.length > 1 ? `, effort ${effortName(effort)}` : ""}. Change it for this chat`,
							title: "Model and effort for this chat",
							disabled: disabled ? "" : undefined,
						}),
					})
					.children(h.span(current.efforts.length > 1 ? `${triggerModel} · ${effortName(effort)}` : triggerModel)),
				popup.portal(h.div)?.children(
					popup.positioner(h.div).children(
						popup.popup(h.div.class("design-actions agent-menu")).children(
							popup.title(h.h2.class("hidden")).children("Model and effort for this chat"),
							recommended.length > 0 &&
								h.div
									.class("agent-column", "agent-models")
									.attr("role", "group")
									.attr("aria-label", "Model")
									.children(h.p.class("agent-heading").children("Recommended"), ...recommended.map(modelItem)),
							current.efforts.length > 1 &&
								h.div
									.class("agent-column")
									.attr("role", "group")
									.attr("aria-label", "Effort")
									.children(
										h.p.class("agent-heading").children("Effort"),
										current.efforts.map((e) => item(`effort-${e}`, effortName(e), e === effort, e === defaultEffort, { effort: e })),
									),
							h.p
								.class("agent-note")
								.children(
									recommended.length
										? "For this chat, from the next message. New chats start with the defaults in Settings → Agents."
										: "No recommended models are available from your connected providers.",
								),
						),
					),
				),
			),
	});
};

/** Touch keyboards have no Shift+Enter, so there Enter stays a new line. */
const hasKeyboard = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

function matches(model: StudioModel, draft: Draft, designs: readonly Design[], projects: readonly Project[]) {
	const { picker } = model;
	if (!picker || draft.references.length >= 6) return [];
	const query = draft.text
		.slice(picker.start + 1, picker.end)
		.trim()
		.toLowerCase();
	const selected = new Set(draft.references.map(referenceKey));
	const items: (MessageReference & { detail: string })[] = [
		...(model.chats ?? [])
			.filter((c) => c.id !== model.chat)
			.map((c) => ({
				kind: "chat" as const,
				id: c.id,
				name: c.title,
				detail: `${c.archived ? "Archived chat" : "Chat"} · ${new Date(c.at).toLocaleDateString()} · #${c.id}`,
			})),
		...designs
			.filter((d) => picker.designs && !isLocalDesign(d.id))
			.map((d) => ({ kind: "design" as const, id: d.id, name: d.name, version: versionOf(d).number, detail: `Design · ${d.id}` })),
		...projects.map((p) => ({
			kind: "project" as const,
			id: p.id,
			name: p.name,
			detail: ["Project", p.designs[0]?.design ?? p.parts[0]?.name, `#${p.id.slice(0, 8)}`].filter(Boolean).join(" · "),
		})),
	];
	const found = items.filter((item) => !selected.has(referenceKey(item)) && `${labelOf(item)} ${item.detail}`.toLowerCase().includes(query));
	// Show a match of each kind before a long chat history pushes the other kinds off screen.
	const first = found.filter((item, i) => i === 0 || item.kind !== found[i - 1]!.kind);
	return [...first, ...found.filter((item) => !first.includes(item))];
}

const composer = (
	h: H,
	model: StudioModel,
	draft: Draft,
	designs: readonly Design[],
	agents: AgentChoices | null,
	projects: readonly Project[],
	status: string,
) => {
	const submit = () => Message.SubmittedMessage({ id: newId() });
	const isSignedOut = model.account?.signedIn === false;
	const { chat, voice } = model;
	const isEmpty = draft.text.trim() === "" && !draft.files.length && !draft.references.length;
	const options = matches(model, draft, designs, projects);
	const canOffer =
		isEmpty && !draft.error && !voice && !model.picker && !isSignedOut && !model.live.ask && !awaiting(model).some((waiting) => waiting.chat === chat);
	const active = Math.min(model.picker?.index ?? 0, options.length - 1);
	const close = Message.ClosedReferences({});
	const keys = ({ key, shift, composing }: Html.KeyPayload) => {
		if (composing || shift) return;
		if (model.picker) {
			if (key === "Escape") return Message.DismissedReferences();
			if (key === "Enter" && active >= 0) return Message.ClosedReferences({ choice: options[active]! });
			if (active >= 0 && (key === "ArrowUp" || key === "ArrowDown"))
				return Message.MovedReference({ index: (active + options.length + (key === "ArrowUp" ? -1 : 1)) % options.length });
		} else if (key === "Enter" && hasKeyboard()) return submit();
	};
	const attributes = {
		"aria-label": "Message",
		"aria-controls": model.picker ? "references" : undefined,
		"aria-activedescendant": active >= 0 ? `ref-${active}` : undefined,
	};
	return h.form
		.onMount(WarmSpeech({}))
		.class("composer")
		.on("submit", submit)
		.children(
			SpeechOffer(h, {
				key: "speech-offer",
				props: { offer: canOffer },
			}),
			draft.error && h.p.class("note-error").attr("role", "alert").children(draft.error),
			draft.files.length > 0 &&
				h.ul
					.class("attachments")
					.children(
						draft.files.map((file, index) =>
							h.li
								.key(`${file.name}-${file.lastModified}-${index}`)
								.children(
									file.type.startsWith("image/") ? h.img.attr("alt", "").onMount(ShowFile({ file })) : Icon(h, "file"),
									h.span(file.name),
									IconButton(h, { icon: "close", label: `Remove ${file.name}`, onPress: Message.RemovedFile({ index }), disabled: draft.sending }),
								),
						),
					),
			model.picker &&
				h.section.class("reference-picker").children(
					h.div
						.class("reference-heading")
						.children(
							h.span.class("meta").children(model.picker.designs ? "Search chats, designs and projects" : "Search chats and projects"),
							IconButton(h, { icon: "close", label: "Close references", onPress: close }),
						),
					h.div
						.class("reference-options")
						.attrs({ id: "references", role: "listbox", "aria-label": "References" })
						.children(
							options.map((choice, index) => {
								const button = h.button
									.key(referenceKey(choice))
									.class("design-action")
									.attrs({ type: "button", role: "option", id: `ref-${index}`, "aria-selected": active === index ? "true" : "false" })
									.on("click", () => Message.ClosedReferences({ choice }));
								return (active === index ? button.ref(ActiveReference) : button).children(
									Icon(h, referenceIcon[choice.kind]),
									h.span.class("tool-label").children(h.span(labelOf(choice)), h.span.class("meta").children(choice.detail)),
								);
							}),
						),
					(!options.length || status) &&
						h.p
							.class("meta")
							.attr("role", "status")
							.children(draft.references.length >= 6 ? "Remove a reference to add another." : status || "No matching references."),
				),
			voice
				? h.div
						.key("voice")
						.class("prompt voice-bar")
						.onMount(Dictate({}).pipe(Mount.map((update) => Message.Dictation({ chat, ...update }))))
						.children(
							IconButton(h, { icon: "close", label: "Cancel dictation", onPress: Message.Dictation({ chat, voice: null }) }),
							voice.phase === "transcribing" &&
								h.span
									.class("speech-pulse")
									.attr("aria-hidden", "true")
									.children(
										[8, 14, 22, 12, 24, 32, 18, 10, 23, 16, 8].map((height, i) =>
											h.span
												.key(String(i))
												.attr("style", `height:${height}px;animation-delay:${i * 65 - 1100}ms`)
												.children(),
										),
									),
							h.span
								.class(voice.phase === "recording" ? "hidden" : "")
								.attr("role", "status")
								.children(
									voice.phase === "requesting"
										? "Opening microphone…"
										: voice.phase === "recording"
											? "Recording"
											: voice.where === "studio"
												? "Typing it up in the studio…"
												: voice.where !== "device"
													? "Typing it up…"
													: voice.loading
														? "Loading speech model…"
														: "Typing it up on this device…",
								),
							voice.phase === "recording" && h.canvas.class("waveform").attr("aria-hidden", "true"),
							voice.phase === "recording" &&
								h.span.class("voice-time").children(`${Math.floor(voice.seconds / 60)}:${String(voice.seconds % 60).padStart(2, "0")}`),
							voice.phase === "recording" && h.button.class("button primary finish-dictation").attr("type", "button").children(Icon(h, "check"), "Done"),
						)
				: h.div
						.class("prompt")
						.onMount(FitPrompt({}))
						.children(
							chatTools(h, model.toolsMenu, designs.length > 0, draft.sending || !!model.picker),
							h.div
								.class("grow")
								.attr("data-text", draft.references.length ? undefined : draft.text)
								.on("paste", ({ files }) => (files.length > 0 && !draft.sending ? Message.AddedFiles({ files }) : undefined), { preventDefault: true })
								.children(
									draft.references.length > 0 && messageTemplate(h, draft),
									draft.references.length
										? h.div
												.ref(InlineBox)
												.class("inline-message")
												.attrs({ ...attributes, role: "textbox", "aria-multiline": "true", contenteditable: draft.sending ? "false" : "plaintext-only" })
												.on("keydown", keys, { preventDefault: true })
												.onMount(EditMessage({ draft }))
										: h.textarea
												.ref(MessageBox)
												.attrs({
													...attributes,
													placeholder: "What are we printing?",
													rows: "1",
													readonly: draft.sending ? "" : undefined,
													// The router focuses it in a new chat, and when a view hands over a text to finish.
													autofocus: draft.text !== "" || (model.chat === null && hasKeyboard()) ? "" : undefined,
												})
												.value(draft.text)
												.on("input", ({ value, selectionStart }) => Message.UpdatedText({ text: value, caret: selectionStart ?? value.length }))
												.on("keydown", keys, { preventDefault: true }),
								),
							agentControl(h, model, agents, draft.sending),
							Button(h, {
								onPress: Message.Dictation({ chat, voice: { phase: "requesting", seconds: 0 } }),
								props: { disabled: draft.sending || !!model.picker },
							})
								.class("icon-button dictate")
								.attrs({ "aria-label": "Dictate", title: "Dictate" })
								.children(SpeechFill(h, { key: "speech-fill", props: { offer: canOffer } }), Icon(h, "mic")),
							model.live.busy && isEmpty && !draft.sending
								? IconButton(h, { icon: "stop", label: "Stop the answer", onPress: Message.ClickedStop() }).key("stop").class("stop")
								: Button(h, { props: { type: "submit", disabled: draft.sending || isSignedOut || isEmpty || !!model.picker } })
										.key("send")
										.class("icon-button send")
										.attrs({ "aria-label": draft.sending ? "Sending" : "Send", title: "Send" })
										.children(draft.sending ? h.span.class("spinner") : Icon(h, "send")),
						),
		);
};

export const missingChat = (h: H, { missing }: StudioModel) =>
	missing &&
	h.main
		.class("page")
		.children(
			h.header.class("bar").children(h.h1.class("tag").children("Chat")),
			Blank(h, "chat", "Chat missing", "It was deleted, or the link is wrong.", [
				h.a.class("button").attr("href", AppRoute.NewChat.href()).children("New chat"),
			]),
		);

/** The chat and its open design share the same draft, files and references. */
export const withComposer = StudioDef.fragment((h, model: StudioModel, content: View.Children<typeof Message.Type, Scope.Scope>) => {
	const draft = draftOf(model, model.chat);
	const designs = AsyncResult.getOrElse(h.queries.designs, () => NO_DESIGNS);
	return FileDrop(h, {
		props: { accept: ATTACHABLE, multiple: true, disabled: draft.sending },
		onEmit: { Picked: ({ files }) => Message.AddedFiles({ files }), Rejected: () => Message.RejectedFiles() },
		view: (drop) =>
			drop.root(h.main.class("chat").onMount(VirtualKeyboard.TrackKeyboard({}).pipe(Mount.map(() => Component.noop)))).children(
				content,
				composer(
					h,
					model,
					draft,
					designs,
					AsyncResult.getOrElse(h.queries.agents, () => null),
					AsyncResult.getOrElse(h.queries.projects, () => []),
					AsyncResult.isFailure(h.queries.projects) || AsyncResult.isFailure(h.queries.designs)
						? "Some references couldn’t load."
						: AsyncResult.isInitial(h.queries.projects) || AsyncResult.isInitial(h.queries.designs) || !model.chats
							? "Loading…"
							: "",
				),
				model.choosingDesign &&
					DesignPicker(h, {
						props: { designs, own: designsOf(model, designs).map(({ id }) => id), references: draft.references },
						onEmit: {
							Closed: () => Message.ToggledDesigns({ open: false }),
							Drew: ({ design }) => Message.OpenedTool({ tool: { kind: "markup", design } }),
							Added: ({ design }) => Message.AddedDesign({ design }),
						},
					}),
				drop.dragOver && h.div.class("drop-here").attr("aria-hidden", "true").children(h.p.class("tag").children("Drop it")),
			),
	});
});

export const chatView = StudioDef.fragment((h, model: StudioModel) => {
	const isNew = model.chat === null;
	const chat = model.chats?.find(({ id }) => id === model.chat);
	const title = isNew ? "New chat" : (chat?.title ?? "");
	const { route } = model;
	// The project the chat belongs to, or the one a new chat starts in.
	const project = AsyncResult.getOrElse(h.queries.projects, () => []).find(({ id, chats }) =>
		isNew ? route._tag === "ProjectChat" && id === route.params.id : chats.includes(model.chat!),
	);
	const isAsking = awaiting(model).some(({ chat }) => chat === model.chat);
	return (
		missingChat(h, model) ||
		withComposer(h, model, [
			h.header
				.key("bar")
				.class("bar")
				.children(
					// A chat of a project says so above its title, as every page that belongs to another does.
					project
						? h.div.class("bar-title").children(Crumbs(h, crumbs.projects(project)), h.h1.class("chat-title").attr("title", title).children(title))
						: [
								h.h1
									.class("chat-title")
									.attr("title", title)
									.children(isNew ? [h.span.class("only-wide").children(title), Wordmark(h, AppRoute.NewChat.href())] : title),
								h.span.class("gap"),
							],
					!isNew &&
						Popover(h, {
							key: "chat-actions",
							props: { open: model.chatMenu, id: "chat-actions", triggerId: "chat-actions-trigger", align: "end", sideOffset: 4 },
							onEmit: {
								RequestedOpen: () => Message.ToggledChatMenu({ open: true }),
								RequestedClose: () => Message.ToggledChatMenu({ open: false }),
								Settled: () => undefined,
							},
							view: (popup) =>
								h.div.children(
									popup
										.trigger({ element: h.button.class("icon-button").attrs({ id: "chat-actions-trigger", "aria-label": "Chat actions" }) })
										.children(Icon(h, "more")),
									popup.portal(h.div)?.children(
										popup.positioner(h.div).children(
											popup.popup(h.div.class("design-actions")).children(
												popup.title(h.h2.class("hidden")).children(title),
												h.a.class("design-action").attr("href", AppRoute.NewChat.href()).children(Icon(h, "compose"), "New chat"),
												chat &&
													Button(h, { onPress: Message.ClickedArchive({ chat: chat.id, archived: !chat.archived }) })
														.class("design-action")
														.children(Icon(h, chat.archived ? "unarchive" : "archive"), chat.archived ? "Unarchive" : "Archive"),
											),
										),
									),
								),
						}),
				),
			h.div
				.key("log")
				.class("log-frame")
				.onMount(SwipeToMenu({}).pipe(Mount.map(() => Message.ToggledMenu({ open: true }))))
				.children(
					log(h, model),
					model.entries !== null && model.lost && h.span.class("sticker warn reconnecting").attr("role", "status").children("Reconnecting"),
					!model.atBottom &&
						model.unread &&
						Button(h, { onPress: Message.ClickedLatest() })
							.class("latest", isAsking && "primary")
							.children(Icon(h, "down"), isAsking ? "A print needs your OK" : "Latest"),
				),
		])
	);
});
