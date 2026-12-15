import { Effect } from "effect";
import { Mount } from "effect/ui";
import { AppRoute, StudioDef } from "./studio.ts";

const addressKey = "brozzle.chat-studio";

/** Open the user's own studio in the browser so its sign-in stays on its origin. */
const OpenStudio = Mount.make("OpenChatStudio", {}, (form: HTMLFormElement) =>
	Effect.gen(function* () {
		const input = form.querySelector("input")!;
		const error = form.querySelector("p")!;
		try {
			input.value = localStorage.getItem(addressKey) ?? "";
		} catch {
			// Opening a studio also works with storage disabled.
		}

		const submit = (event: Event) => {
			event.preventDefault();
			const url = URL.parse(input.value.trim());
			if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
				error.hidden = false;
				input.setAttribute("aria-invalid", "true");
				input.focus();
				return;
			}
			try {
				localStorage.setItem(addressKey, url.origin);
			} catch {
				// Remembering the address is optional.
			}
			location.assign(url.origin);
		};
		const clear = () => {
			error.hidden = true;
			input.removeAttribute("aria-invalid");
		};
		form.addEventListener("submit", submit);
		input.addEventListener("input", clear);
		yield* Effect.addFinalizer(() => Effect.sync(() => {
			form.removeEventListener("submit", submit);
			input.removeEventListener("input", clear);
		}));
		return yield* Effect.never;
	}),
);

export const chatEntry = StudioDef.fragment((h) =>
	h.main.class("page").children(
		h.header.class("bar").children(h.h1.class("tag").children("New chat")),
		h.div.class("blank").children(
			h.h2("Open your Brozzle studio"),
			h.p("Chat runs on your self-hosted studio."),
			h.form.class("step fields studio-address").attrs({ novalidate: "" }).onMount(OpenStudio({})).children(
				h.label.children(
					"Studio URL",
					h.input.attrs({ type: "url", required: "", inputmode: "url", autocapitalize: "none", spellcheck: "false", placeholder: "https://studio.example.com", "aria-describedby": "studio-url-error" }),
				),
				h.p.class("note-error").attrs({ role: "alert", id: "studio-url-error", hidden: "" }).children("Enter a studio URL starting with https:// or http://."),
				h.div.class("actions").children(h.button.class("button primary").attr("type", "submit").children("Open chat")),
			),
			h.div.class("step").children(
				h.div.class("actions").children(
					h.a.class("button").attr("href", AppRoute.Designs.href()).children("Browse designs"),
					h.a.attr("href", "https://github.com/peelar/brozzle#run-it-from-source").children("Set up a studio"),
				),
			),
		),
	),
);
