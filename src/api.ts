// What the server sends the web app and gets back.
import type { MechanicalTargets } from "./mechanics.ts";
import type { ToolpathTargets } from "./toolpaths.ts";
import type { DesignKind } from "./portable.ts";

/**
 * `GET /api/events?chat=<id>` is a server-sent event stream with these events, each with a JSON body. Without a chat
 * it has everything but `chat` and `draft`.
 */
export type Events = {
	/** The chat the connection asked for, or null when there is no such chat. Sent at once, then on every change. */
	chat: ChatUpdate | null;
	/** Every chat of the studio's own, not those of external agents, the one written to last first. Always the whole list. */
	chats: Chat[];
	/** Every print that was put up for approval, by job id. Always the whole record. */
	prints: Record<string, Print>;
	/** The designs changed: load `GET /api/designs` again. */
	designs: null;
	/** Reload GET /api/projects. */
	projects: null;
	/** The design that is open in that chat. Null when nothing was designed there. */
	draft: Draft | null;
	/** The races of that chat, oldest first. Always the whole list. */
	races: RaceView[];
	/** What the agent sliced in all chats, newest first. Always the whole list. */
	slices: Slice[];
	account: Account;
	connection: Connection;
	/** The print watcher's alerts that still need a look, newest first. Always the whole list. */
	alerts: Alert[];
};

/** A print the print watcher thinks is failing. Its camera picture is `api/alerts/<id>.jpg`. */
export type Alert = {
	id: string;
	/** The printer's name, and the print's. */
	printer: string;
	job: string;
	problem: "spaghetti" | "detached" | "blob";
	/** What the model saw, in a sentence. */
	why: string;
	at: string;
	/** `paused` after a person paused the print from it. */
	state: "open" | "paused";
};

/** `GET /api/notifications`. `watching` is the print watcher's setting; it only looks while `connected` to an AI that can. */
export type NotificationSettings = { publicKey: string; watching: boolean; connected: boolean };

/** `GET /api/health`. An address that answers anything else is the web app without a studio behind it. */
export type Health = { signedIn: boolean; dictation?: "cohere" };

/** One AI provider's connection state. Never contains secrets. */
export type ProviderStatus = {
	id: string;
	name: string;
	auth: "oauth" | "api-key" | "cli";
	connected: boolean;
	/** The ChatGPT account Brozzle is registered with. It stays after signing out, for signing in again. */
	email?: string;
	/** Signed in through Codex's app, from before Brozzle registered as its own. It works until the person signs in again. */
	legacy?: boolean;
	/** Set while a sign-in waits for the person to allow it at this address. */
	link?: string;
	/** The page at `link` shows this code too. Allowing it there is all, so nothing comes back to paste. */
	code?: string;
	/**
	 * Why the last sign-in failed or what to know about it. `free` is an account whose plan doesn't have the models used
	 * here, `declined` a sign-in that didn't allow Brozzle to use the plan, `other-account` a sign-in with another account
	 * than the one Brozzle is registered with, and `unrevoked` a sign-out that ChatGPT didn't confirm.
	 */
	error?: "expired" | "failed" | "free" | "declined" | "other-account" | "unrevoked";
	/** For API-key providers: where requests go, and the host's configured model if there is one. */
	api?: { baseUrl: string; modelId?: string };
	/** Epoch ms until which requests skip this provider because it ran out of tokens and fell back. */
	limitedUntil?: number;
};

/**
 * `POST /api/claude-code`. The page at `url` ends with a one-time code to paste. The one at `here` returns to the studio by
 * itself, for a browser on the studio's own computer. Only the browser that started a sign-in gets its links.
 */
export type ClaudeSetup = (
	| { step: "missing" }
	| { step: "installing"; percent: number }
	/** `ready` is signed in to Claude, which connects only when asked to. */
	| { step: "manual" | "sign-in" | "ready" | "connected" }
	| { step: "open"; id: string; url: string; here?: string }
) & { error?: string };

/** Studio AI access across all configured providers. */
export type Account = {
	/** True while at least one provider is connected. */
	signedIn: boolean;
	providers: ProviderStatus[];
};

