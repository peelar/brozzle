import { PrinterControl } from "./printer-control.ts";
import { BrowserPrinter } from "./browser-printer.ts";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { AsyncResult } from "effect/reactivity";
import type { Account, Connection, Design, ProviderStatus } from "../../src/api.ts";
import { printerCapabilities } from "../../src/capabilities.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { AccountPanel, workspace } from "./account-panel.ts";
import { ClaudeCodeSetup } from "./claude-setup.ts";
import { FilamentProfiles } from "./filament-profiles.ts";
import { ConnectionForm } from "./connection-forms.ts";
import { Blank, DeveloperMode, Icon, IconButton } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const outside = (h: H, href: string, text: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(text);

/** Where a provider shows how much of the plan was used. ChatGPT's page can also disconnect Brozzle. */
const usage = (id: string) => (id === "grok" ? "https://grok.com/dashboard/billing" : "https://chatgpt.com/settings/usage");

const PROBLEM = {
	expired: "The sign-in ran out before ChatGPT answered.",
	failed: "The sign-in failed. In a ChatGPT workspace, an admin may have to allow it.",
	free: "This account is on the free plan, which doesn't include the agent's models. Sign in with one on a paid plan.",
	declined: "ChatGPT didn't allow Brozzle to use your plan. Sign in again and allow it.",
	"other-account": "That is a different ChatGPT account from the one Brozzle is set up with.",
	unrevoked: "Signed out here, but ChatGPT didn't confirm it. To be sure, disconnect Brozzle in ChatGPT’s settings.",
} as const;

const GROK_PROBLEM: Partial<Record<keyof typeof PROBLEM, string>> = {
	expired: "The sign-in ran out before Grok answered.",
	failed: "The sign-in failed. Try again.",
	declined: "The sign-in was declined in Grok. Sign in again and allow it.",
};

/** The studio may run on this computer. ChatGPT's last page reaches it then. */
const isHere = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

const oauthControls = (h: H, provider: ProviderStatus, settings: boolean, primary: boolean) => {
	const { id, name, link, code, error, connected, email, legacy } = provider;
	const finish = () => ConnectionForm(h, { props: { path: "sign-in/finish", provider: id } });
	const waiting = h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), `Waiting for ${name}`);
	const openLink = h.a.class("button primary").attrs({ href: link, target: "_blank", rel: "noopener noreferrer" }).children(`Open ${name}`);
	if (link && code)
		return h.div
			.key(`${id}-link`)
			.class("step")
			.children(h.p(`Allow access in ${name} if its page shows the code `, h.strong(code), "."), h.div.class("actions").children(openLink, waiting));
	return link
		? h.div
				.key(`${id}-link`)
				.class("step")
				.children(
					h.p(`Allow Brozzle in ${name}. Use an account on a paid plan.`),
					h.div.class("actions").children(openLink, isHere() && waiting),
					isHere()
						? h.details.children(
								h.summary.class("text-button").children("Stuck after allowing it?"),
								h.p(`If ${name}’s last page didn’t load, copy its full address. Paste it below, then select Finish sign-in.`),
								finish(),
							)
						: h.div.children(
								h.p(
									`${name}’s last page won’t load because Brozzle runs on another computer. Copy its full address, paste it below, then select Finish sign-in.`,
								),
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
							.children(
								(id === "grok" && GROK_PROBLEM[error]) || PROBLEM[error],
								error === "other-account" && (settings ? " To switch, choose Use another account." : " To switch accounts, open ChatGPT in Agents settings."),
								error === "unrevoked" && [" ", outside(h, usage(id), `Open ${name} settings`)],
							),
					legacy &&
						h.p
							.attr("role", "status")
							.children("Brozzle now connects to ChatGPT as its own app. Sign in again to move over from the Codex sign-in. Chat keeps working until you do."),
					h.div.class("actions").children(
						(!connected || legacy) &&
							Button(h, { onPress: Message.ClickedSignIn({ provider: id, another: false }) })
								.class("button", primary && "primary")
								.children(legacy ? "Sign in again" : `Continue with ${name}`),
						settings &&
							((connected && !legacy) || (!connected && email)) &&
							Button(h, { onPress: Message.ClickedSignIn({ provider: id, another: true }) })
								.class(connected ? "button" : "text-button")
								.children("Use another account"),
						settings &&
							workspace() &&
							connected &&
							Button(h, { onPress: Message.ClickedDisconnect({ provider: id }) })
								.class("text-button")
								.children(Icon(h, "unplug"), "Disconnect"),
					),
				);
};

