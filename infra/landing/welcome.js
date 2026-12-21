import { draw, drawPlate, stl } from "./cup.js";
const $ = (selector) => document.querySelector(selector);
const canvas = $(".cup"),
	slider = $("#twist");
let angle = 0,
	turn = 0,
	drag;
function redraw() {
	draw(canvas, +slider.value, angle, turn);
}
slider.oninput = () => {
	$("output").value = slider.value + "°";
	redraw();
};
canvas.onpointerdown = (event) => {
	canvas.setPointerCapture(event.pointerId);
	drag = event.clientX;
};
canvas.onpointermove = (event) => {
	if (drag === undefined) return;
	angle += (event.clientX - drag) / 110;
	drag = event.clientX;
	redraw();
};
canvas.onlostpointercapture = () => (drag = undefined);
$("#stl").onclick = () => {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(new Blob([stl(+slider.value)], { type: "model/stl" }));
	a.download = "brozzle-cup-" + slider.value + ".stl";
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};

// The figure stays in place as the project scrolls up alongside it.
const [guides, ...parts] = document.querySelectorAll(".parts use");
const plate = $(".plate");
drawPlate(plate);
const clamp = (x) => Math.max(0, Math.min(1, x));
function scene(progress) {
	const ease = (start, end) => {
		const t = clamp((progress - start) / (end - start));
		return t * t * (3 - 2 * t);
	};
	const lift = ease(0, 0.32);
	$(".flip-hint").style.opacity = 1 - ease(0, 0.15);
	plate.style.opacity = $(".hint").style.opacity = 1 - lift;
	plate.style.transform = `translateY(${lift * 12}%)`;
	const flip = ease(0.06, 0.72);
	if (turn !== flip) {
		turn = flip;
		redraw();
	}
	parts.forEach((part, i) => {
		const rise = ease(0.34 + i * 0.12, 0.68 + i * 0.12);
		part.style.opacity = rise;
		part.style.transform = `translateY(${(1 - rise) * 22}%) scale(${0.55 + rise * 0.45})`;
	});
	guides.style.opacity = $(".labels").style.opacity = ease(0.83, 1);
}

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let progress = 0,
	target = 0,
	lastFrame;
function animate(now) {
	// Ease large wheel steps without intercepting native scrolling.
	const elapsed = Math.max(0, Math.min(40, now - lastFrame));
	const delta = target - progress;
	const step = Math.min(elapsed / 560, Math.abs(delta) * (1 - Math.exp(-elapsed / 65)));
	progress = reduced.matches || Math.abs(delta) < 0.003 ? target : progress + Math.sign(delta) * step;
	scene(progress);
	lastFrame = progress === target ? null : now;
	if (lastFrame != null) requestAnimationFrame(animate);
}
function onScroll() {
	const distance = $(".project").offsetTop - $(".stage").offsetTop;
	const end = Math.min(distance * 0.85, document.documentElement.scrollHeight - innerHeight);
	target = clamp((scrollY - 36) / Math.max(1, end - 36));
	if (reduced.matches) target = Math.round(target);
	if (lastFrame == null && target !== progress) {
		lastFrame = performance.now();
		requestAnimationFrame(animate);
	}
}
redraw();
onScroll();
addEventListener("scroll", onScroll);
addEventListener("resize", onScroll);
reduced.addEventListener("change", onScroll);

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
