import { Effect } from "effect";
import { Mount } from "effect/ui";

// The token lives only in the password field and the request, never in the app model.
export const ApiToken = Mount.make("ApiToken", {}, (form: HTMLFormElement) =>
	Effect.gen(function* () {
		const input = form.querySelector("input")!;
		const button = form.querySelector("button")!;
		const error = form.querySelector("p")!;
		const submit = async (event: Event) => {
			event.preventDefault();
			if (button.disabled) return;
			error.textContent = "";
			if (!window.isSecureContext) {
				error.textContent = "Open the studio over HTTPS or on localhost to use an API token.";
				return;
			}
			const body = JSON.stringify({ key: input.value.trim() });
			input.value = "";
			button.disabled = true;
			button.textContent = "Checking…";
			try {
				const response = await fetch("/api/token", { method: "POST", headers: { "Content-Type": "application/json" }, body, redirect: "error" });
				const result = await response.json();
				if (!response.ok) error.textContent = result.error || "Couldn’t save the token.";
				else form.closest("details")!.open = false;
			} catch {
				error.textContent = "Couldn’t reach the studio. Try again.";
			} finally {
				button.disabled = false;
				button.textContent = "Check and save";
			}
		};
		form.addEventListener("submit", submit);
		yield* Effect.addFinalizer(() => Effect.sync(() => form.removeEventListener("submit", submit)));
		return yield* Effect.never;
	}),
);
