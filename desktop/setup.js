const form = document.querySelector("form");
const address = document.querySelector("#address");
const error = document.querySelector("#error");
const connect = document.querySelector("button");
address.value = new URLSearchParams(location.search).get("address") ?? "";

form.addEventListener("submit", async (event) => {
	event.preventDefault();
	if (connect.disabled) return;
	connect.disabled = true;
	connect.textContent = "Connecting…";
	error.hidden = true;
	try {
		const message = await window.studioSetup.connect(address.value);
		if (message) {
			error.textContent = message;
			error.hidden = false;
		}
	} catch {
		error.textContent = "Brozzle couldn’t connect. Try again.";
		error.hidden = false;
	} finally {
		connect.disabled = false;
		connect.textContent = "Connect";
	}
});