/** The way to the printers, which the studio works by itself over the local network. `step` is the first thing that has to be fixed. */
export type Connection = {
	step: "checking" | "unconfigured" | "unreachable" | "ready";
	/** What is wrong with that step, in a sentence to show. */
	problem?: string;
	printers: Printer[];
	/** Whether files for the printer can be sliced. Null when it isn't known. */
	slicer: boolean | null;
};
export type Printer = {
	id: number;
	name: string;
	model: string | null;
	state: "ready" | "busy" | "offline";
	/** Reported nozzle diameter in mm and number of loaded AMS spools, when known. */
	nozzle?: string;
	amsSpools?: number;
	/** The print a busy printer is on, as far as it says. `name` is its file or job name, when the printer gives one. */
	job?: { name: string | null; paused: boolean; progress: number | null; minutesLeft: number | null };
	/** Why it can't print, in a sentence to show. */
	problem?: string;
};
export type Chat = {
	id: string;
	/** The name given by the person or the studio. */
	title: string;
	/** When the last message was sent, in epoch milliseconds. */
	at: number;
	busy: boolean;
	/** Hidden from the list until the person brings it back or writes in it again. It goes on working. */
	archived: boolean;
	/** The model and effort picked in this chat, when they differ from the defaults. */
	agent?: AgentPick;
};

/** How long a model reasons before it answers, in pi-ai's words. "off" is none. */
export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type AgentPick = { provider?: string; model?: string; effort?: Effort };
export type ResolvedAgentPick = { provider: string; model: string; effort: Effort };
/** A model a connected provider offers, with the efforts it takes, lowest first. */
export type AgentModel = {
	provider: string;
	providerName: string;
	id: string;
	name: string;
	efforts: Effort[];
	textOnly?: boolean;
	recommendation?: { rank: number; caption: string };
};
/** What a provider's models can do besides running chats, which all of them do. */
export type ProviderSupport = {
	/** Take over from a model that ran out of tokens. */
	fallback: boolean;
	/** Check the print watcher's camera pictures. */
	watching: boolean;
	/** Search the web with the provider's own tool. */
	webSearch: boolean;
};
/**
 * What the connected providers offer, and what chats start with: as saved in Settings, and as they were
 * before anyone chose. A chat's own pick goes over `chat`, and `fallback` is used if a model runs out of tokens.
 */
export type AgentChoices = {
	models: AgentModel[];
	providers: { id: string; name: string; supports: ProviderSupport }[];
	chat: ResolvedAgentPick;
	fallback: ResolvedAgentPick | null;
	builtIn: ResolvedAgentPick;
};
/** What Settings or a chat changes. "" goes back to the default. */
export type AgentChange = { provider?: string; model?: string; effort?: Effort | "" };

export type DimensionRequest = {
	task: string;
	title: string;
	/** Sizes of the things the part must fit, each named after its object. */
	fields: { object: string; label: string; suggested?: number; size?: string }[];
	/** The bought part of a project that is measured. It keeps the answers. */
	part?: { project: string; id: string };
	/** Opens on measuring from a photo. */
	photo?: boolean;
};

/** What a paused tool of the agent asks the person to do in the chat, named after the tool. `task` is where the answer goes. */
export type Ask =
	| ({ tool: "ask_dimensions" } & DimensionRequest)
	| { tool: "ask_markup"; task: string; design: string; version: number; request: string }
	/** `project` is the existing project to add to, or empty for a new one named `name`. */
	| { tool: "offer_project"; task: string; name: string; project: string; contents: string }
	/** The models the agent proposes. The person may swap them before the start. */
	| { tool: "offer_race"; task: string; title: string; racers: RacerPick[] };

/** A model that may race. `why` is what the agent says for it. */
export type RacerPick = { provider: string; model: string; name: string; providerName: string; why?: string };
/** A model in a race. It works in a hidden chat of its own, and its open design is that chat's. */
export type Racer = Omit<RacerPick, "why"> & {
	chat: string;
	state: "designing" | "done" | "stopped" | "failed";
	/** The newest version it saved. It can have one in any state. */
	saved?: SavedVersion & { size: number[] };
	/** What it says of its design. */
	said?: string;
	/** Why it has no design. */
	error?: string;
	/** Another model answered in its place, such as the fallback once its own ran out of tokens. */
	ranOn?: string;
	/** In epoch milliseconds. */
	endedAt?: number;
};
/** Models that design the same thing at once, each for itself. `picked` is the place in `racers` of the one the person goes on with. */
export type Race = { id: string; chat: string; title: string; startedAt: number; endedAt?: number; picked?: number; racers: Racer[] };
export type RaceView = Omit<Race, "racers"> & { racers: (Racer & { draft: Draft | null })[] };

