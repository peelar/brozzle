import { Effect } from "effect";
import { Mount } from "effect/ui";

// Keep the printer password out of the studio model, history, clipboard and browser storage.
function install(root: HTMLDivElement) {
	let controller = new AbortController();
	const button = (text: string, click: () => void, primary = false) => {
		const el = document.createElement("button");
		el.type = "button";
		el.className = primary ? "button primary" : "button";
		el.textContent = text;
		el.onclick = click;
		return el;
	};
	const note = (text: string, problem = false) => {
		const el = document.createElement("p");
		el.textContent = text;
		el.setAttribute("role", problem ? "alert" : "status");
		if (problem) el.className = "note-error";
		return el;
	};
	const stop = () => {
		controller.abort();
		root.replaceChildren();
	};
	const reset = (error?: string) => {
		stop();
		controller = new AbortController();
		if (error) root.append(note(error, true));
		root.append(button("Connect printer", begin, true));
	};
	const cancel = () => button("Cancel", () => reset());
	async function request(body: string) {
		const { signal } = controller;
		try {
			const headers = new Headers({ "Content-Type": "application/json" });
			const response = await fetch("/api/printer-setup/connect", { method: "POST", headers, body, signal, redirect: "error" });
			const data = await response.json();
			if (signal.aborted) return;
			if (response.ok && !data.error) return data;
			reset(data.error || "Couldn’t save the printer. Try again.");
		} catch {
			if (!signal.aborted) reset("Couldn’t reach the studio. Check your connection and try again.");
		}
	}
	function begin() {
		if (!window.isSecureContext) return reset("Open the studio over HTTPS or on localhost to connect a printer.");
		form();
	}
	function form() {
		const el = document.createElement("form");
		el.className = "step fields";
		el.autocomplete = "off";
		el.innerHTML = `
			<p>Only your studio server saves the access code.</p>
			<label>Printer IP address<input required inputmode="url" autocapitalize="off" spellcheck="false" maxlength="15" placeholder="192.168.1.25"></label>
			<label>Access code<input type="password" required autocomplete="off" minlength="8" maxlength="8" pattern="[a-zA-Z0-9]{8}" placeholder="8 letters or digits"></label>
			<label>Printer name (optional)<input maxlength="48" placeholder="Workshop"></label>
			<div class="actions"><button type="submit" class="button primary">Check and save</button></div>`;
		const [host, code, name] = el.querySelectorAll("input");
		const save = el.querySelector("button")!;
		const back = cancel();
		save.after(back);
		el.onsubmit = async (event) => {
			event.preventDefault();
			if (save.disabled) return;
			const body = JSON.stringify({ host: host.value.trim(), code: code.value, name: name.value.trim() });
			code.value = "";
			save.disabled = back.disabled = true;
			save.textContent = "Checking printer…";
			el.querySelector('[role="alert"]')?.remove();
			const result = await request(body);
			if (!result) return;
			if (result.problem) {
				save.disabled = back.disabled = false;
				save.textContent = "Check and save";
				save.parentElement!.before(note(result.problem, true));
				return;
			}
			root.replaceChildren(note(result.name + " connected."), button("Connect another printer", begin));
		};
		root.replaceChildren(el);
	}
	reset();
	return stop;
}

export const PrinterSetup = Mount.make("PrinterSetup", {}, (root: HTMLDivElement) =>
	Effect.gen(function* () {
		const stop = install(root);
		yield* Effect.addFinalizer(() => Effect.sync(stop));
		return yield* Effect.never;
	}),
);