const cliControls = (h: H, { id, connected }: ProviderStatus) =>
	h.div.class("step").children(
		connected
			? h.div.class("actions").children(
					Button(h, { onPress: Message.ClickedDisconnect({ provider: id }) })
						.class("text-button")
						.children(Icon(h, "unplug"), "Disconnect"),
				)
			: ClaudeCodeSetup(h, { props: {} }),
		h.p.class("meta").children("All paired devices share this Claude account. Pair only your own."),
	);

const apiKeyControls = (h: H, provider: ProviderStatus) => {
	const { id, name, connected, api } = provider;
	const keyUrl = id === "openrouter" ? "https://openrouter.ai/settings/keys" : id === "opencode" ? "https://opencode.ai/console/models" : undefined;
	return h.div
		.key(`${id}-api`)
		.class("step")
		.children(
			(connected ? h.details : h.div)
				.class("api-token")
				.children(
					connected && h.summary.class("text-button").children("Update API key"),
					keyUrl
						? h.p(`The studio saves your key on the server. Checking it is free. ${name} bills for model usage. `, outside(h, keyUrl, `Get an ${name} key`))
						: h.p("The studio saves your key on the server. A short test request may incur a charge."),
					api && !keyUrl && !connected && h.p.class("meta").children(api.modelId && `${api.modelId} · `, api.baseUrl),
					ConnectionForm(h, { props: { path: "token", provider: id } }),
				),
			workspace() &&
				connected &&
				h.div.class("actions").children(
					Button(h, { onPress: Message.ClickedDisconnect({ provider: id }) })
						.class("text-button")
						.children(Icon(h, "unplug"), "Disconnect"),
				),
		);
};

/** Keep navigation and history available after setup, even if a provider disconnects. */
export const firstRun = (
	{ chats, connection, printerLater, mcpChosen, account, lost }: StudioModel,
	designs: AsyncResult.AsyncResult<readonly Design[], string>,
) => {
	if (lost || printerLater || mcpChosen || chats?.length || (connection && !printerCapabilities(connection.step).setup)) return false;
	if (account && !account.signedIn && account.providers.some((p) => p.email)) return false;
	if (!connection || !chats || AsyncResult.isInitial(designs)) return undefined;
	return AsyncResult.isSuccess(designs) && designs.value.length === 0;
};

