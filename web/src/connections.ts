import { BrowserPrinter } from "./browser-printer.ts";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { Account, Connection, ProviderStatus } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { AccountPanel, workspace } from "./account-panel.ts";
import { ConnectionForm } from "./connection-forms.ts";
import { MakerWorldPanel } from "./makerworld.ts";
import { Blank, Icon, IconButton } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const outside = (h: H, href: string, text: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(text);

/** Where ChatGPT shows how much of the plan Brozzle used, and where Brozzle can be disconnected. */
const USAGE = "https://chatgpt.com/settings/usage";

const PROBLEM = {
	expired: "The sign-in ran out before ChatGPT answered.",
	failed: "The sign-in failed. In a ChatGPT workspace, an admin may have to allow it.",
	free: "This account is on the free plan, which doesn't include the agent's models. Sign in with one on a paid plan.",
	declined: "ChatGPT didn't allow Brozzle to use your plan. Sign in again and allow it.",
	"other-account": "That is another ChatGPT account than the one Brozzle is set up with. To switch, choose Use another account.",
	unrevoked: "Signed out here, but ChatGPT didn't confirm it. To be sure, disconnect Brozzle in ChatGPT’s settings.",
} as const;

/** The studio may run on this computer. ChatGPT's last page reaches it then. */
const isHere = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

const oauthControls = (h: H, provider: ProviderStatus, settings: boolean, primary: boolean) => {
	const { id, name, link, error, connected, email, legacy } = provider;
	const finish = () => ConnectionForm(h, { props: { path: "sign-in/finish", provider: id } });
	return link
		? h.div
				.key(`${id}-link`)
				.class("step")
				.children(
					h.p(`Allow Brozzle in ${name}. Use an account on a paid plan.`),
					h.div
						.class("actions")
						.children(
							h.a.class("button primary").attrs({ href: link, target: "_blank", rel: "noopener noreferrer" }).children(`Open ${name}`),
							isHere() && h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), `Waiting for ${name}`),
						),
					isHere()
						? h.details.children(
								h.summary.class("text-button").children("Stuck after allowing it?"),
								h.p(`If ${name}’s last page didn’t load, copy its address from the browser and paste it here.`),
								finish(),
							)
						: h.div.children(
								h.p(`${name} then sends you to a page that can’t load, because Brozzle runs on another computer. Copy that page’s address and paste it here.`),
								finish(),
							),
				)
		: h.div
				.key(`${id}-start`)
				.class("step")
				.children(
					error &&
						h.p
							.class("note-error")
							.attr("role", "alert")
							.children(PROBLEM[error], error === "unrevoked" && [" ", outside(h, USAGE, `Open ${name} settings`)]),
					legacy &&
						h.p
							.attr("role", "status")
							.children("Brozzle now connects to ChatGPT as its own app. Sign in again to move over from the Codex sign-in. Chat keeps working until you do."),
					h.div.class("actions").children(
						(!connected || legacy) &&
							Button(h, { onPress: Message.ClickedSignIn({ provider: id, another: false }) })
								.class("button", primary && "primary")
								.children(legacy ? "Sign in again" : `Continue with ${name}`),
						((connected && !legacy) || (!connected && email)) &&
							Button(h, { onPress: Message.ClickedSignIn({ provider: id, another: true }) })
								.class(connected ? "button" : "text-button")
								.children("Use another account"),
						settings &&
							connected &&
							Button(h, { onPress: Message.ClickedDisconnect({ provider: id }) })
								.class("text-button")
								.children(Icon(h, "unplug"), "Disconnect"),
					),
				);
};

const apiKeyControls = (h: H, provider: ProviderStatus, settings: boolean, primary: boolean) => {
	const { id, name, connected, api } = provider;
	const router = id === "openrouter";
	return h.div
		.key(`${id}-api`)
		.class("step")
		.children(
			h.details
				.class("api-token")
				.children(
					h.summary
						.class("text-button")
						.children(connected ? "Update API key" : settings ? "Add API key" : router ? `Use an ${name} API key` : "Use an API key"),
					router
						? h.p(
								"The studio saves your key on the server. Checking it does not run a model. ",
								outside(h, "https://openrouter.ai/settings/keys", "Get an OpenRouter key"),
							)
						: h.p("The studio saves your key on the server. A short test request may incur a charge."),
					api && h.p.class("meta").children(api.modelId && `${api.modelId} · `, api.baseUrl),
					ConnectionForm(h, { props: { path: "token", provider: id, primary } }),
				),
			settings &&
				connected &&
				h.div.class("actions").children(
					Button(h, { onPress: Message.ClickedDisconnect({ provider: id }) })
						.class("text-button")
						.children(Icon(h, "unplug"), "Disconnect"),
				),
		);
};

