import { BrowserPrinter } from "./browser-printer.ts";
import { Connector } from "./connector.ts";
import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { Account, Connection } from "../../src/api.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { AccountPanel, workspace } from "./account-panel.ts";
import { ApiToken } from "./api-token.ts";
import { FinishSignIn } from "./finish-sign-in.ts";
import { PrinterSetup } from "./printer-setup.ts";
import { Blank, Icon, IconButton } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const outside = (h: H, href: string, text: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(text);

const PROBLEM = {
	expired: "The sign-in ran out before ChatGPT answered.",
	failed: "The sign-in failed. In a ChatGPT workspace, an admin may have to allow it.",
	free: "This account is on the free plan, which doesn't include the agent's models. Sign in with one on a paid plan.",
	busy: "Another ChatGPT sign-in is open on the computer that runs Brozzle, such as Codex's. Finish or close it, then try again.",
} as const;

/** The studio may run on this computer. ChatGPT's last page reaches it then. */
const isHere = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

/** The one step to an agent that answers. */
export const signIn = (h: H, { link, error, signedIn, api, usingToken }: Account, settings = false) => {
	const finish = () =>
		h.form.class("fields finish-sign-in").attrs({ autocomplete: "off", novalidate: "" }).onMount(FinishSignIn({})).children(
			h.label.children("Address of the last page", h.input.attrs({ type: "text", inputmode: "url", autocapitalize: "none", spellcheck: "false", placeholder: "http://127.0.0.1:1455/…" })),
			h.p.class("note-error").attr("role", "alert"),
			h.button.class("button").attr("type", "submit").children("Finish sign-in"),
		);
	return link
		? h.div.key("link").class("step").children(
				h.p("Allow Brozzle in ChatGPT. Use an account on a paid plan."),
				h.div.class("actions").children(
					h.a.class("button primary").attrs({ href: link, target: "_blank", rel: "noopener noreferrer" }).children("Open ChatGPT"),
					isHere() && h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), "Waiting for ChatGPT"),
				),
				isHere()
					? h.details.children(h.summary.class("text-button").children("Stuck after allowing it?"), h.p("If ChatGPT’s last page didn’t load, copy its address from the browser and paste it here."), finish())
					: h.div.children(h.p("ChatGPT then sends you to a page that can’t load, because Brozzle runs on another computer. Copy that page’s address and paste it here."), finish()),
			)
		: h.div.key("start").class("step").children(
				error && h.p.class("note-error").attr("role", "alert").children(PROBLEM[error]),
				h.div.class("actions").children(
					Button(h, { onPress: Message.ClickedSignIn() })
						.class("button", !signedIn && "primary")
						.children(usingToken ? "Sign in with ChatGPT" : signedIn ? "Use another account" : "Sign in with ChatGPT"),
					settings && signedIn && Button(h, { onPress: Message.ClickedDisconnect() }).class("text-button").children(Icon(h, "unplug"), "Disconnect AI"),
				),
				api && h.details.class("api-token").children(
					h.summary.class("text-button").children(usingToken ? "Update API token" : "Use an API token"),
					h.p("The studio saves your token on the server. A short test request may incur a charge."),
					h.p.class("meta").children(api.modelId, " · ", api.baseUrl),
					h.form.class("fields").attrs({ autocomplete: "off" }).onMount(ApiToken({})).children(
						h.label.children("API token", h.input.attrs({ type: "password", required: "", autocomplete: "off", maxlength: "900" })),
						h.p.class("note-error").attr("role", "alert"),
						h.button.class("button primary").attr("type", "submit").children("Check and save"),
					),
				),
			);
};

const command = (h: H, text: string, copied: string | null) =>
	h.div.class("copy-row").children(
		h.pre.attr("tabindex", "0").children(text),
		IconButton(h, { icon: copied === text ? "check" : "copy", label: copied === text ? "Copied" : `Copy ${text}`, onPress: Message.ClickedCopy({ text }) }),
	);