export type MessageReference = { kind: "chat" | "design" | "project"; id: string; version?: number; name: string };

export type ChatUpdate = {
	ask?: Ask;
	/** Entries that are new on this connection, oldest first. The first update has the whole history. */
	entries: ChatEntry[];
	/** The answer being written now. Replaced by an entry when it is complete. */
	draft: AssistantPart[];
	busy: boolean;
	/** The agent changes the open design, and hasn't saved it yet. */
	modeling?: boolean;
	/** Why the last run ended without an answer. */
	failure?: string;
	/** Messages sent while the agent was busy, not read yet. */
	queued: { text: string; files: string[]; references?: MessageReference[] }[];
};

export type Visual =
	| {
			kind: "project";
			id: string;
			revision: number;
			name: string;
			/** The bought part whose sizes were saved. */
			part?: { id: string; name: string };
			assembly?: { pin: string; version: number; review: number; unknown: number };
	  }
	| { kind: "race"; id: string }
	| { kind: "checks"; design: string; version: number }
	| { kind: "fit"; design: string; version: number; id: string }
	| { kind: "instructions"; design: string; version: number; id: string }
	| { kind: "scene"; design: string; version: number; id: string };

/** Pictures are URLs relative to the page. */
export type ChatEntry =
	| { id: string; type: "user"; text: string; files: string[]; pictures: string[]; references?: MessageReference[] }
	| { id: string; type: "assistant"; parts: AssistantPart[]; error?: string }
	/** The result of the `call` part with this id. `saved` is the newest version a design call made. */
	| {
			id: string;
			type: "result";
			callId: string;
			text: string;
			isError: boolean;
			pictures: string[];
			visual?: Visual;
			saved?: SavedVersion & { size: number[] };
	  }
	/** Something that happened without a message, such as a finished print. */
	| {
			id: string;
			type: "event";
			text: string;
			job?: string;
			/** The agent came back by itself, as it had planned. */ wake?: boolean;
			/** It is about a race between models. */ race?: boolean;
	  }
	/** The agent started with a clean memory from here. Only in chats from before there could be several. */
	| { id: string; type: "topic" };

export type AssistantPart = { type: "text"; text: string } | { type: "call"; id: string; name: string; args: unknown };

export type PrintOutcome = { result: "worked" | "change" | "failed"; note: string; inUse?: true };

/** An outcome the page explains in its own words, with what to do next. Its note says it to everyone else. */
export type PrintCode = "control-blocked" | "start-unconfirmed";

export type Print = {
	warnings?: string[];
	review?: string;
	agent?: string;
	chat: string;
	queueItemId: number;
	/** The local file and setup at approval, independent of the recent slicings list. */
	local?: {
		fileId: number;
		nozzle: string;
		material: string | null;
		mode?: Mode;
		fit?: { id: string; printerId: number; filament: string };
		source?: SavedVersion;
	};
	/** Only a confirmed end on the printer. A declined approval is also done, but never printed. */
	finished?: { at: string; state: "completed" | "failed"; outcome?: PrintOutcome };
	/** Read from the sliced file and the queue, never from the model. */
	facts: {
		file: string;
		printer: string;
		minutes: number | null;
		grams: number | null;
		filament: string;
		layer: string;
		plate: string;
		ignoresFilamentCheck: boolean;
		/** The spools it prints from, when they were chosen for the colors of the design. */
		spools?: SpoolUse[];
		colorCost?: ColorCost;
		/** Degrees about X, Y and Z, when the model was turned on the plate. */
		rotation?: [number, number, number];
		/** Pauses sliced into the file, with the minutes from the start of the print to each, and what each is for when that was said. */
		pauses?: { layer: number; minutes: number; reason?: string }[];
	};
	status: "awaiting_approval" | "starting" | "waiting" | "printing" | "done";
	/** The live camera of the printer it goes to, to look at the plate before approving, when the studio reads it. */
	camera?: string;
	note: string;
	code?: PrintCode;
	/** Percent. */
	progress: number | null;
};

/** Who vouches for a size: the person, his photo, or the maker's page, datasheet or 3D file. */
export type SizeSource = "you" | "photo" | "maker";

export type Face = "left" | "right" | "front" | "back" | "top" | "bottom";

/** A connector or button at the side of a bought part. In mm. */
export type Port = {
	name: string;
	face: Face;
	/** Its centre from the part's lower corner: along X, or along Y on the left and right. */
	across: number;
	/** Its centre above the underside. On the top and bottom, along Y. */
	up: number;
	width: number;
	height: number;
	/** How far it stands out over the outline. */
	out: number;
};