/** The one step to an agent that answers, shown in onboarding and when no provider is connected. */
export const signIn = (h: H, account: Account) => {
	const linking = account.providers.find((provider) => provider.auth === "oauth" && provider.link);
	if (linking) return oauthControls(h, linking, false, true);
	const primaryId = account.providers.find((provider) => provider.auth === "oauth")?.id ?? account.providers[0]?.id;
	return h.div
		.key("providers-sign-in")
		.class("step")
		.children(
			account.providers.map((provider) =>
				provider.auth === "oauth"
					? oauthControls(h, provider, false, !account.signedIn && provider.id === primaryId)
					: apiKeyControls(h, provider, false, false),
			),
		);
};

const command = (h: H, text: string, copied: string | null) =>
	h.div
		.class("copy-row")
		.children(
			h.pre.attr("tabindex", "0").children(text),
			IconButton(h, { icon: copied === text ? "check" : "copy", label: copied === text ? "Copied" : `Copy ${text}`, onPress: Message.ClickedCopy({ text }) }),
		);

const DEVELOPER_MODE = "https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode";

const guide = (h: H) =>
	h.ol
		.class("guide")
		.children(
			h.li("On the printer, turn on LAN Only Mode and ", outside(h, DEVELOPER_MODE, "Developer Mode"), ". Bambu Cloud and the Handy app lose it."),
			h.li("Note its IP address and access code."),
		);

const help = (h: H, { step }: Connection) => {
	switch (step) {
		case "unconfigured":
			return guide(h);
		case "unreachable":
			return h.p("Connect again to enter a new address or access code.");
		default:
			return false;
	}
};

const STATE = { ready: "Ready", busy: "Busy", offline: "Offline" } as const;

/** What the list says about each printer isn't said above it again. */
const printer = (h: H, connection: Connection, copied: string | null) => {
	const { step, problem, printers, slicer } = connection;
	return h.div.class("step").children(
		printerCapabilities(step).setup && h.strong("Connect your printer directly"),
		step === "checking" && h.p.class("waiting").children(h.span.class("spinner"), "Looking for the printer"),
		problem !== undefined && !printers.length && h.p.class("problem").attr("role", "status").children(problem),
		step !== "unreachable" && help(h, connection),
		printers.length > 0 &&
			h.ul
				.class("printers")
				.attr("aria-label", "Printers")
				.children(
					printers.map(({ id, name, model, state, problem }) =>
						h.li.key(`${id}`).children(
							h.strong(name),
							model && h.span.class("meta").children(model),
							h.span
								.class("sticker")
								.attr("data-state", problem ? "offline" : state)
								.children(problem && state === "ready" ? "Not ready" : STATE[state]),
							problem && h.p.class("printer-problem").children(problem),
						),
					),
				),
		step === "unreachable" && help(h, connection),
		printers.length > 1 && h.p.class("meta").children("Name the printer in chat. Brozzle asks when it isn't clear."),
		!printerCapabilities(step).setup &&
			slicer === false &&
			h.div
				.class("step")
				.children(
					h.p("The slicer isn't installed, so nothing can be sliced for a print. On the computer that runs Brozzle:"),
					command(h, "npm run engines", copied),
				),
	);
};

function providerHelp(h: H, provider: ProviderStatus) {
	if (provider.auth === "api-key") {
		if (provider.connected) return provider.api ? `Connected to ${provider.api.baseUrl}.` : "Connected with your API key.";
		if (provider.id === "openrouter") return "Connect your OpenRouter account to choose from its models. Usage is billed by OpenRouter.";
		return "Use an API key on its own, or as a fallback when another provider runs out of tokens.";
	}
	if (!provider.connected) return `Use your paid ${provider.name} plan.`;
	return [
		provider.email ? `Signed in as ${provider.email}. Brozzle uses your ${provider.name} plan. ` : `Brozzle uses your ${provider.name} plan. `,
		provider.id === "chatgpt" && outside(h, USAGE, "Manage usage").class("text-button"),
	];
}