export const signIn = (h: H, account: Account, onboarding = false) => {
	const chatgpt = account.providers.find((provider) => provider.id === "chatgpt");
	if (chatgpt?.link) return oauthControls(h, chatgpt, false, true);
	return h.div
		.key("providers-sign-in")
		.class("step")
		.children(
			chatgpt && oauthControls(h, chatgpt, false, true),
			h.div.class("actions").children(
				h.a
					.class("text-button")
					.attr("href", onboarding ? AppRoute.Agents.href({ search: { from: "welcome" } }) : AppRoute.Agents.href())
					.children("Choose another provider"),
				!onboarding && workspace() && Button(h, { onPress: Message.ClickedMcpSetup() }).class("text-button").children("Use an external agent (MCP)"),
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

const guide = (h: H) =>
	h.ol
		.class("guide")
		.children(
			h.li("On the printer, enable ", h.strong("LAN Only Mode"), ". This disconnects Bambu Cloud and Handy."),
			h.li("Then enable ", DeveloperMode(h), " so Brozzle can start prints."),
			h.li("Note its IP address and access code."),
		);

const help = (h: H, { step, printers }: Connection) => {
	switch (step) {
		case "unconfigured":
			return guide(h);
		case "unreachable":
			return h.p(printers.length ? "Use Add printer to enter a new address or access code." : "Connect again to enter a new address or access code.");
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
							state === "ready" && PrinterControl(h, { key: `test-${id}`, props: { printerId: id } }),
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

const chatGptMark = (h: H) =>
	h.svg
		.attrs({
			viewBox: "0 0 48 48",
			"aria-hidden": "true",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": "3.2",
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
		})
		.children([0, 60, 120, 180, 240, 300].map((angle) => h.path.attrs({ transform: `rotate(${angle} 24 24)`, d: "M17 28V15a11 11 0 0 1 20.5-5.5" })));

const providerRow = (h: H, provider: ProviderStatus, open: boolean) => {
	const { id, connected, name, auth, email, link, error, legacy, limitedUntil } = provider;
	const limited = limitedUntil !== undefined && limitedUntil > Date.now();
	const status = link ? "Finish sign-in" : error || legacy ? "Sign in again" : limited ? "Limit reached" : connected ? "Connected" : "Connect";
	const toggle = Button(h, { onPress: Message.ToggledProvider({ id }) }).attrs({
		id: `provider-${id}`,
		"aria-expanded": open ? "true" : "false",
		"data-provider": id,
	});
	return [
		id === "openai-api"
			? toggle
					.key(id)
					.class("text-button", "other-provider")
					.children(
						Icon(h, connected ? "check" : "plus"),
						h.span("Other"),
						h.span.class("meta").children("OpenAI API compatible", (connected || limited) && ` · ${status}`),
					)
			: h.h2
					.key(id)
					.children(
						toggle
							.class("provider-row")
							.children(
								h.span
									.class("provider-mark")
									.children(id === "chatgpt" ? chatGptMark(h) : auth === "cli" ? Icon(h, "code") : h.img.attrs({ src: `/${id}.svg`, alt: "" })),
								h.span.class("provider-name").children(name),
								h.span.class("provider-state").children(Icon(h, connected ? "check" : "plus"), status),
							),
					),
		open &&
			h.section
				.key(`${id}-panel`)
				.class("provider-panel", "step")
				.attr("aria-labelledby", `provider-${id}`)
				.children(
					limited && h.p.attr("role", "status").children("Token limit reached. Brozzle uses a fallback only if you’ve set one."),
					auth === "oauth" &&
						!link &&
						h.p.children(
							connected
								? [email ? `Signed in as ${email}. ` : `${name} plan. `, outside(h, usage(id), "Manage usage").class("text-button")]
								: `Use your paid ${name} plan.`,
						),
					auth === "api-key" && connected && provider.api && h.p.children(provider.api.modelId && `${provider.api.modelId} · `, provider.api.baseUrl),
					auth === "oauth" ? oauthControls(h, provider, true, true) : auth === "cli" ? cliControls(h, provider) : apiKeyControls(h, provider),
				),
	];
};

export const agentsView = StudioDef.fragment((h, { account, providerPanel }: StudioModel) => {
	if (!account) {
		return h.div
			.class("connections")
			.children(
				h.section
					.attrs({ "aria-labelledby": "providers", "aria-busy": "true" })
					.children(h.header(h.h2.attr("id", "providers").children("Providers")), h.p("Checking connected providers…")),
			);
	}
	const other = account.providers.find(({ id }) => id === "openai-api");
	const featured = account.providers.filter((provider) => provider !== other);
	const connectedKey = account.providers
		.filter((provider) => provider.connected)
		.map((provider) => provider.id)
		.join(",");
	return h.div.class("agents").children(
		h.section.children(
			h.h2("Providers"),
			featured.length > 0 && h.div.class("provider-list").children(featured.flatMap((provider) => providerRow(h, provider, providerPanel === provider.id))),
			other && providerRow(h, other, providerPanel === other.id),
		),
		// The models come from every connected provider, so they show once at least one is connected.
		account.signedIn &&
			workspace() &&
			h.div
				.key("models-" + connectedKey)
				.class("account-panel")
				.onMount(AccountPanel({ path: AppRoute.Agents.href() })),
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
					Blank(h, "plug", "Nothing to connect", "This page works by itself. Designs stay in this browser.", [
						h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Designs"),
					]),
				)
		: h.div.class("connections").children(
				h.section.attrs({ "aria-labelledby": "printer", "aria-busy": connection ? undefined : "true" }).children(
					ConnectionForm(h, {
						key: "printer-setup",
						props: { path: "printer-setup/connect", settings: !connection ? "loading" : connection.printers.length ? "configured" : "empty" },
						slots: {
							refresh: checkingConnection
								? h.span.class("icon-button").attrs({ role: "status", "aria-label": "Checking" }).children(h.span.class("spinner"))
								: IconButton(h, { icon: "reload", label: "Check again", onPress: Message.ClickedCheck() }),
							summary: connection && printer(h, connection, copied),
						},
					}),
					!!connection?.printers.length &&
						h.div
							.key("watching")
							.class("account-panel")
							.onMount(AccountPanel({ path: "/watching" })),
				),
				!!connection?.printers.length &&
					connection.slicer !== false &&
					FilamentProfiles(h, {
						key: JSON.stringify(connection.printers.map(({ id, model, state, problem }) => [id, model, state === "offline", problem])),
						props: {},
					}),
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
			h.p("You can design and download files without one."),
			guide(h),
			ConnectionForm(h, { key: "printer-setup", props: { path: "printer-setup/connect" } }),
			Button(h, { onPress: Message.ClickedPrinterLater() }).class("text-button").children("Skip for now"),
		);
