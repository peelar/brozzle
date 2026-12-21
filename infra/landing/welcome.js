import { draw, stl } from "./cup.js";
const $ = (selector) => document.querySelector(selector);
const canvas = $("figure canvas"),
	slider = $("#twist");
let angle = 0,
	drag;
function redraw() {
	$("output").value = slider.value + "°";
	draw(canvas, +slider.value, angle);
	draw($(".assembly canvas"), +slider.value, 0, true);
}
slider.oninput = redraw;
canvas.onpointerdown = (event) => {
	canvas.setPointerCapture(event.pointerId);
	drag = event.clientX;
};
canvas.onpointermove = (event) => {
	if (drag === undefined) return;
	angle += (event.clientX - drag) / 110;
	drag = event.clientX;
	draw(canvas, +slider.value, angle);
};
canvas.onlostpointercapture = () => (drag = undefined);
$("#stl").onclick = () => {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(new Blob([stl(+slider.value)], { type: "model/stl" }));
	a.download = "brozzle-cup-" + slider.value + ".stl";
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};
redraw();
$("#install").onclick = () => {
	$("#copy span").textContent = "Copy command";
	$("dialog").showModal();
};
$("#copy").onclick = async () => {
	const command = $("code");
	try {
		await navigator.clipboard.writeText(command.textContent);
		$("#copy span").textContent = "Copied";
	} catch {
		getSelection().selectAllChildren(command);
		$("#copy span").textContent = "Press ⌘C to copy";
	}
};