export const agentsView = StudioDef.fragment((h, { account }: StudioModel) => {
	if (!account) {
		return h.div
			.class("connections")
			.children(
				h.section
					.attrs({ "aria-labelledby": "providers", "aria-busy": "true" })
					.children(h.header(h.h2.attr("id", "providers").children("Providers")), h.p("Checking connected providers…")),
			);
	}
	const primaryId = !account.signedIn
		? (account.providers.find((provider) => provider.auth === "oauth")?.id ?? account.providers[0]?.id)
		: account.providers.find((provider) => provider.legacy)?.id;
	const connectedKey = account.providers
		.filter((provider) => provider.connected)
		.map((provider) => provider.id)
		.join(",");
	return h.div.class("connections").children(
		account.providers.map((provider) => {
			const headingId = `provider-${provider.id}`;
			const isPrimary = provider.id === primaryId;
			return h.section
				.key(provider.id)
				.attrs({ "aria-labelledby": headingId })
				.children(
					h.header(
						h.h2.attr("id", headingId).children(provider.name),
						provider.connected && h.span.class("sticker").attr("data-state", "ready").children("Connected"),
					),
					!provider.link && h.p(providerHelp(h, provider)),
					provider.limitedUntil !== undefined &&
						provider.limitedUntil > Date.now() &&
						h.p.class("meta").attr("role", "status").children("Token limit reached recently. Requests use your fallback while it cools down."),
					provider.auth === "oauth" ? oauthControls(h, provider, workspace(), isPrimary) : apiKeyControls(h, provider, workspace(), false),
				);
		}),
		// The models come from every connected provider, so they show once at least one is connected.
		account.signedIn &&
			workspace() &&
			h.div
				.key("models-" + connectedKey)
				.class("model-section")
				.children(h.div.class("account-panel", "model-panel").onMount(AccountPanel({ path: AppRoute.Agents.href() }))),
	);
});

export const printerView = StudioDef.fragment((h, { connection, checkingConnection, copied, sliceSettings }: StudioModel, setup: Setup | undefined) =>
	setup?.connected === false
		? document.documentElement.dataset.library
			? BrowserPrinter(h, {
					props: { settings: sliceSettings },
					onEmit: { Selected: ({ defaults }) => Message.SelectedPrinter({ defaults }) },
				})
			: h.div.children(
					Blank(h, "Nothing to connect", "This page works by itself. Designs stay in this browser.", [
						h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Designs"),
					]),
				)
		: h.div.class("connections").children(
				h.section.attrs({ "aria-labelledby": "printer", "aria-busy": connection ? undefined : "true" }).children(
					h.header(
						h.h2.attr("id", "printer").children("Printer"),
						h.span.class("gap"),
						checkingConnection
							? h.span.class("icon-button").attrs({ role: "status", "aria-label": "Checking" }).children(h.span.class("spinner"))
							: IconButton(h, { icon: "reload", label: "Check again", onPress: Message.ClickedCheck() }),
					),
					connection && printer(h, connection, copied),
					connection && ConnectionForm(h, { key: "printer-setup", props: { path: "printer-setup/connect" } }),
					!!connection?.printers.length &&
						h.div
							.key("watching")
							.class("account-panel")
							.onMount(AccountPanel({ path: "/watching" })),
					// Only a studio has a MakerWorld sign-in, so wait until the page knows it talks to one.
					setup?.connected && MakerWorldPanel(h, { key: "makerworld", props: {} }),
				),
			),
);

/** Connecting closes the step: the server checks the printer again and the studio opens. */
/** Its title heads a section of the chat, or the whole welcome page. */
export const printerStep = (h: H, page = false) =>
	h.div
		.class("step first-step printer-step")
		.children(
			h.p.class("eyebrow").children("Step 2 of 2 · Optional"),
			page ? h.h1("Connect a printer?") : h.h2("Connect a printer?"),
			h.p("Queue and approve prints from Brozzle. Without one, you can still design and download files."),
			guide(h),
			ConnectionForm(h, { key: "printer-setup", props: { path: "printer-setup/connect" } }),
			Button(h, { onPress: Message.ClickedPrinterLater() }).class("text-button").children("Skip for now"),
		);
