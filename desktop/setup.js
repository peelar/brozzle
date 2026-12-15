const form = document.querySelector("form");
const address = document.querySelector("#address");
const error = document.querySelector("#error");
const local = document.querySelector("#local");
const connect = form.querySelector("button");
error.textContent = new URLSearchParams(location.search).get("error") ?? "";
error.hidden = !error.textContent;
address.value = new URLSearchParams(location.search).get("address") ?? "";

local.addEventListener("click", () => choose(null));
form.addEventListener("submit", (event) => {
	event.preventDefault();
	void choose(address.value);
});

async function choose(value) {
	if (connect.disabled) return;
	local.disabled = connect.disabled = true;
	if (value === null) local.textContent = "Starting…";
	else connect.textContent = "Connecting…";
	error.hidden = true;
	try {
		const message = await window.studioSetup.connect(value);
		if (message) {
			error.textContent = message;
			error.hidden = false;
		}
	} catch {
		error.textContent = "Brozzle couldn’t connect. Try again.";
		error.hidden = false;
	} finally {
		local.disabled = connect.disabled = false;
		local.textContent = "Use this Mac";
		connect.textContent = "Connect";
	}
}
