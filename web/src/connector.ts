import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import { copy, newId } from "./insecure.ts";
import { AppRoute, post } from "./studio.ts";

const states = {
	pending: "Waiting for pickup", collecting: "Processing locally…", saved: "STL saved locally", sliced: "Sliced locally",
	uploaded: "Uploaded for review", failed: "Transfer failed", cancelled: "Pickup cancelled",
};
type Job = { id: string; design: string; version: number; name: string; status: keyof typeof states };
type Device = { id: string; name: string; online: boolean; seen: number | null };
type Inbox = { device: Device | null; jobs: Job[] };

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", style = "") => {
	const el = document.createElement(tag);
	el.textContent = text;
	el.className = style;
	return el;
};

function install(root: HTMLElement, design?: string, version?: number) {
	const controller = new AbortController();
	const { signal } = controller;
	const content = node("div", "", "step");
	const error = node("p", "", "note-error");
	error.setAttribute("role", "alert");
	root.append(content, error);
	let timer: ReturnType<typeof setTimeout>;
	let request = newId();
	let generation = 0;
	let last = "";
	const button = (text: string, run: () => void, style = "button") => {
		const el = node("button", text, style);
		el.type = "button";
		el.onclick = run;
		return el;
	};
	const pause = () => {
		clearTimeout(timer);
		last = "";
		generation++;
		error.textContent = "";
	};
	async function change(body: object) {
		pause();
		const buttons = content.querySelectorAll("button");
		buttons.forEach(b => b.disabled = true);
		try {
			const result = await post<{ token?: string }>("connector", body, signal);
			if (signal.aborted) return;
			if (result.token) {
				const field = node("input");
				field.type = "password";
				field.readOnly = true;
				field.autocomplete = "off";
				field.value = result.token;
				field.setAttribute("aria-label", "Connector token");
				const clipboard = button("Copy token", async () => {
					if (await copy(field.value)) clipboard.textContent = "Copied";
					else { field.type = "text"; field.select(); }
				});
				const actions = node("div", "", "actions");
				actions.append(clipboard, button("Done", () => void refresh(), "button primary"));
				content.replaceChildren(node("p", "Save this token now. It’s shown once. Keep it on your local computer."),
					field, actions, instructions());
			} else {
				request = newId();
				await refresh();
			}
		} catch (reason) {
			error.textContent = (reason as Error).message;
			buttons.forEach(b => b.disabled = false);
		}
	}
	function instructions() {
		const details = node("details");
		const link = node("a", "Setup guide ↗");
		link.href = "https://github.com/peelar/brozzle#local-connector";
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		details.append(node("summary", "Run on your computer"), node("p", "Save these settings in a private connector.env file. From a Brozzle checkout with Node 24, run the command below."),
			node("pre", "BROZZLE_STUDIO=" + location.origin + "\nBROZZLE_CONNECTOR_TOKEN=<token>\nBROZZLE_INBOX=<local folder>\n\nnode --env-file=/path/to/connector.env scripts/connector.ts"), link);
		return details;
	}
	function setup() {
		pause();
		const form = node("form", "", "fields");
		const label = node("label", "Computer name");
		const name = node("input");
		name.required = true;
		name.maxLength = 60;
		name.placeholder = "Workshop";
		label.append(name);
		const submit = node("button", "Create token", "button primary");
		const actions = node("div", "", "actions");
		actions.append(button("Cancel", () => void refresh()), submit);
		form.append(label, actions);
		form.onsubmit = e => {
			e.preventDefault();
			if (!window.isSecureContext) { error.textContent = "Use HTTPS or localhost to pair."; return; }
			if (name.value.trim()) void change({ action: "pair", name: name.value });
		};
		content.replaceChildren(form);
		name.focus();
	}
	function render({ device, jobs }: Inbox) {
		content.replaceChildren();
		if (!device) {
			if (design) {
				const link = node("a", "Set up local connector", "button");
				link.href = AppRoute.Connections.href() + "#connector";
				content.append(node("p", "Send the saved STL to your own computer for PrusaSlicer."), link);
			} else content.append(button("Pair computer", setup), instructions());
			return;
		}
		const target = device.id;
		const title = node("strong", device.name + " · " + (device.online ? "Online" : device.seen ? "Offline" : "Waiting for connection"));
		content.append(title);
		if (design) {
			const job = jobs.find(j => j.design === design && j.version === version);
			content.append(node("p", "Only the STL goes to this computer. Review the slice there before printing.", "meta"));
			if (job) {
				const status = node("p", states[job.status]);
				status.setAttribute("role", "status");
				content.append(status);
			}
			if (job?.status === "pending") content.append(button("Cancel pickup", () => void change({ action: "cancel", target, id: job.id })));
			else if (job?.status !== "collecting") content.append(button(job ? "Send again" : "Send STL", () => void change({ action: "send", target, design, version, request }), "button primary"));
			return;
		}
		if (jobs.length) {
			const list = node("ul", "", "connector-jobs");
			for (const job of jobs.slice(0, 5)) {
				const link = node("a", job.name + " · v" + job.version);
				link.href = AppRoute.Design.href({ params: { id: job.design }, search: { v: job.version } });
				const item = node("li");
				item.append(link, node("span", states[job.status], "meta"));
				list.append(item);
			}
			content.append(list);
		}
		content.append(instructions(), button("Disconnect computer", () => {
			pause();
			const actions = node("div", "", "actions");
			actions.append(button("Keep connected", () => void refresh()), button("Revoke token", () => void change({ action: "revoke", target })));
			content.replaceChildren(node("p", "Clear transfer history and stop new pickups? Files already downloaded stay on the computer."), actions);
		}));
	}
	async function refresh() {
		const current = ++generation;
		clearTimeout(timer);
		try {
			const response = await fetch("/api/connector" + (design ? "?design=" + encodeURIComponent(design) + "&version=" + version : ""), { signal });
			if (!response.ok) throw new Error();
			const info: Inbox = await response.json();
			if (current !== generation || signal.aborted) return;
			error.textContent = "";
			const key = JSON.stringify([info.device?.id, info.device?.online, info.jobs]);
			if (last !== key) render(info);
			last = key;
		} catch {
			if (current === generation) error.textContent = "Couldn't reach the connector settings.";
		}
		if (current === generation && !signal.aborted) timer = setTimeout(refresh, 5000);
	}
	const toggle = () => root.closest("details")?.open ? void refresh() : pause();
	if (design) {
		root.closest("details")?.addEventListener("toggle", toggle, { signal });
		toggle();
	}
	else void refresh();
	return () => { pause(); controller.abort(); root.replaceChildren(); };
}

export const Connector = Mount.make("Connector", { args: { design: Schema.optional(Schema.String), version: Schema.optional(Schema.Number) } },
	(root: HTMLElement, args) => Effect.gen(function* () {
		const stop = install(root, args.design, args.version);
		yield* Effect.addFinalizer(() => Effect.sync(stop));
		return yield* Effect.never;
	}));