/** Where a bought part sits in the design: the lowest X, Y and Z it takes up there, in mm, once it is turned. */
export type Place = {
	x: number;
	y: number;
	z: number;
	/** The face of the part that points up. Its top, unless given. */
	up?: Face;
	/** Then turned by this many degrees, counterclockwise seen from above. */
	spin?: 90 | 180 | 270;
};

/** A bought part with its sizes as it lies flat, in mm, and where it sits. Hole centres are from its lower XY corner. */
export type Reference = Place & {
	/** Where the others of the same part sit. */
	also?: Place[];
	/** The design these places are in. `designOf` says which that is, also for a part without it. */
	design?: string;
	/** The narrower part under its rim, in the middle, that goes through a hole in the print: a key switch, a round button. */
	below?: { width: number; depth: number; height: number };
	/** Its size is known and its place in the design isn't yet. X, Y and Z then say nothing. */
	unplaced?: boolean;
	ports?: Port[];
	/** The sizes someone vouches for, by the names `sizesOf` gives them. The others are assumed. */
	checked?: { size: string; by: SizeSource }[];
	/** SHA-256 of the workspace’s normalized reference STL. */
	mesh?: string;
	width: number;
	depth: number;
	height: number;
	holes: { x: number; y: number; diameter: number }[];
	access?: { face: Face; distance: number };
};

export type PurchasedPart = {
	id: string;
	name: string;
	variant: string;
	quantity: number;
	owned: boolean;
	source: string;
	url: string;
	links?: string[];
	cost?: string;
	reference?: Reference;
};

/** A fact of the build that later chats need, such as a size and what it belongs to. `source` says where it came from. */
export type ProjectNote = { id: string; text: string; source: string };

/**
 * A design of a project. With `follows` it is always the version its design is on, which `version` then names when read
 * and which is ignored when saved. Without it, it stays at `version`.
 */
export type ProjectDesign = { design: string; version: number; follows?: boolean; fit?: string; requirement: string };

/** GET /api/projects returns the latest edit first. POST with empty id and revision 0 creates a project. */
export type Project = {
	id: string;
	revision: number;
	name: string;
	/** What is built and for whom, in a sentence or two. Saving without it keeps the one there is. */
	brief?: string;
	chats: string[];
	designs: ProjectDesign[];
	parts: PurchasedPart[];
	/** Oldest first. Saving without them keeps the ones there are. */
	notes?: ProjectNote[];
};

/** POST /api/designs/place moves a design to a project, or puts a copy of it there. An empty `project` makes one named after the design. */
export type Placement = { design: string; project: string; copy?: boolean };

/** GET /api/projects/deleted, last deleted first: a project with what was in it, or one design. POST /api/projects/restore with its id brings it back. */
export type Deleted = {
	id: string;
	name: string;
	/** Only this design was deleted, not its project. */
	design?: string;
	designs: number;
	/** When it is gone for good. */
	until: string;
};

/** A saved version, or with `plate` the one plate of it with that number. */
export type DesignRef = { id: string; version: number; plate?: number };

/** `GET /api/designs`, newest first. */
export type Design = {
	fits?: FitTest[];
	/** Newest first. */
	instructions?: Instructions[];
	/** Newest first. */
	scenes?: Scene[];
	/** Folder name; stable. */
	id: string;
	name: string;
	kind: DesignKind;
	/** Newest first. Never empty. */
	versions: DesignVersion[];
	/** The version the person is on, and the end of the line that back and forward follow. `src/history.ts` reads both. */
	current?: number;
	tip?: number;
};

export type MotionTargets = {
	spaces?: { name: string; at: number[]; size: number[] }[];
	motions?: (
		| { body: string; against: string[]; kind: "hinge"; pivot: number[]; axis: "x" | "y" | "z"; degrees: number }
		| { body: string; against: string[]; kind: "slide"; by: number[] }
	)[];
};

