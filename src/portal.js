// Login, shared links and print reviews run as standalone pages. Settings mounts one panel at a time.
export async function renderPortal(root, path, changed) {
	const $ = (selector) => root.querySelector(selector);
	const view = $("#view");
	const query = new URLSearchParams(location.search);
	const escape = (value) =>
		String(value ?? "")
			.replaceAll("&", "&amp;")
			.replaceAll("<", "&lt;")
			.replaceAll(">", "&gt;")
			.replaceAll('"', "&quot;");
	const date = (value) => new Date(value).toLocaleString();
	const notice = (text) => ($("#notice").textContent = text);
	async function request(url, data) {
		const res = await fetch(url, data ? { method: "POST", body: JSON.stringify(data), headers: { "content-type": "application/json" } } : {});
		const result = await res.json();
		if (!res.ok) throw Error(result.error || "Something went wrong. Try again.");
		return result;
	}
	const field = (name, label, type = "text", attrs = "") => `<label>${label}<input required type="${type}" name="${name}" ${attrs}></label>`;
	const submit = (label) => `<button class="primary">${label}</button>`;
	const action = (id, label, value = "") => `<button type="button" data-do="${id}" data-id="${escape(value)}">${label}</button>`;
	const form = (id, fields, label) => `<form id="${id}">${fields}${submit(label)}</form>`;
	const link = (href, label) => `<a class="button" href="${escape(href)}">${escape(label)}</a>`;
	const period =
		'<label>Expires<select name="days"><option value="30">In 30 days</option><option value="1">In 24 hours</option><option value="90">In 90 days</option><option value="0">Never</option></select></label>';
	const next = query.get("next") || "/";
	const target = next.startsWith("/") && new URL(next, location.origin).origin === location.origin ? next : "/";
	const password = field("password", "New password · 12 characters minimum", "password", 'minlength="12" autocomplete="new-password"');
	let me;
	let secret;
	const codeField = (label) => field("code", label, "text", 'autocomplete="one-time-code" autocapitalize="none" spellcheck="false"');
	function login(mode, requested = false) {
		$("main").className = "compact";
		const email = field("email", "Email", "email", 'autocomplete="username"');
		const back = action("login", "Back to sign in");
		const recovery = action(me.mail ? "forgot" : "reset", "Forgot password?");
		const show = (title, hint, fields, label, actions = back) => {
			view.innerHTML = `<section><h1>${title}</h1><p>${hint}</p>
			${form(mode, fields, label)}<div class="actions">${actions}</div></section>`;
		};
		if (mode === "login" && !me.passwords) {
			view.innerHTML = `<section><h1>Connect this browser</h1><p>In Brozzle on your Mac, ${["127.0.0.1", "localhost"].includes(location.hostname)
				? "choose <strong>Studio → Open Page in Browser</strong>"
				: "choose <strong>Connect a device</strong>. Scan the code with a phone, or copy the link for another computer"}.</p></section>`;
		} else if (mode === "forgot") {
			const previous = $('[name="email"]')?.value;
			show("Forgot password?", "Enter your studio email to request a recovery code.", email, "Send recovery code", action("reset", "I have a code") + " " + back);
			if (previous) $('[name="email"]').value = previous;
		} else if (mode === "reset") {
			const hint = requested
				? "If you verified this email in Brozzle, check your inbox for a code. Otherwise, ask your studio host for one."
				: me.mail ? "Enter the code from your email or studio host." : "Ask your studio host for a single-use recovery code.";
			show("Reset password", hint, codeField("Recovery code") + password, "Save password", me.mail ? action("forgot", "Request a code") + " " + back : back);
		} else if (mode === "signup") {
			show("Create your studio", me.mail ? "We’ll email you a code. Enter it in Settings to enable password recovery." : "Create your private workspace. You can connect AI and a printer next.",
				field("name", "Name") + email + password + (me.open ? "" : field("code", "Invitation code")), "Create account");
		} else {
			show("Welcome back", "Sign in to your private Brozzle workspace.",
				email + field("password", "Password", "password", 'autocomplete="current-password"'), "Sign in", action("signup", "Create account") + " " + recovery);
		}
	}
	function conversationModel({ models, defaultModel, model, designerModel, defaultDesignerModel, usingToken, apiModel }, saved = false) {
		const choose = (name, chosen, fallback) => {
			const label = models.find(m => m.id === fallback)?.name ?? fallback;
			const options = models.filter(m => m.id !== fallback).map(m =>
				`<option value="${escape(m.id)}" ${chosen === m.id ? "selected" : ""}>${escape(m.name)}</option>`
			).join("");
			return `<select name="${name}"><option value="">${escape(label)} (default)</option>${options}</select>`;
		};
		return `<form id="chat-model">
			<div class="row"><h2>Models</h2>${submit("Save")}</div>
			<label>Conversation${choose("model", model, defaultModel)}</label>
			<label>Design${choose("designerModel", designerModel, defaultDesignerModel)}</label>
			<p class="meta" role="status">${saved ? "Saved. " : ""}${usingToken ? `Your API token uses ${escape(apiModel)} for both. These choices apply when you connect ChatGPT.` : "With your ChatGPT subscription. The conversation model applies to new and existing chats, the design model to the next part the designer starts."}</p>
		</form>`;
	}

	const device = (agent = "") => {
		const named = (names) => Object.entries(names).find(([, mark]) => mark.test(agent))?.[0];
		const app = named({ "Brozzle app": /Electron\//, Edge: /Edg/, Firefox: /Firefox|FxiOS/, Chrome: /Chrome|CriOS/, Safari: /Safari/ });
		const on = named({ iPhone: /iPhone/, iPad: /iPad/, Android: /Android/, Mac: /Macintosh/, Windows: /Windows/, Linux: /Linux/ });
		return [app ?? "Browser", on].filter(Boolean).join(" · ");
	};

	const outside = (href, label) => `<a class="button primary" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
	const blocked = {
		missing: ["Install Tailscale on this computer and on the other device. Sign in to both with the same account.", outside("https://tailscale.com/download", "Get Tailscale")],
		"signed-out": ["Tailscale isn’t connected on this computer. Open it and sign in.", ""],
		"no-https": ["Turn on HTTPS certificates in Tailscale’s DNS settings.", outside("https://login.tailscale.com/admin/dns", "Open DNS settings")],
	};
	/** How other devices reach this studio, as it last said. */
	let reach = {};
	/** Connect a device shows the code at once. The devices page waits for the button. */
	let wanted = path === "/connect";
	const heading = "<h2>Connect a device</h2>";
	function connect({ address, tailscale }) {
		const problem = blocked[tailscale];
		if (!address && !tailscale)
			return wanted ? `<section id="connect">${heading}<p>This studio has no address for other devices yet.</p><div class="actions">${action("devices", "Check again")}</div></section>` : "";
		const body = problem
			? `<p>${problem[0]}</p><div class="actions">${problem[1]} ${action("devices", "Check again")}</div>`
			: address
				? `<p>${tailscale ? "The other device needs Tailscale too. Keep this computer awake and Brozzle running." : "Sign in a phone or another computer with a code, without a password."}</p>
				<div class="actions">${submit("Show QR code").replace("<button", '<button type="button" data-do="new-code"')} ${tailscale ? action("phone-off", "Turn off") : ""}</div>`
				: `<p>Open this studio on your phone or another computer, at home or away. Only devices in your Tailscale network can reach it.</p>
				<div class="actions">${submit("Turn on").replace("<button", '<button type="button" data-do="phone-on"')}</div>`;
		return `<section id="connect">${heading}${body}</section>`;
	}
	async function showCode() {
		wanted = false;
		const { link, qr } = await request("/access/new-code", {});
		const before = new Set((await request("/settings")).sessions.map(({ id }) => id));
		$("#connect").innerHTML = `${heading}<div class="login-code"><div class="qr" role="img" aria-label="QR code that opens Brozzle on another device">${qr}</div>
			<div><p>Scan this with a phone’s camera, or copy the link and open it in a browser on another computer. It signs in one device and works for 10 minutes.</p>
			<p>${reach.tailscale ? "The other device needs Tailscale too, signed in to the same account. " : ""}On a phone, add Brozzle to the home screen from the Share menu afterwards, and it opens like an app.</p>
			<div class="actions">${action("copy", "Copy link", "login-link")} ${action("devices", "Done")}</div></div></div><span id="login-link" hidden>${escape(link)}</span>`;
		const shown = $("#connect .qr");
		const until = Date.now() + 10 * 60000;
		const watch = async () => {
			if (!shown.isConnected) return;
			const { sessions } = await request("/settings").catch(() => ({ sessions: [] }));
			if (!shown.isConnected) return;
			const added = sessions.find(({ id }) => !before.has(id));
			if (!added && Date.now() < until) return setTimeout(watch, 2000);
			await devices();
			if (added) notice("Connected · " + device(added.userAgent));
		};
		setTimeout(watch, 2000);
	}

	function account() {
		view.innerHTML = `${me.password ? `<h2>${escape(me.name)}</h2><p>${escape(me.email)}${me.mail && me.verified ? ' <small>· Verified</small>' : ""}</p>`
			: `<p>This studio has no password. Phones and other computers sign in with a code from <a href="/devices">Devices</a>.</p>`}
		${me.password && me.mail && !me.verified ? `<section id="verification"><h2>Verify your email</h2>
		<p>Verify your address to recover your password by email.</p>
		${form("verify", codeField("Verification code"), "Verify email")}
		<div class="actions">${action("send-verification", "Send verification code")}<span role="status" class="meta"></span></div></section>` : ""}
		${me.password ? `<section><h2>Change password</h2>${form("password", field("current", "Current password", "password") + password, "Change password")}</section>` : ""}`;
	}
	async function devices() {
		const { sessions } = await request("/settings");
		view.innerHTML = `<section id="connect">${heading}<p class="meta" role="status">Checking…</p></section>
		<section><h2>Devices</h2>${sessions.map((s) => `<div class="row"><span><strong>${escape(device(s.userAgent))}</strong>${s.current ? " · This device" : ""}<br><small>${date(s.createdAt)}</small></span>${s.current ? (me.app ? "" : action("logout", "Sign out")) : action("revoke", "Sign out", s.id)}</div>`).join("")}</section>`;
		// Tailscale can be slow to answer, and the rest of the page doesn't need it.
		const section = $("#connect");
		request("/phone").catch(() => ({})).then((found) => {
			if (!section.isConnected) return;
			reach = found;
			section.outerHTML = connect(found);
			// Whoever chose Connect a device wants the code, so nothing is left to press. What Tailscale lacks is said instead.
			const first = wanted && !blocked[found.tailscale] && (found.address ? "new-code" : found.tailscale && "phone-on");
			if (first) void perform(first, {});
		});
	}
	const memoryIcons = {
		add: "M5 12h14M12 5v14",
		edit: "M4 20l5-1L20 8l-4-4L5 15zM13 7l4 4",
		delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
	};
	// An icon alone, or with its label when the button stands on its own.
	function memoryButton(name, label, id = "", labeled = false) {
		return `<button type="button" class="${labeled ? "labeled" : "memory-button"} ${name === "add" ? "primary" : ""}" data-do="memory-${name}" data-id="${escape(id)}"
			${labeled ? "" : `aria-label="${label}" title="${label}"`}><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
			stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${memoryIcons[name]}"/></svg>${labeled ? label : ""}</button>`;
	}

	let memoryState;
	function memories(state, editing) {
		memoryState = state;
		const { enabled, memories: items } = state;
		const editor = (item) => `<form id="memory-save">
			<input type="hidden" name="id" value="${escape(item?.id)}">
			<label>${item ? "Edit memory" : "New memory"}
			<textarea name="text" required maxlength="240" rows="3" placeholder="I usually print in PETG with a 0.4 mm nozzle.">${escape(item?.text)}</textarea></label>
			<div class="memory-actions">${action("memory-cancel", "Cancel")}${submit("Save memory")}</div></form>`;
		view.innerHTML = `
		<div class="memory-mode">
			<div><strong>Use memories</strong><p class="meta">${enabled ? "Brozzle can save preferences from chat and send them to your AI provider for future designs." : "Learning and recall are paused. Your saved memories stay here."}</p></div>
			<button class="switch" type="button" role="switch" aria-label="Use memories" aria-checked="${enabled}" data-do="memory-toggle"></button>
		</div>
		<section class="memories"><div class="memory-heading"><h2>Saved memories <small>${items.length} / 24</small></h2>
		${editing === undefined && items.length && items.length < 24 ? memoryButton("add", "Add memory") : ""}</div>
		${editing === "" ? editor() : ""}
		${items.map(item => editing === item.id ? editor(item) :
			`<div class="memory-item"><span>${escape(item.text)}</span>${editing === undefined ? memoryButton("edit", "Edit memory", item.id) + memoryButton("delete", "Delete memory", item.id) : ""}</div>`
		).join("")}
		${!items.length && editing === undefined ? memoryButton("add", "Add first memory", "", true) : ""}
		</section>`;
		if (editing !== undefined) $("#memory-save textarea").focus();
	}

	async function changeMemory(action, data) {
		const { id, text } = data;
		if (action === "add") return memories(memoryState, "");
		if (action === "edit") return memories(memoryState, id);
		if (action === "cancel") return memories(memoryState);
		if (action === "delete" && !confirm("Delete this memory from your workspace?")) return;
		const change = action === "toggle" ? { action, enabled: !memoryState.enabled }
			: action === "delete" ? { action, id }
			: id ? { action: "edit", id, text } : { action: "add", text };
		const viewBefore = $("#memory-save");
		const updated = await request("/api/memories", change);
		if (action === "toggle" && viewBefore) {
			const draft = viewBefore.querySelector("textarea").value;
			memories(updated, viewBefore.elements.namedItem("id").value);
			$("#memory-save textarea").value = draft;
		} else memories(updated);
	}

	function keyAccess(key) {
		const permissions = key.permissions?.studio ?? [];
		return ["Design", permissions.includes("workspace") && "Projects, checks and remixes", permissions.includes("print") && "Print requests"].filter(Boolean).join(" · ");
	}

	async function agents() {
		secret = undefined;
		const { keys } = await request("/settings");
		view.innerHTML = `<p>Connect an external client like Codex or Claude Code over MCP. Built-in chat doesn’t need an agent key.</p>
		<section><h2>Connect an agent</h2>${form(
			"key",
			field("name", "Agent name", "text", 'placeholder="Codex · Laptop" maxlength="32"') +
				period +
				'<label><input name="workspace" type="checkbox"> Allow projects, assembly checks, fit tests and remixes</label>' +
				'<label><input name="print" type="checkbox" checked> Allow printer status and held jobs</label>',
			"Create key",
		)}</section>
		<div id="drafts"></div><section><h2>Agent keys</h2>${keys.length ? keys.map((k) => `<div class="row"><span><strong>${escape(k.name)}</strong><br>${keyAccess(k)}<br><small>${k.lastRequest ? "Last used " + date(k.lastRequest) : "Never used"} · ${k.expiresAt ? "Expires " + date(k.expiresAt) : "No expiry"}</small></span>${action("remove-key", "Revoke", k.id)}</div>`).join("") : "No agents connected yet."}</section>`;
		void previews($("#drafts"));
	}
	async function previews(panel, lastDrafts = "") {
		if (!panel.isConnected) return;
		try {
			const drafts = await request("/api/agent-drafts");
			const key = JSON.stringify(drafts);
			if (panel.isConnected && key !== lastDrafts) {
				lastDrafts = key;
				panel.innerHTML = drafts
					.map(
						(d) => `<section><small>${escape(d.agent)}</small><h2>${escape(d.name)}</h2>
					<img class="preview" alt="Current model" src="/api/draft/${d.id}/${d.revision}/preview.png">
					${d.base ? link("/designs/" + d.base.id + "?v=" + d.base.version, "See saved version") : "Work in progress"}</section>`,
					)
					.join("");
			}
		} catch {
			/* A restarting workspace may drop a poll. */
		}
		if (panel.isConnected) setTimeout(() => previews(panel, lastDrafts), 4000);
	}
	function instructions() {
		const url = location.origin + "/mcp";
		const config = {
			Codex: `codex mcp add brozzle --url ${url} --bearer-token-env-var BROZZLE_MCP_TOKEN`,
			"Claude Code": `claude mcp add --transport http brozzle ${url} --header "Authorization: Bearer $BROZZLE_MCP_TOKEN"`,
			OpenCode: JSON.stringify({ mcp: { brozzle: { type: "remote", url, headers: { Authorization: "Bearer {env:BROZZLE_MCP_TOKEN}" } } } }, null, 2),
			Cursor: JSON.stringify({ mcpServers: { brozzle: { url, headers: { Authorization: "Bearer ${env:BROZZLE_MCP_TOKEN}" } } } }, null, 2),
			"Other clients": `Streamable HTTP\n${url}\nAuthorization: Bearer <your key>`,
		};
		view.innerHTML = `<h1>Connect your agent</h1><section><h2>Save this key now</h2><p>You’ll only see it once. Set BROZZLE_MCP_TOKEN in your client environment. Keep it out of chat and source control.</p>
		<pre id="secret">${escape(secret)}</pre>${action("copy", "Copy key", "secret")} ${action("test", "Test connection")}
		</section><section><h2>Client setup</h2>${Object.entries(config)
			.map(
				([name, text], i) =>
					`<details ${i ? "" : "open"}><summary>${name}</summary><pre id="config${i}">${escape(text)}</pre>${action("copy", "Copy instructions", "config" + i)}</details>`,
			)
			.join("")}
		<p class="actions">${action("agents", "Done")}</p></section>`;
	}
	async function shared() {
		const url = "/shared/" + path.split("/")[2];
		const item = await request(url);
		const save = (base) => (me.workspace ? action("import", "Save a copy", base) : link("/login?next=" + path, "Sign in to save a copy"));
		const files = (base) => `<p class="actions"><a class="button" href="${base}/model.stl" download>STL</a> <a class="button" href="${base}/source.json" download="design.brozzle.json">Editable file</a></p>${save(base)}`;
		const size = (mm) => escape(mm.join(" × ")) + " mm";
		const card = (base, title, mm) => `<section><h2>${escape(title)}</h2><img class="preview" alt="Model preview" loading="lazy" src="${base}/iso.png"><p>${size(mm)}</p>${files(base)}</section>`;
		if (item.kind === "design") {
			view.innerHTML = `<section><small>SHARED DESIGN · ${item.versions.length} ${item.versions.length === 1 ? "VERSION" : "VERSIONS"}</small><h1>${escape(item.name)}</h1></section>
			${item.versions.map((v) => card(`${url}/${item.design}/${v.number}`, "v" + v.number, v.size)).join("")}`;
		} else if (item.kind === "project") {
			view.innerHTML = `<section><small>SHARED PROJECT</small><h1>${escape(item.name)}</h1></section>
			${item.designs.map((d) => card(`${url}/${d.design}/${d.version}`, `${d.name} · v${d.version}`, d.size)).join("")}
			<section><h2>Parts</h2>${item.parts.map((p) => `<div class="row"><span><strong>${escape(p.name)}</strong>${p.variant ? "<br>" + escape(p.variant) : ""}</span>${p.url ? `<a href="${escape(p.url)}" target="_blank" rel="noopener noreferrer nofollow">×${p.quantity}</a>` : "×" + p.quantity}</div>`).join("") || "No parts."}</section>`;
		} else {
			view.innerHTML = `<section><small>SHARED DESIGN · V${item.version}</small><h1>${escape(item.name)}</h1><img class="preview" alt="Model preview" src="${url}/iso.png">
			<p>${size(item.size)}</p>
			${item.parameters
				.filter((p) => !p.model)
				.map((p) => `<div class="row"><span>${escape(p.name)}</span>${escape(p.expression ?? p.value)}</div>`)
				.join("")}
			${files(url)}</section>`;
		}
	}
	async function print() {
		const job = path.split("/")[2];
		const card = await request("/api/prints/" + job);
		const f = card.facts;
		view.innerHTML = `<section><small>PRINT REQUEST · ${escape(card.agent || "Studio")}</small><h1>${escape(f.file)}</h1>
		${card.picture ? `<img class="preview" alt="Design preview" src="/${escape(card.picture)}">` : ""}
		${Object.entries({
			Printer: f.printer,
			Filament: f.filament,
			Plate: f.plate,
			Layer: f.layer,
			Time: f.minutes && f.minutes + " min",
			Material: f.grams && f.grams + " g",
		})
			.map(([k, v]) => `<div class="row"><strong>${k}</strong>${escape(v ?? "Unknown")}</div>`)
			.join("")}
		<p>${escape(card.note)} ${card.progress == null ? "" : card.progress + "%"}</p>
		${card.status === "awaiting_approval" ? `<p>Check that the plate is clear. ${f.ignoresFilamentCheck ? "Warning! The filament check is disabled." : ""}</p>${action("decline", "Decline", job)} <button class="primary" data-do="approve" data-id="${job}">Approve print</button>` : link("/prints", "Print history")}</section>`;
		if (!["done", "awaiting_approval"].includes(card.status)) setTimeout(() => print().catch((e) => notice(e.message)), 3000);
	}
	async function run(id, data) {
		if (id === "agents") return agents();
		if (id === "devices") return devices();
		if (id === "new-code") return showCode();
		if (id === "phone-on" || id === "phone-off") {
			await request("/access/phone", { on: id === "phone-on" });
			return id === "phone-on" ? showCode() : devices();
		}
		if (id === "chat-model") {
			$("#conversation").innerHTML = conversationModel(await request("/api/chat-model", { model: data.model, designerModel: data.designerModel }), true);
			return;
		}
		if (id.startsWith("memory-")) return changeMemory(id.slice(7), data);
		const value = data.id;
		if (["signup", "login", "reset", "forgot"].includes(id) && "id" in data) return login(id);
		if (id === "send-verification") {
			const status = $('#verification [role="status"]');
			status.textContent = "";
			await request("/access/send-verification", {});
			status.textContent = "Check your inbox for a new code.";
			$('#verification [name="code"]').focus();
			return;
		}
		if (id === "verify" || id === "reset") data.code = data.code.trim();
		if (id === "import") {
			const share = await request(value + "/source.json");
			const result = await request("/api/designs", {
				name: share.name,
				kind: share.kind,
				source: share.design,
				design: null,
				base: null,
				note: "Shared copy",
				request: crypto.randomUUID(),
			});
			return location.assign("/designs/" + result.design);
		}
		if (id === "approve" || id === "decline") {
			await request("/api/decisions", { job: value, allow: id === "approve" });
			view.textContent = "Decision received.";
			return setTimeout(() => location.reload(), 800);
		}
		if (id === "copy") {
			await navigator.clipboard.writeText(root.getElementById(value).textContent);
			return notice("Copied");
		}
		if (id === "test") {
			const answer = await fetch("/mcp", {
				method: "POST",
				headers: { authorization: "Bearer " + secret, accept: "application/json, text/event-stream", "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			const result = await answer.json();
			if (!result.result?.tools) throw Error("Connection failed. Check your key and studio address.");
			return notice("Connected · " + result.result.tools.map((t) => t.name).join(", "));
		}
		const result = await request("/access/" + id, data);
		if (id === "forgot") return login("reset", true);
		if (id === "verify") me = await request("/access");
		if (id === "key") {
			secret = result.key;
			return instructions();
		}
		if (id === "remove-key") return agents();
		if (id === "logout" || id === "reset") return changed("/login");
		if (id === "login" || id === "signup") return changed(target);
		if (id === "password") return changed("/login");
		return id === "revoke" ? devices() : account();
	}
	root.addEventListener("submit", (e) => {
		e.preventDefault();
		void perform(e.target.getAttribute("id"), Object.fromEntries(new FormData(e.target)), e.submitter);
	});
	root.addEventListener("click", (e) => {
		const btn = e.target.closest("[data-do]");
		if (btn) void perform(btn.dataset.do, { id: btn.dataset.id }, btn);
	});
	async function perform(id, data, button) {
		notice("");
		if (button) button.disabled = true;
		try {
			await run(id, data);
		} catch (e) {
			notice(e.message);
		} finally {
			if (button) button.disabled = false;
		}
	}
	try {
		if (path === "/agents") {
			const choice = await request("/api/chat-model");
			view.innerHTML = `<div id="conversation">${conversationModel(choice)}</div>`;
			return;
		}
		me = await request("/access");
		if (me.workspace && $("nav")) $("nav").innerHTML = '<a href="/designs">Designs</a><a href="/account">Settings</a>';
		if (path === "/login") {
			if (me.workspace) location.replace(target);
			else {
				const given = new URLSearchParams(location.hash.slice(1));
				const invitation = given.get("invite");
				const code = given.get("code");
				if (invitation || code) history.replaceState(null, "", location.pathname + location.search);
				if (code) {
					try {
						await request("/access/use-code", { code });
						return changed(target);
					} catch (error) {
						notice(error.message);
					}
				}
				login(invitation ? "signup" : "login");
				if (invitation && $('[name="code"]')) $('[name="code"]').value = invitation;
			}
		} else if (path === "/mcp") {
			await agents();
		} else if (path === "/memories") memories(await request("/api/memories"));
		else if (path.startsWith("/s/")) await shared();
		else if (path.startsWith("/prints/")) await print();
		else if (path === "/devices" || path === "/connect") await devices();
		else account();
	} catch (error) {
		notice(error.message);
	}
}

if (typeof document !== "undefined" && document.querySelector("main > #view")) {
	const channel = new BroadcastChannel("brozzle-session");
	channel.onmessage = () => location.reload();
	window.addEventListener("pageshow", (e) => {
		if (e.persisted) location.reload();
	});
	void renderPortal(document, location.pathname, (target) => {
		channel.postMessage("changed");
		location.replace(target);
	});
}
