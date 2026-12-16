import { Effect, Stream } from "effect";
import { Mount } from "effect/ui";
import type { Chat, Design, FitTest, Project, PurchasedPart } from "../../src/api.ts";
import { copy, newId } from "./insecure.ts";
import { AppRoute, post, wire } from "./studio.ts";

type Context = { projects: readonly Project[]; project: Project; designs: readonly Design[]; chats: readonly Chat[] };
export const projectLink = (id: string, view?: string, pin?: string) =>
	AppRoute.Project.href({ params: { id }, search: { ...(view && { view }), ...(pin !== undefined && { pin }) } });

export function fitLabel(test: FitTest) {
	const choice = test.result?.choice;
	const index = choice ? ["A", "B", "C"].indexOf(choice) : -1;
	const result = index >= 0 ? choice + " fit · " + test.widths[index] + " mm" : choice ? "None fit" : "Untested";
	return test.parameter + " · " + result + " · v" + test.version;
}

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
	const node = document.createElement(tag);
	node.textContent = text;
	node.className = className;
	return node;
};

async function edit(root: HTMLElement, context: Context, action: string, index: number, template?: PurchasedPart) {
	const { project, projects, designs, chats } = context;
	let draft = structuredClone(project);
	const dialog = element("dialog", "", "project-editor");
	const form = element("form");
	const title = element("h2", "", "tag");
	const fields = element("div", "", "project-fields");
	const error = element("p", "", "note-error");
	error.setAttribute("role", "alert");
	const cancel = element("button", "Cancel", "button");
	cancel.type = "button";
	cancel.onclick = () => dialog.close();
	const submit = element("button", "Save", "button primary");
	submit.type = "submit";
	const footer = element("footer");
	footer.append(cancel, submit);
	form.append(title, fields, error, footer);
	dialog.append(form);
	dialog.onclose = () => dialog.remove();
	const field = <T extends HTMLElement>(name: string, input: T) => {
		const label = element("label", name);
		label.append(input);
		fields.append(label);
		return input;
	};
	const input = (label: string, value: string, maxLength = 120, required = false) =>
		field(label, Object.assign(element("input"), { value, maxLength, required }));
	const select = (label: string, options: [string, string][], value?: string) => {
		const list = field(label, element("select"));
		for (const [id, text] of options) list.add(new Option(text, id));
		if (value !== undefined) list.value = value;
		return list;
	};
	let apply = () => {};
	let remove: (() => void) | undefined;
	if (action === "name") {
		title.textContent = draft.id ? "Edit project" : "New project";
		const name = input("Project name", draft.name, 120, true);
		apply = () => { draft.name = name.value.trim(); };
		if (!draft.id) submit.textContent = "Create project";
	} else if (action === "delete") {
		title.textContent = "Delete project?";
		fields.append(element("p", draft.name + " will be removed. Its designs and chats will stay in the studio."));
		submit.textContent = "Delete project";
	} else if (action === "part") {
		fields.classList.add("part-fields");
		const editing = draft.parts[index];
		const part = editing ?? template;
		title.textContent = editing ? "Edit part" : "Add part";
		if (!editing) {
			const library = projects.flatMap(p => p.parts.map(item => ({ item, project: p.name })));
			if (library.length) {
				const picker = select("Start from", [["", "New part"], ...library.map(({ item, project }, i): [string, string] =>
					[String(i), [item.name, item.variant, project].filter(Boolean).join(" · ")])]);
				if (template) picker.value = String(library.findIndex(entry => entry.item === template));
				picker.onchange = () => {
					dialog.close();
					void edit(root, context, action, index, library[picker.selectedIndex - 1]?.item);
				};
			}
		}
		const name = input("Part name", part?.name ?? "", 120, true);
		const variant = input("Exact variant", part?.variant ?? "");
		const quantity = input("Quantity", String(editing?.quantity ?? 1), 4, true);
		Object.assign(quantity, { type: "number", min: "1", max: "9999" });
		const owned = select("Status", [["needed", "Needed"], ["owned", "Owned"]], editing?.owned ? "owned" : "needed");
		const cost = input("Estimated unit cost", part?.cost ?? "", 60);
		cost.placeholder = "e.g. 2.50 EUR";
		const source = input("Dimension source", part?.source ?? "", 500);
		source.placeholder = "Datasheet, calipers…";
		for (const compact of [quantity, owned, cost, source]) compact.parentElement!.classList.add("short-field");
		const url = input("Supplier link", part?.url ?? "", 2048);
		url.type = "url";
		url.placeholder = "https://…";
		const more = element("button", "Add supplier link", "pin-toggle");
		more.type = "button";
		const extra: HTMLInputElement[] = [];
		const addLink = (value: string) => {
			const link = input("Supplier link " + (extra.length + 2), value, 2048);
			link.type = "url";
			link.placeholder = url.placeholder;
			extra.push(link);
			more.before(link.parentElement!);
			more.hidden = extra.length >= 5;
			return link;
		};
		fields.append(more);
		part?.links?.forEach(addLink);
		more.onclick = () => addLink("").focus();
		const { referenceEditor } = await import("./reference.ts");
		const reference = referenceEditor(fields, part?.reference);
		apply = () => {
			const geometry = reference();
			const [primary = "", ...links] = [url, ...extra].map(field => field.value.trim()).filter(Boolean);
			draft.parts[editing ? index : draft.parts.length] = {
				id: editing?.id ?? newId(), name: name.value.trim(), variant: variant.value.trim(), source: source.value.trim(),
				url: primary, ...(links.length && { links }), ...(cost.value.trim() && { cost: cost.value.trim() }), quantity: quantity.valueAsNumber, owned: owned.value === "owned", ...(geometry && { reference: geometry }),
			};
		};
		if (editing) remove = () => draft.parts.splice(index, 1);
	} else if (action === "design") {
		const pin = draft.designs[index];
		title.textContent = pin ? "Edit design link" : "Add design";
		const choices = designs.flatMap(d => d.versions.map(v => ({ d, v }))).filter(({ d, v }) =>
			!draft.designs.some((other, i) => i !== index && other.design === d.id && other.version === v.number));
		const selected = choices.findIndex(({ d, v }) => d.id === pin?.design && v.number === pin.version);
		const version = select("Saved version", choices.map(({ d, v }, i) => [String(i), d.name + " · v" + v.number]), String(Math.max(0, selected)));
		const requirement = input("Requirement", pin?.requirement ?? "", 500);
		requirement.placeholder = "What needs to fit?";
		const fit = select("Fit test", []);
		const update = () => {
			const option = choices[version.selectedIndex];
			fit.replaceChildren(new Option("No test linked", ""));
			for (const test of option?.d.fits ?? []) {
				if (test.version === option?.v.number || test.result?.version === option?.v.number)
					fit.add(new Option(fitLabel(test), test.id, false, test.id === pin?.fit));
			}
			fit.disabled = fit.length === 1;
		};
		version.onchange = update;
		update();
		if (!choices.length) {
			fields.replaceChildren(element("p", "Save a new version in the studio to add it here."));
			submit.hidden = true;
		}
		apply = () => {
			const { d, v } = choices[version.selectedIndex]!;
			draft.designs[pin ? index : draft.designs.length] = { design: d.id, version: v.number, requirement: requirement.value.trim(), ...(fit.value && { fit: fit.value }) };
		};
		if (pin) remove = () => draft.designs.splice(index, 1);
	} else if (action === "chat") {
		const linked = draft.chats[index];
		title.textContent = linked ? "Unlink chat?" : "Link chat";
		if (linked) {
			fields.append(element("p", "The conversation will stay in Chats."));
			submit.textContent = "Unlink";
			apply = () => draft.chats.splice(index, 1);
		} else {
			const chat = select("Chat", chats.filter(c => !draft.chats.includes(c.id)).map(c => [c.id, c.title]));
			if (!chat.length) {
				fields.replaceChildren(element("p", "There are no other chats to link."));
				submit.hidden = true;
			}
			apply = () => draft.chats.push(chat.value);
		}
	} else return;
	if (remove) {
		const button = element("button", "Remove", "project-remove");
		button.type = "button";
		button.onclick = () => {
			fields.replaceChildren(element("p", "Remove this item from the project?"));
			apply = remove!;
			submit.textContent = "Remove";
			submit.hidden = false;
			button.remove();
		};
		footer.prepend(button);
	}
	form.onsubmit = async event => {
		event.preventDefault();
		if (submit.disabled || submit.hidden) return;
		submit.disabled = cancel.disabled = true;
		dialog.oncancel = e => e.preventDefault();
		try {
			draft = structuredClone(project);
			apply();
			const saved = action === "delete" ? null : await post<Project>("projects", draft);
			if (!saved) await post("projects/delete", { id: draft.id, revision: draft.revision });
			if (!dialog.isConnected) return;
			dialog.close();
			if (!saved) location.assign(AppRoute.Projects.href());
			else if (!draft.id) location.assign(projectLink(saved.id));
		} catch (reason) {
			error.textContent = (reason as Error).message;
			error.scrollIntoView({ block: "nearest" });
			submit.disabled = cancel.disabled = false;
			dialog.oncancel = null;
		}
	};
	if (!root.isConnected) return;
	dialog.setAttribute("aria-label", title.textContent);
	root.append(dialog);
	dialog.showModal();
}