/** CAD dimensions in mm, before slicing. Hole centres refer to the XY plane of the saved model. */
export type DesignTargets = MotionTargets &
	MechanicalTargets &
	ToolpathTargets & {
		/** Slicer setup for the private check before a save. */
		trial?: { printer: string; filament: string; mode: Mode; supports?: boolean };
		/** Minimum wall and nozzle diameter, in mm. */
		wall?: number;
		nozzle?: number;
		/** Fixed named dimensions and dimensions that follow a pinned or main version of another design. */
		lengths?: { name: string; value: number }[];
		matches?: ({ design: string; version?: number } & ({ name: string; parameter: string; offset?: number } | { body: string; source_body: string }))[];
		/** Require a clear, support-free orientation in the modeled pose. */
		support_free?: boolean;
		x?: number;
		y?: number;
		z?: number;
		holes?: { body: string; x: number; y: number; diameter: number }[];
		tolerance?: number;
		/** The targets the person gave, by field or by the name of an item. The rest are the agent's own. Missing on old versions. */
		stated?: string[];
	};

export type Verification = {
	mechanicalParameters?: DesignVersion["parameters"];
	targets?: DesignTargets;
	engine: string;
	checks: {
		kind:
			| "visual"
			| "toolpath"
			| "mechanics"
			| "thickness"
			| "overhang"
			| "interference"
			| "dimensions"
			| "holes"
			| "motion"
			| "clearance"
			| "stability"
			| "warping"
			| "floating"
			| "length"
			| "assembly"
			| "match";
		status: "pass" | "warning" | "unknown";
		detail: string;
		/** It was asked for, and the version was saved without it after several tries. */
		unmet?: true;
		body?: string;
		face?: number;
		point?: [number, number, number];
	}[];
};

export type FitRequest = { design: string; version: number; parameter: string; widths: number[] } & (
	{ sample?: undefined; height: number; wall: number } | { sample: { at: number[]; size: number[]; body?: string }; height?: never; wall?: never }
);
/** A finished print of these exact samples. All settings come from the studio, never the form. */
export type FitEvidence = {
	job: string;
	at: string;
	printerId: number;
	printer: string;
	material: string;
	nozzle: string;
	layer: string;
	plate: string;
	filament: string;
	rotation: [number, number, number];
};
export type FitChoice = "A" | "B" | "C" | "narrow" | "wide" | "short" | "other";
export type FitTest = FitRequest & {
	sampleKey?: string;
	jobs?: FitEvidence[];
	/** What goes into the opening, as the person calls it. Older tests have none. */
	label?: string;
	id: string;
	original: number;
	createdAt: string;
	result?: { choice: FitChoice; at: string; version?: number; printer?: string; material?: string; evidence?: FitEvidence };
};

/** The side a part comes from as it is put on: top is +Z, right +X and back +Y. */
export type Side = "top" | "bottom" | "left" | "right" | "front" | "back";

/**
 * How to put a saved version together. The agent chooses the order, the sides, the words and what a step needs that
 * isn't printed; CAD gives the shapes.
 */
export type Instructions = {
	id: string;
	design: string;
	version: number;
	title: string;
	createdAt: string;
	/** What it takes besides the printed parts: bought parts and tools, in the order the steps first use them. */
	needs?: { name: string; quantity: number; tool?: true }[];
	/**
	 * Each part where it sits when assembled: `api/instructions/<id>/<index>.stl`. A printed body, or with `need`, an
	 * index into `needs`, a bought part as a box of `size`.
	 */
	parts: ({ name: string; need?: number; size?: number[] } & Standing)[];
	/** Bought parts whose size in the project changed since, by name. */
	resized?: string[];
	steps: {
		title: string;
		text: string;
		/** Indexes into `parts`. */
		parts: number[];
		/** What the step takes of `needs`. */
		uses?: { need: number; count: number }[];
		/** Left out for parts that are set down where they are. */
		from?: Side;
		/** How far away the parts start, in mm, so that they begin clear of what is placed. */
		distance?: number;
		/** Something CAD found on the way in, in a sentence. */
		warning?: string;
	}[];
	/** Whether it went together, as the person said after the last step. */
	result?: { result: "worked" | "change"; note: string; at: string };
	/** A version saved later that these couldn't be made for again, and why. */
	stale?: { version: number; reason: string };
};

