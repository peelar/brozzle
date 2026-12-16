import { draw, stl } from "./cup.js";
const $ = selector => document.querySelector(selector);
const canvas = $("canvas"), slider = $("#twist");
let angle = 0, drag;
function redraw() {
	$("output").value = slider.value + "°";
	draw(canvas, +slider.value, angle);
}
slider.oninput = redraw;
canvas.onpointerdown = event => {
	canvas.setPointerCapture(event.pointerId);
	drag = event.clientX;
};
canvas.onpointermove = event => {
	if (drag === undefined) return;
	angle += (event.clientX - drag) / 110;
	drag = event.clientX;
	redraw();
};
canvas.onlostpointercapture = () => drag = undefined;
$("#stl").onclick = () => {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(new Blob([stl(+slider.value)], { type: "model/stl" }));
	a.download = "brozzle-cup-" + slider.value + ".stl";
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};
redraw();
$("#copy").onclick = async () => {
	try {
		await navigator.clipboard.writeText($(".command code").textContent);
		$("#copy span").textContent = "Copied";
	} catch {
		getSelection().selectAllChildren($(".command code"));
	}
};

const dialog = $("dialog"), form = $("form"), password = form.elements.password;
const error = $("form [role=alert]"), submit = $("button[type=submit]");
let registering = false;
function toggle(visible) {
	password.type = visible ? "text" : "password";
	$("#show").textContent = visible ? "Hide" : "Show";
}
function open(register) {
	registering = register;
	$("#heading").textContent = submit.textContent = register ? "Create account" : "Log in";
	$("#switch").textContent = register ? "Log in instead" : "Create account";
	$("#hint").textContent = register ? "12 characters minimum. Designs stay in this browser. No password reset." : "Designs stay in this browser.";
	password.autocomplete = register ? "new-password" : "current-password";
	password.value = "";
	toggle(false);
	error.hidden = true;
	dialog.showModal();
	form.elements.username.focus();
}
dialog.onclose = () => form.reset();
$(".close").onclick = () => dialog.close();
$("#login").onclick = () => open(false);
$("#join").onclick = () => open(true);
$("#switch").onclick = () => open(!registering);
$("#show").onclick = () => toggle(password.type === "password");
const channel = new BroadcastChannel("brozzle-account");
channel.onmessage = () => location.reload();
async function account(action, body, alert) {
	alert.hidden = true;
	try {
		const response = await fetch("/account/" + action, {
			method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error",
		});
		const result = await response.json();
		if (response.ok) {
			channel.postMessage("changed");
			location.replace(action === "logout" ? "/" : "/chat");
			return;
		}
		alert.textContent = result.error || "Try again.";
	} catch {
		alert.textContent = "Couldn’t reach Brozzle. Try again.";
	}
	alert.hidden = false;
}
form.onsubmit = async event => {
	event.preventDefault();
	if (submit.disabled) return;
	submit.disabled = $("#switch").disabled = true;
	submit.textContent = registering ? "Creating…" : "Logging in…";
	await account(registering ? "register" : "login", Object.fromEntries(new FormData(form)), error);
	submit.disabled = $("#switch").disabled = false;
	submit.textContent = registering ? "Create account" : "Log in";
};
$("#logout").onclick = () => account("logout", {}, $("#notice"));
window.onpageshow = async () => {
	try {
		const { user } = await fetch("/account/session").then(response => response.json());
		$("#login").hidden = $("#join").hidden = !!user;
		$("#logout").hidden = $("#username").hidden = !user;
		$("#username").textContent = user?.name ?? "";
		if (!user && location.hash === "#login") open(false);
	} catch {
		$("#notice").textContent = "Accounts are offline. You can still open the studio.";
		$("#notice").hidden = false;
	}
};
