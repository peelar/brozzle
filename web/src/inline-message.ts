import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import type { MessageReference } from "../../src/api.ts";
import { CHIP, type Draft, Message, referenceKey, wire } from "./studio.ts";

export const InlineBox = Html.ref("InlineBox", "div");
export const labelOf = ({ name, version }: MessageReference) => (version ? `${name} v${version}` : name);

// The browser owns the selection and text nodes. Each non-editable button counts as one
// character, even when its label is long. Plain pasted text can never supply a reference.
function read(fragment: DocumentFragment, known: Map<string, MessageReference>) {
	const references: MessageReference[] = [];
	const value = (node: Node): string => {
		if (node instanceof Text) return node.data.replaceAll(CHIP, "");
		if (node instanceof HTMLButtonElement) {
			const item = known.get(node.value);
			if (!item) return "";
			references.push(item);
			return CHIP;
		}
		return Array.from(node.childNodes, value).join("");
	};
	return { text: value(fragment), references };
}

// Keep Effect's render tree separate from the browser's editable copy. Sync only for
// programmatic edits so native typing, selection and composition stay undisturbed.
export const messageTemplate = (h: Html.H<typeof Message.Type>, draft: Draft) =>
	h.div.attr("hidden", "").children(
		draft.text.split(CHIP).flatMap((part, i) => {
			const item = draft.references[i];
			if (!item) return [part];
			const label = labelOf(item);
			return [
				part,
				h.button
					.attrs({ type: "button", contenteditable: "false", value: referenceKey(item), title: `Remove ${label}`, "aria-label": `Remove ${label}` })
					.children(`@${label}`),
			];
		}),
	);

export const EditMessage = Mount.makeStream("EditMessage", { args: { draft: wire<Draft>() } }, (box: HTMLDivElement, initial, changes) =>
	Stream.callback<typeof Message.Type>((queue) =>
		Effect.gen(function* () {
			const known = new Map<string, MessageReference>();
			// The draft that came last, then what was typed since. Each comes back as the draft, perhaps after more letters.
			// Its list of references tells it from another with the same text, as after deleting a letter.
			let drafts: Pick<Draft, "text" | "references">[] = [];
			const controller = new AbortController();
			const { signal } = controller;
			const input = () => {
				const range = document.createRange();
				range.selectNodeContents(box);
				const draft = read(range.cloneContents(), known);
				drafts.push(draft);
				const selection = window.getSelection();
				if (selection?.focusNode && box.contains(selection.focusNode)) range.setEnd(selection.focusNode, selection.focusOffset);
				Queue.offerUnsafe(queue, Message.UpdatedText({ ...draft, caret: read(range.cloneContents(), known).text.length }));
			};
			box.addEventListener("input", input, { signal });
			box.addEventListener(
				"click",
				(event) => {
					const chip = (event.target as Element).closest("button");
					if (!chip || !box.isContentEditable) return;
					box.focus();
					window.getSelection()?.collapse(box, Array.from(box.childNodes).indexOf(chip));
					chip.remove();
					input();
				},
				{ signal },
			);
			yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
			const render = ({ draft }: { draft: Draft }) => {
				const typed = drafts.findIndex(({ text, references }) => text === draft.text && references === draft.references);
				if (typed >= 0) return void drafts.splice(0, typed);
				drafts = [draft];
				const range = document.createRange();
				range.selectNodeContents(box);
				known.clear();
				for (const item of draft.references) known.set(referenceKey(item), item);
				const source = document.createRange();
				source.selectNodeContents(box.previousElementSibling!);
				range.deleteContents();
				range.insertNode(source.cloneContents());
				if (document.activeElement !== box) return;
				let offset = draft.caret ?? draft.text.length;
				for (const [i, node] of box.childNodes.entries()) {
					if (node instanceof Text && offset <= node.length) return window.getSelection()?.collapse(node, offset);
					offset -= node instanceof Text ? node.length : Number(node instanceof HTMLButtonElement);
					if (offset === 0) return window.getSelection()?.collapse(box, i + 1);
				}
			};
			render(initial);
			yield* Stream.runForEach(changes, (args) => Effect.sync(() => render(args)));
		}),
	),
);