/** What a saved version looks like in use. The page draws it from the saved shapes. Places and sizes are in mm. */
export type Scene = {
	id: string;
	design: string;
	version: number;
	createdAt: string;
	setting: "table" | "wall";
	/** The everyday object drawn beside it at its real size. */
	beside: "battery" | "pencil" | "mug" | "switch";
	/** Degrees about X, then Y, then Z, from how it is printed to how it is used. */
	stands: [number, number, number];
	/** Each body where it sits in use, before `stands`: `api/scenes/<id>/<index>.stl`. `layers` is the way it was printed up. */
	printed: ({ name: string; color: string; layers: [number, number, number] } & Pick<DesignBody, "bands"> & Pick<Standing, "base">)[];
	/** What the user adds, not printed. `at` is the centre of the underside of each, before `stands`. */
	bought: {
		name: string;
		shape: "box" | "cylinder" | "keycap";
		size: [number, number, number];
		radius?: number;
		color: string;
		finish?: "plastic" | "paper" | "metal";
		at: [number, number, number][];
		turn?: [number, number, number];
		labels?: string[];
	}[];
	/** What CAD found wrong with where the bought parts sit, in sentences. */
	warnings: string[];
	/** Bought parts whose size in the project changed since, by name. */
	resized?: string[];
};

/** Where a design made by someone else comes from, kept with each of its versions. */
export type Credit = {
	site: "MakerWorld";
	/** The model's page. */
	url: string;
	title: string;
	creator: string;
	creatorUrl: string | null;
	license: string;
	/** The creator's print profile it came with, when one was made for the user's printer. Else only the shape was kept. */
	profile: { title: string; printer: string; settings: Record<string, string> } | null;
};

/** Where one plate of a design lies in it, seen from above: left, front, right and back in mm. */
export type PlateArea = { number: number; name: string; area: [number, number, number, number] };

/** One plate of a design that came from a file with several. It prints on its own. */
export type Plate = PlateArea & {
	size: DesignVersion["size"];
	picture: string | null;
	stl: string;
	verification?: Verification;
	/** The colors of its own mesh, when the design has some. */
	paint?: Paint[];
};

/** One body of a saved version, as CAD names it. */
export type DesignBody = {
	name: string;
	/** How many triangles it has in the version's STL, where the bodies follow each other in this order. */
	triangles: number;
	/** The same for the same mesh in the same place. */
	mesh: string;
	/** Its volume, its area, and its centre of mass from `at`: the same for the same shape somewhere else. */
	measures: number[];
	/** The lowest corner of its box, in mm. */
	at: [number, number, number];
	/** #rrggbb, when it was given one. */
	color?: string;
	/** Its colors from the bottom up when it has several. They don't overlap, and what lies between two has none. */
	bands?: Band[];
};

/** A color from one height to another, in mm in the design. Without one of them it goes on to that end of the body. */
export type Band = { color: string; from?: number; to?: number };

/** The colors of a run of triangles in a mesh. The runs follow each other. */
export type Paint = Pick<DesignBody, "triangles" | "color" | "bands"> & Standing;
/** Where the design's up points after a body was turned, and the height in the design that is at the origin then. */
export type Standing = { up?: [number, number, number]; base?: number };

export type DesignVersion = {
	/** What it is made of. Empty when its mesh can't be told apart by body, and left out until an older version was looked through. */
	bodies?: DesignBody[];
	/** The colors of its mesh, when some were chosen. */
	paint?: Paint[];
	/** The plates it prints on, when there are several. The mesh has them as far apart as in the file; the pictures and 3D views show them close together. */
	plates?: Plate[];
	/** Agent that saved this version, when recorded. */
	author?: string;
	credit?: Credit;
	verification?: Verification;
	parameters?: { name: string; value: number }[];
	number: number;
	/** The version it was made from. Older ones don't say, and came from the one before. */
	from?: number;
	/** The chat it was made in, or that the version it was made from belongs to. Null when nobody knows. */
	chat?: string | null;
	/** What changed, in a sentence. */
	note: string;
	createdAt: string;
	/** Bounding box in mm. */
	size: [number, number, number];
	/** Screenshots from several sides, the main one first. */
	pictures: string[];
	/** Downloads. */
	stl: string;
	source: string;
	/** Always null. Versions from before named the STL in Bambuddy's library here; design_file puts one in the studio's library. */
	libraryFileId: number | null;
};

/** A value a person may change without opening CAD. */
export type Parameter = {
	name: string;
	/** What was typed, for example `2 * wall` or `40 mm`. */
	expression: string;
	/** In mm or degrees. Null when the expression is wrong. */
	value: number | null;
	unit: string;
	comment: string;
	error?: string;
};