const DIRECT = { npm: "npm run connect -- ACCOUNT_EMAIL", docker: "docker exec -it brozzle npm run connect -- ACCOUNT_EMAIL" };
const THROUGH_BAMBUDDY = { npm: `${DIRECT.npm} bambuddy`, docker: `${DIRECT.docker} bambuddy` };
/** Keys are entered where the studio runs. Anyone who can open this page could read or replace them here. */
const enter = (h: H, copied: string | null, { npm, docker }: typeof DIRECT, what: string) =>
	h.div.class("step").children(
		h.p(`On the computer that runs Brozzle, ${what}. Bambuddy keys stay on the server.`),
		command(h, npm, copied),
		h.p("For Docker, use your container’s name in this command."),
		command(h, docker, copied),
	);

const WIKI = "https://wiki.bambuddy.cool";
const BAMBUDDY = "https://github.com/peelar/brozzle#print-through-bambuddy";
const DEVELOPER_MODE = "https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode";

/** Bambuddy credentials alone do not mean a printer has been set up. */
export const needsPrinterSetup = (step: Connection["step"] | undefined) => step === "unconfigured" || step === "no-printer";

const guide = (h: H) =>
	h.ol.class("guide").children(
		h.li("In the printer’s network settings, turn on LAN Only Mode, then ", outside(h, DEVELOPER_MODE, "Developer Mode"), ". This disconnects the printer from Bambu Cloud and the Handy app."),
		h.li("Find the IP address and access code on the printer."),
	);

const help = (h: H, { step, through }: Connection, copied: string | null) => {
	switch (step) {
		case "unconfigured":
		case "no-printer":
			return guide(h);
		case "unreachable":
			if (through === "lan") return h.p("Connect again to enter a new address or access code.");
			return [h.p("Check that Bambuddy is running."), enter(h, copied, THROUGH_BAMBUDDY, "you can also enter another address")];
		case "agent-key":
		case "approver-key":
			return [h.p("Change the ", outside(h, BAMBUDDY, "permissions"), " in Bambuddy, or make a new ", outside(h, `${WIKI}/features/api-keys/`, "API key"), "."), enter(h, copied, THROUGH_BAMBUDDY, "enter the new key")];
		case "mcp":
			return h.p("In Bambuddy, turn on the ", outside(h, `${WIKI}/features/mcp/`, "MCP endpoint"), " under Settings > API Keys.");
		default:
			return false;
	}
};

const STATE = { ready: "Ready", busy: "Busy", offline: "Offline" } as const;

/** What the list says about each printer isn't said above it again. */
const printer = (h: H, connection: Connection, copied: string | null) => {
	const { step, through, problem, printers, slicer } = connection;
	return h.div.class("step").children(
	needsPrinterSetup(step) && h.strong("Connect your printer directly"),
	step === "checking" && h.p.class("waiting").children(h.span.class("spinner"), "Looking for the printer"),
	problem !== undefined && !(through === "lan" && printers.length) && h.p.class("problem").attr("role", "status").children(problem),
	step !== "unreachable" && help(h, connection, copied),
	printers.length > 0 &&
		h.ul.class("printers").attr("aria-label", "Printers").children(
			printers.map(({ id, name, model, state, problem }) =>
				h.li.key(`${id}`).children(h.strong(name), model && h.span.class("meta").children(model), h.span.class("sticker").attr("data-state", problem ? "offline" : state).children(problem && state === "ready" ? "Not ready" : STATE[state]), problem && h.p.class("printer-problem").children(problem)),
			),
		),
	step === "unreachable" && help(h, connection, copied),
	printers.length > 1 && h.p.class("meta").children("Name the printer in chat. Brozzle asks when it isn't clear."),
	!needsPrinterSetup(step) && slicer === false &&
		(through === "lan"
			? h.div.class("step").children(h.p("The slicer isn't installed, so nothing can be sliced for a print. On the computer that runs Brozzle:"), command(h, "npm run engines", copied))
			: h.p("Bambuddy's slicer is off, so nothing can be sliced for a print. Turn it on in Bambuddy under Settings > Workflow > Slicer & Pipelines.")),
	);
};

