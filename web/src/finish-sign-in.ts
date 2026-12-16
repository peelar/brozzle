import { Effect } from "effect";
import { Mount } from "effect/ui";

/** ChatGPT's last page can only load on the computer that runs the studio. From another one, its address goes through here. */
export const FinishSignIn = Mount.make("FinishSignIn", {}, (form: HTMLFormElement) =>
	Effect.gen(function* () {
		const input = form.querySelector("input")!;
		const button = form.querySelector("button")!;
		const error = form.querySelector("p")!;
		const submit = async (event: Event) => {
			event.preventDefault();
			if (button.disabled) return;
			error.textContent = "";
			button.disabled = true;
			try {
				const response = await fetch("/api/sign-in/finish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: input.value }), redirect: "error" });
				// The address holds a code, so it doesn't stay on the page.
				input.value = "";
				if (!response.ok) error.textContent = (await response.json()).error || "Couldn’t finish the sign-in.";
			} catch {
				error.textContent = "Couldn’t reach the studio. Try again.";
			} finally {
				button.disabled = false;
			}
		};
		form.addEventListener("submit", submit);
		yield* Effect.addFinalizer(() => Effect.sync(() => form.removeEventListener("submit", submit)));
		return yield* Effect.never;
	}),
);