export type Draft = {
	/** Changes with the shape. `api/draft/<chat>/<revision>/model.stl` and `model.json` are this one. */
	revision: number;
	/** How many shapes show the way here, the last being this one: `api/draft/<chat>/<revision>/step-<n>.stl`, from 1. */
	steps?: number;
	name: string;
	/** The version it was opened from or last saved as. `newest` was the newest one then. */
	base: { id: string; version: number; newest?: number } | null;
	/** Whether it differs from `base`. Left out in drafts from before this was kept. */
	unsaved?: boolean;
	bodies: number;
	/** What it is made of, when that is more than one body or has colors. */
	parts?: DesignBody[];
	/** Where the plates of a design with several lie in it. */
	plates?: PlateArea[];
	parameters: Parameter[];
	undo: number;
	/** Steps the person went back through, which forward does again. */
	redo: number;
	/** Steps that failed to build. */
	problems: string[];
};

export type Mode = "prototype" | "standard" | "production";

/** Which loaded spool prints a color of the design. `design` is null for what has no color of its own, and `color` is the spool's. */
export type SpoolUse = { design: string | null; tray: number; name: string; color: string | null };
/** What the color changes of a print take on top of the same print in one filament. */
export type ColorCost = { minutes: number; grams: number };

export type DirectPrinter = {
	id: number;
	name: string;
	profile: string;
	trays: { id: number; name: string; type: string | null; color: string | null }[];
	filaments: FilamentPreset[];
};

/** A filament preset of the slicer, or one `added` from a manufacturer's file. `label` is its name without the printer. */
export type FilamentPreset = { name: string; label: string; type: string; vendor: string; added?: boolean; default?: boolean };
/** `GET /api/filaments`: the added ones, with the printer profiles each is for. */
export type AddedFilament = FilamentPreset & { printers: string[] };

export type Slice = {
	warnings?: string[];
	fit?: string;
	direct?: { title: string; printer: number; name: string; material: string; warnings: string[]; queueItemId?: number };
	agent?: string;
	id: string;
	chat: string;
	file: string;
	design: DesignRef | null;
	mode: Mode;
	/** The printer profile it fits. The printer itself is chosen when it is queued. */
	profile: string;
	filament: string;
	status: "slicing" | "done" | "failed";
	stage: string | null;
	/** The spools chosen for the colors of the design. Without them it is one filament. */
	spools?: SpoolUse[];
	colorCost?: ColorCost;
	/** Percent. */
	progress: number | null;
	minutes: number | null;
	grams: number | null;
	/** The print-ready file. Its G-code is at `api/gcode/<id>`. */
	libraryFileId: number | null;
	error?: string;
	at: string;
};

/** `GET /api/board`, from the print queue and its history. Designs that never reached it come from `/api/designs`. */
export type Board = {
	planned: BoardItem[];
	printing: BoardItem[];
	/** Newest first. */
	done: BoardItem[];
};

/** The settings of a sliced file. A file from before the mode was kept has none. */
export type Sliced = { mode?: Mode; filament: string; profile?: string };

export type BoardItem = {
	/** Queue item, record, or the printer of a print it didn't get from here, for example `queue-12`, `record-3` or `printer-1`. */
	id: string;
	/** The library file this job uses, when the studio still has it. */
	fileId?: number;
	/** How that file was sliced. It stays when the slicing has left the recent list. */
	sliced?: Sliced;
	title: string;
	printer: string | null;
	state: "held" | "queued" | "printing" | "completed" | "failed" | "cancelled" | "skipped" | "unknown";
	/** Why it waits or failed. */
	note: string | null;
	code?: PrintCode;
	minutes: number | null;
	grams: number | null;
	filament: string | null;
	/** `#RRGGBB` of the spool, when the printer said it. */
	color?: string | null;
	progress: number | null;
	/** Set while the printer has paused the print: by itself, with an error, or at a pause that was planned. */
	halted?: "paused" | "error" | "planned";
	/** The printer a print is on, for Resume at a planned pause. */
	printerId?: number;
	/**
	 * Planned pauses still ahead in a print that runs, with when the printer gets there, as far as known, and what each is
	 * for when that was said. Those with an id were scheduled while it ran, and can be cancelled; the others are sliced
	 * into the file.
	 */
	pauses?: { layer: number; at: string | null; id?: number; reason?: string }[];
	picture: string | null;
	/** The live camera of the printer it is on, for a print that runs on one whose camera the studio reads. */
	camera?: string;
	/** When it was queued, or when it ended. */
	at: string;
	/** Set when the file came from a design here. */
	design: DesignRef | null;
	/** A print in the studio's history of its own printers. `picture` is then the camera's photo at its end, when there is one. */
	record?: {
		id: number;
		startedAt: string;
		/** Started in Bambu Studio, Handy or on the printer, not from here. */
		outside: boolean;
		/** The studio has the sliced file, so it can queue it again for an approval. */
		canReprint: boolean;
		/** The owner's, for a print that the chats' print jobs don't hold. */
		outcome: PrintOutcome | null;
	};
};

