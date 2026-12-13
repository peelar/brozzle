import type { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { Account, Connection } from "../../src/api.ts";
import { AppRoute, Message, type Setup, StudioDef, type StudioModel } from "./studio.ts";
import { Blank, IconButton } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const outside = (h: H, href: string, text: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" }).children(text);

const PROBLEM = {
	expired: "The code ran out before it was entered.",
	failed: "The sign-in failed. If ChatGPT refused the code, turn on device code sign-in in ChatGPT under Settings > Security. In a workspace, an admin has to allow it.",
	free: "This account is on the free plan, which doesn't include the agent's models. Sign in with one on a paid plan.",
} as const;

/** The one step to an agent that answers. */
export const signIn = (h: H, { code, error, signedIn }: Account, copied: string | null) =>
	code
		? h.div.key("code").class("step").children(
				h.p("Enter this code at ChatGPT. Use an account on a paid plan."),
				h.div.class("copy-row").children(
					h.p.class("code stencil").children(code.value),
					IconButton(h, { icon: copied === code.value ? "check" : "copy", label: copied === code.value ? "Copied" : "Copy the code", onPress: Message.ClickedCopy({ text: code.value }) }),
				),
				h.div.class("actions").children(
					h.a.class("button primary").attrs({ href: code.url, target: "_blank", rel: "noopener noreferrer" }).children("Open ChatGPT"),
					h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), "Waiting for ChatGPT"),
				),
			)
		: h.div.key("start").class("step").children(
				error && h.p.class("note-error").attr("role", "alert").children(PROBLEM[error]),
				h.div.class("actions").children(
					Button(h, { onPress: Message.ClickedSignIn() })
						.class("button", !signedIn && "primary")
						.children(error === "expired" ? "Get a new code" : signedIn ? "Use another account" : "Sign in with ChatGPT"),
				),
			);

const command = (h: H, text: string, copied: string | null) =>
	h.div.class("copy-row").children(
		h.pre.attr("tabindex", "0").children(text),
		IconButton(h, { icon: copied === text ? "check" : "copy", label: copied === text ? "Copied" : `Copy ${text}`, onPress: Message.ClickedCopy({ text }) }),
	);

const DIRECT = { npm: "npm run connect", docker: "docker exec -it brozzle node scripts/connect.ts" };
const THROUGH_BAMBUDDY = { npm: `${DIRECT.npm} -- bambuddy`, docker: `${DIRECT.docker} bambuddy` };
/** Keys are entered where the studio runs. Anyone who can open this page could read or replace them here. */
const enter = (h: H, copied: string | null, { npm, docker }: typeof DIRECT, what: string) =>
	h.div.class("step").children(
		h.p(`On the computer that runs Brozzle, ${what}. Codes and keys are never entered on this page.`),
		command(h, npm, copied),
		h.p("With Docker, using your container's name:"),
		command(h, docker, copied),
	);

const WIKI = "https://wiki.bambuddy.cool";
const BAMBUDDY = "https://github.com/peelar/brozzle#print-through-bambuddy";
const DEVELOPER_MODE = "https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode";

const help = (h: H, { step, through }: Connection, copied: string | null) => {
	switch (step) {
		case "unconfigured":
			return [
				h.ol.class("guide").children(
					h.li("On the printer's screen, in its network settings, turn on LAN Only Mode and then ", outside(h, DEVELOPER_MODE, "Developer Mode"), ". Bambu's cloud and the Bambu Handy app don't reach the printer any more then."),
					h.li(enter(h, copied, DIRECT, "enter the IP address and the access code that the printer shows there")),
				),
				h.p("Already running Bambuddy? ", outside(h, BAMBUDDY, "Print through Bambuddy"), " instead."),
			];
		case "unreachable":
			if (through === "lan") return enter(h, copied, DIRECT, "you can also enter a new address or access code");
			return [h.p("Check that Bambuddy is running."), enter(h, copied, THROUGH_BAMBUDDY, "you can also enter another address")];
		case "agent-key":
		case "approver-key":
			return [h.p("Change the ", outside(h, BAMBUDDY, "permissions"), " in Bambuddy, or make a new ", outside(h, `${WIKI}/features/api-keys/`, "API key"), "."), enter(h, copied, THROUGH_BAMBUDDY, "enter the new key")];
		case "mcp":
			return h.p("In Bambuddy, turn on the ", outside(h, `${WIKI}/features/mcp/`, "MCP endpoint"), " under Settings > API Keys.");
		case "no-printer":
			return h.p(outside(h, `${WIKI}/getting-started/first-printer/`, "Add your printer"), " in Bambuddy. Its access code stays there.");
		default:
			return false;
	}
};

const STATE = { ready: "Ready", busy: "Busy", offline: "Offline" } as const;

/** What the list says about each printer isn't said above it again. */
const printer = (h: H, connection: Connection, copied: string | null) => {
	const { step, through, problem, printers, slicer } = connection;
	return h.div.class("step").children(
	step === "unconfigured" && h.p("Brozzle prints on Bambu Lab printers on your network. You can design without one."),
	step === "checking" && h.p.class("waiting").children(h.span.class("spinner"), "Looking for the printer"),
	step === "no-printer" && h.p("Bambuddy is connected, but has no printer yet."),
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
	slicer === false &&
		(through === "lan"
			? h.div.class("step").children(h.p("The slicer isn't installed, so nothing can be sliced for a print. On the computer that runs Brozzle:"), command(h, "npm run engines", copied))
			: h.p("Bambuddy's slicer is off, so nothing can be sliced for a print. Turn it on in Bambuddy under Settings > Workflow > Slicer & Pipelines.")),
	);
};

export const connectionsView = StudioDef.fragment((h, { account, connection, checkingConnection, copied }: StudioModel, setup: Setup | undefined) =>
	setup?.connected === false
		? h.main.class("page").children(
				Blank(h, "Nothing to connect", "This page works by itself. Designs stay in this browser.", [h.a.class("button primary").attr("href", AppRoute.Designs.href()).children("Designs")]),
			)
		: h.main.class("page connections").children(
				h.header.class("bar").children(h.h1.class("tag").children("Connections")),
				h.section.attrs({ "aria-labelledby": "chatgpt", "aria-busy": account ? undefined : "true" }).children(
					h.header(h.h2.attr("id", "chatgpt").children("ChatGPT"), account?.signedIn && h.span.class("sticker").attr("data-state", "ready").children("Connected")),
					!account?.code && h.p("The agent runs on your ChatGPT plan."),
					account && signIn(h, account, copied),
				),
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
				),
			),
);

/** In the empty chat, until the printer works or the person leaves it for later. */
export const printerStep = (h: H, { step, problem }: Connection) =>
	h.div.class("step first-step").children(
		h.h3(step === "unconfigured" || step === "no-printer" ? "Connect your printer" : "The printer isn't connected"),
		h.p(problem ?? (step === "no-printer" ? "Bambuddy has no printer yet. You can design without one." : "Brozzle prints on Bambu Lab printers on your network. You can design without one.")),
		h.div.class("actions").children(
			h.a.class("button primary").attr("href", AppRoute.Connections.href()).children(step === "unconfigured" ? "Set it up" : "Fix it"),
			Button(h, { onPress: Message.ClickedPrinterLater() }).class("button").children("Do this later"),
		),
	);

/** Connected once, and something is in the way now. */
export const isBroken = (connection: Connection | null) => connection !== null && !["checking", "unconfigured", "ready"].includes(connection.step);
