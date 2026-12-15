import { Effect } from "effect";
import { Mount } from "effect/ui";
import { StudioDef } from "./studio.ts";
import { Icon, Wordmark } from "./ui.ts";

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

export const accountLink = StudioDef.fragment((h, library: string | undefined) =>
	library && h.a.class("cloud-account").attrs({ href: library === "guest" ? "/#login" : "/", rel: "external" }).children(Icon(h, "back"), library === "guest" ? "Log in" : "Account"),
);

export const chatEntry = StudioDef.fragment((h, library: string | undefined, download: string | undefined, start: string) =>
	h.main.class("onboarding").children(
		h.div.class("studio-choice").children(
			h.header.children(Wordmark(h), accountLink(h, library)),
			h.section.children(
				h.h1("Get started"),
				h.p("Edit and slice models in your browser. Connect a studio for AI design and direct printing."),
				h.a.class("button primary").attr("href", start).children(Icon(h, "designs"), "Continue in browser", Icon(h, "next")),
				h.details.children(
					h.summary.children(Icon(h, "plug"), "Connect to an existing studio", Icon(h, "next")),
					h.p("Enter the address of your Brozzle server to open your chats, designs and print history."),
					h.form.class("fields").attrs({ novalidate: "" }).onMount(OpenStudio({})).children(
						h.label.children(
							"Studio URL",
							h.input.attrs({ type: "url", required: "", inputmode: "url", autocapitalize: "none", spellcheck: "false", placeholder: "https://studio.example.com", "aria-describedby": "studio-url-error" }),
						),
						h.p.class("note-error").attrs({ role: "alert", id: "studio-url-error", hidden: "" }).children("Enter a studio URL starting with https:// or http://."),
						h.button.class("button primary").attr("type", "submit").children("Open studio"),
					),
				),
			),
			h.footer.children(
				h.a.attr("href", "https://github.com/peelar/brozzle#run-it-from-source").children("Set up a studio"),
				download && h.a.class("only-wide mac-download").attrs({ href: download, target: "_blank", rel: "noopener noreferrer" }).children(Icon(h, "download"), "Download for Mac"),
			),
		),
	),
);