/** `GET /engines/index.json`: the programs the browser can run, by id. Each is served from `/engines/<id>/`. */
export type Engines = Partial<Record<"solidcraft" | "slicer" | "cad" | "speech", Engine>>;

export type Engine = {
	name: string;
	version: string;
	/** An SPDX expression. */
	license: string;
	/** Where its source code is. */
	source: string;
	/** The file to load, in its folder. */
	entry: string;
};

/**
 * Posts answer 200 with `{}` unless said otherwise, or an error status with `{ error: string }` to show the user. These
 * are the chat and design posts; `post` in workspace.ts serves the rest.
 *
 * - `POST /api/messages`: multipart form with `id` (a UUID made once per message, kept when retrying), `text`, any
 *   number of `files` (STL, STEP, 3MF or images, 100 MB in all; text, Markdown, CSV or JSON, 64 KB in all) and `chat`.
 *   Each `reference` is chat:id, project:id or design:id:version (up to six). Without a chat it starts one. Answers `MessageAnswer`.
 * - `POST /api/decisions`: `DecisionRequest`.
 * - `POST /api/stop`: `StopRequest`. Stops the answer being written in a chat. Prints go on.
 * - `POST /api/chats/rename`: `RenameChatRequest`. Replaces the automatic title.
 * - `POST /api/chats/move`: `MoveChatRequest`. Moves the chat alone. A null project takes it out of all projects.
 * - `POST /api/chats/delete`: `DeleteChatRequest`. Removes an idle chat and its draft from the studio. Saved designs and prints stay.
 * - `POST /api/chats/archive`: `ArchiveRequest`. Hides a chat from the list or brings it back. Its messages and designs stay.
 * - `POST /api/sign-in`: starts a ChatGPT sign-in. Its link comes as an `account` event.
 * - `POST /api/sign-in/finish`: `{ address }`, the one ChatGPT sent the browser to. Only needed on another computer than the studio's.
 * - `POST /api/connection`: checks the way to the printer again. The answer comes as a `connection` event.
 * - `POST /api/draft`: `DraftRequest`. Refused while the agent works in that chat, and when the draft has changed since.
 * - `POST /api/designs`: `SaveRequest`, answers `SavedVersion`.
 * - `POST /api/cad`: `RebuildRequest`, answers `Rebuilt`. Changes nothing here.
 */
export type DecisionRequest = { job: string; allow: boolean };
export type StopRequest = { chat: string };
export type RenameChatRequest = { chat: string; title: string };
export type MoveChatRequest = { chat: string; project: string | null };
export type DeleteChatRequest = { chat: string };
export type ArchiveRequest = { chat: string; archived: boolean };
export type MessageAnswer = { chat: string };
export type DraftRequest = { chat: string; revision: number } & ({ parameters: Record<string, string> } | { step: "back" | "forward" });
/** `POST /api/designs/go`: makes a version the one the design is on, or the one before or after it. Answers `SavedVersion`. */
export type GoRequest = { design: string; to: number | "back" | "forward" };

/** A version made in the browser. */
export type SaveRequest = {
	/** A UUID made once per save, kept when retrying. */
	request: string;
	/** The design to add a version to. Null makes a new one. */
	design: string | null;
	/** The version it was made from. */
	base: number | null;
	/** The newest version when that was opened, by default `base`. 409 when there is a newer one, unless `anyway`. */
	newest?: number;
	anyway?: boolean;
	name: string;
	kind: Design["kind"];
	note: string;
	/** SolidCraft's design JSON. */
	source: object;
	/** Default: those of the version before. */
	plates?: PlateArea[];
};
/** `plate` is the number of one of its plates, when it has several. */
export type SavedVersion = { design: string; version: number; plate?: number };

/** Opens a design with the CAD program here, for a browser without one. Keep one of `source` and `file`. */
export type RebuildRequest = { source?: object; file?: { name: string; base64: string }; parameters: Record<string, string> };
export type Rebuilt = { source: object; stl: string; parameters: Parameter[]; problems: string[]; paint?: Paint[] };