// A dialog edits the revision it opened with, even when a newer one arrives over SSE.
export const ProjectEditor = Mount.make("ProjectEditor", { args: { context: wire<Context>() } },
	(root: HTMLElement, initial, changes) => Effect.gen(function* () {
		let context = initial.context;
		const click = async (e: MouseEvent) => {
			const button = e.target instanceof Element && e.target.closest<HTMLButtonElement>("button[data-project]");
			if (!button || root.querySelector("dialog[open]")) return;
			const { project } = context;
			const action = button.dataset.project!;
			const index = Number(button.dataset.index ?? -1);
			const message = root.querySelector<HTMLElement>(".project-status")!;
			message.textContent = "";
			try {
				if (action === "copy") {
					const list = project.parts.filter(p => !p.owned).map(p => [p.quantity + " × " + p.name, p.variant, p.cost && p.cost + " each", p.url, ...p.links ?? []].filter(Boolean).join(" · ")).join("\n");
					message.textContent = await copy(list) ? "Shopping list copied." : "Couldn't copy the list.";
				} else if (action === "toggle") {
					button.disabled = true;
					const draft = structuredClone(project);
					const part = draft.parts[index]!;
					part.owned = !part.owned;
					await post("projects", draft);
				} else await edit(root, context, action, index);
			} catch (reason) {
				message.textContent = (reason as Error).message;
			} finally { button.disabled = false; }
		};
		root.addEventListener("click", click);
		yield* Effect.addFinalizer(() => Effect.sync(() => root.removeEventListener("click", click)));
		return yield* Stream.runForEach(changes, next => Effect.sync(() => { context = next.context; })).pipe(Effect.andThen(Effect.never));
	}),
);
