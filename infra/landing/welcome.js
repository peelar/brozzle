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

// One scroll timeline: cup (0), exploded lamp (1), assembled lamp (2).
const [guides, ...parts] = document.querySelectorAll(".parts use");
const plate = $(".plate");
const figure = $("figure"),
	assembly = $(".assembly"),
	room = $(".room"),
	photo = $(".room img");
const intro = $(".intro"),
	bubble = $("#project-title"),
	messages = document.querySelectorAll(".thread li"),
	last = $(".thread li:last-child"),
	result = $("#result-title");
const mobile = matchMedia("(max-width: 800px)");
drawPlate(plate);
const clamp = (x) => Math.max(0, Math.min(1, x));
function scene(progress) {
	const ease = (start, end) => {
		const t = clamp((progress - start) / (end - start));
		return t * t * (3 - 2 * t);
	};
	const box = figure.getBoundingClientRect();
	const desk = photo.getBoundingClientRect();
	conversation(ease);
	lamp(ease);
	// Match the center and size of the assembled drawing to the lamp in the desk render.
	const zoom = ease(1.24, 1.76);
	const light = ease(1.66, 1.91);
	const x = desk.left + desk.width * 0.706 - box.left - box.width / 2;
	const y = desk.top + desk.height * 0.523 - box.top - box.width * 0.615;
	const scale = (desk.height * 0.456) / (box.width * 0.42);
	assembly.style.transform = `translate(${x * zoom}px,${y * zoom}px) scale(${1 + (scale - 1) * zoom})`;
	assembly.style.opacity = 1 - light;
	room.style.opacity = ease(1.4, 1.7);
	photo.style.opacity = light;
}

function conversation(ease) {
	// The underline opens into the question. The last reply folds into the closing underline.
	const open = ease(0.23, 0.65);
	const fold = ease(0, 0.36);
	const origin = intro.offsetTop + $("h1").offsetHeight + 65 * fold - bubble.offsetTop - bubble.offsetHeight / 2;
	const destination = result.offsetTop + result.offsetHeight / 2 + scrollY - last.offsetTop - last.offsetHeight / 2;
	const travel = mobile.matches ? 0 : origin * (1 - open);
	bubble.style.transform = `translate(${(1 - open) * 22}%,${travel}px) rotate(-2deg) scale(${0.62 + 0.38 * open},${0.09 + 0.91 * open})`;
	bubble.style.setProperty("--open", `${100 * open}%`);
	bubble.style.opacity = ease(0.13, 0.26) - ease(1, 1.2);
	bubble.firstElementChild.style.opacity = ease(0.31, 0.48);
	intro.style.transform = `translateY(${mobile.matches ? 0 : 65 * fold}px) scale(${1 - 0.35 * fold}) rotate(${-2 * fold}deg)`;
	intro.style.opacity = 1 - fold;
	intro.inert = fold === 1;
	last.style.setProperty("--fold", mobile.matches ? 0 : ease(1.32, 1.51));
	messages.forEach((message, i) => {
		const reveal = ease(0.39 + i * 0.1, 0.69 + i * 0.1);
		if (message === last && !mobile.matches) {
			const close = ease(1.22, 1.56);
			const size = 0.8 + reveal * 0.2;
			message.style.opacity = reveal - ease(1.54, 1.73);
			message.style.transform = `translateY(${destination * ease(1.06, 1.56)}px) rotate(${-2 * close}deg) scale(${size - close * 0.2},${size - close * 0.83})`;
			return;
		}
		const hide = mobile.matches ? ease(1.08, 1.34) : ease(1.04 + i * 0.08, 1.32 + i * 0.08);
		message.style.opacity = reveal - hide;
		message.style.transform = `translateY(${(reveal - 1) * 55}%) scale(${0.78 + 0.22 * reveal})`;
	});
	const headline = ease(1.5, 1.91);
	result.style.transform = `scale(${0.7 + headline * 0.3},${0.25 + headline * 0.75})`;
	result.style.opacity = headline;
}

function lamp(ease) {
	const lift = ease(0, 0.32);
	$(".flip-hint").style.opacity = 1 - ease(0, 0.15);
	plate.style.opacity = $(".hint").style.opacity = 1 - lift;
	plate.style.transform = `translateY(${lift * 12}%)`;
	const flip = ease(0.06, 0.72);
	if (turn !== flip) {
		turn = flip;
		redraw();
	}
	const close = ease(1.24, 1.62);
	canvas.style.transform = `translateY(${close * 43}%) scaleX(${1 + close * 0.09})`;
	parts.forEach((part, i) => {
		const rise = ease(0.34 + i * 0.12, 0.68 + i * 0.12);
		const seat = i === 0 ? 0 : ease(1 + i * 0.08, 1.25 + i * 0.1);
		part.style.opacity = rise * (1 - seat ** 4);
		part.style.transform = `translateY(${(1 - rise) * 22 + seat * (i === 1 ? 83 : 204)}%) scale(${0.55 + rise * 0.45})`;
	});
	guides.style.opacity = $(".labels").style.opacity = ease(0.83, 1) - ease(1, 1.16);
	const controls = 1 - ease(1, 1.2);
	$("figcaption").style.opacity = controls;
	figure.inert = controls === 0;
	figure.style.setProperty("--paper", ease(0.82, 1) - ease(1.34, 1.4));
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
	progress = reduced.matches || Math.abs(delta) < 0.003 || Math.abs(delta) > 1 ? target : progress + Math.sign(delta) * step;
	scene(progress);
	lastFrame = progress === target ? null : now;
	if (lastFrame != null) requestAnimationFrame(animate);
}
function onScroll() {
	const distance = $(".project").offsetTop - $(".stage").offsetTop;
	const start = Math.max(distance, $(".result").offsetTop - innerHeight * 0.86);
	target = clamp((scrollY - 36) / (distance * 0.85 - 36)) + clamp((scrollY - start) / (innerHeight * 0.76));
	if (reduced.matches) target = Math.round(target);
	if (lastFrame == null && target !== progress) {
		lastFrame = performance.now();
		requestAnimationFrame(animate);
	}
}
redraw();
scene(0);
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