function accountHelp(account: Account | null) {
	if (!account?.signedIn) return "Use ChatGPT or an OpenAI-compatible API token.";
	return account.usingToken ? "Chat and design use the studio’s API token." : "The agent runs on your ChatGPT plan.";
}

export const agentsView = StudioDef.fragment((h, { account }: StudioModel) =>
	h.div.class("connections").children(
		h.section.attrs({ "aria-labelledby": "chatgpt", "aria-busy": account ? undefined : "true" }).children(
			h.header(h.h2.attr("id", "chatgpt").children(account?.usingToken ? "API token" : "ChatGPT"), account?.signedIn && h.span.class("sticker").attr("data-state", "ready").children("Connected")),
			!account?.link && h.p(accountHelp(account)),
			account && signIn(h, account, workspace()),
			account && workspace() && h.div.key(account.usingToken ? "api" : "chatgpt").class("account-panel", "model-panel")
				.onMount(AccountPanel({ path: AppRoute.Agents.href() })),
		),
	),
);

export const printerView = StudioDef.fragment((h, { connection, checkingConnection, copied, sliceSettings }: StudioModel, setup: Setup | undefined) =>
	setup?.connected === false
		? document.documentElement.dataset.library
			? BrowserPrinter(h, {
					props: { settings: sliceSettings },
					onEmit: { Selected: ({ defaults }) => Message.SelectedPrinter({ defaults }) },
				})
			: h.div.children(
					Blank(h, "Nothing to connect", "This page works by itself. Designs stay in this browser.", [h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Designs")]),
				)
		: h.div.class("connections").children(
				h.section.attrs({ "aria-labelledby": "printer", "aria-busy": connection ? undefined : "true" }).children(
					h.header(
						h.h2.attr("id", "printer").children("Printer"),
						connection?.step === "ready" && h.span.class("sticker").attr("data-state", "ready").children("Connected"),
						h.span.class("gap"),
						checkingConnection
							? h.span.class("icon-button").attrs({ role: "status", "aria-label": "Checking" }).children(h.span.class("spinner"))
							: IconButton(h, { icon: "reload", label: "Check again", onPress: Message.ClickedCheck() }),
					),
					connection && printer(h, connection, copied),
					connection && h.div.key("printer-setup").class("step printer-setup").onMount(PrinterSetup({})),
					connection && needsPrinterSetup(connection.step) && h.details.children(
						h.summary.class("text-button").children("Advanced settings"),
						connection.step === "no-printer"
							? h.p(outside(h, `${WIKI}/getting-started/first-printer/`, "Add a printer in Bambuddy"), " to use it instead of a direct connection.")
							: h.p(outside(h, BAMBUDDY, "Print through Bambuddy")),
					),
				),
				workspace() && h.section.attrs({ id: "connector", "aria-labelledby": "connector-label" }).children(
					h.h2.attr("id", "connector-label").children("Print via a computer"),
					h.p("Send selected STLs to your computer for PrusaSlicer. Your print settings stay there. Nothing starts automatically."),
					h.div.class("connector").onMount(Connector({})),
				),
			),
);

/** Connecting closes the step: the server checks the printer again and the studio opens. */
export const printerStep = (h: H) =>
	h.div.class("step first-step printer-step").children(
		h.p.class("eyebrow").children("Step 2 of 2 · Optional"),
		h.h3("Connect a printer?"),
		h.p("Check printer status, queue jobs and approve prints from Brozzle. Without one, you can still design, save, slice and download STL or G-code."),
		guide(h),
		h.div.key("printer-setup").class("step printer-setup").onMount(PrinterSetup({})),
		Button(h, { onPress: Message.ClickedPrinterLater() }).class("text-button").children("Skip for now"),
		h.p.class("meta").children(h.span.children("Change it later in ", h.a.attr("href", AppRoute.Printer.href()).children("Settings"), ".")),
	);

/** Connected once, and something is in the way now. */
export const isBroken = (connection: Connection | null) => connection !== null && !needsPrinterSetup(connection.step) && !["checking", "ready"].includes(connection.step);
