import { draw, drawPlate, stl } from "./cup.js";
const $ = (selector) => document.querySelector(selector);
const canvas = $(".cup"),
	slider = $("#twist");
let angle = 0,
	turn = 0,
	spin = 0,
	printed = 1,
	nozzle,
	drag;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
function redraw() {
	draw(canvas, +slider.value, angle, turn, printed, nozzle);
}
slider.oninput = () => {
	$("output").value = slider.value + "°";
	slider.style.setProperty("--at", slider.value / slider.max);
	redraw();
};
canvas.onpointerdown = (event) => {
	canvas.setPointerCapture(event.pointerId);
	drag = event;
	spin = 0;
};
canvas.onpointermove = (event) => {
	if (!drag) return;
	const moved = (event.clientX - drag.clientX) / 110;
	if (!moved) return;
	angle += moved;
	spin = moved / Math.max(1, event.timeStamp - drag.timeStamp);
	drag = event;
	figure.classList.add("spun");
	redraw();
};
canvas.onlostpointercapture = (event) => {
	// Let go mid-swipe and the cup keeps turning; hold it still first and it stays.
	if (drag && !reduced.matches && event.timeStamp - drag.timeStamp < 120) requestAnimationFrame((now) => coast(now, now));
	drag = undefined;
};
function coast(now, before) {
	if (drag || Math.abs(spin) < 0.0002) return;
	angle += spin * (now - before);
	spin *= Math.exp((before - now) / 320);
	redraw();
	requestAnimationFrame((next) => coast(next, now));
}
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
	assembly = $(".assembly");
const intro = $(".intro"),
	thread = $(".thread"),
	messages = document.querySelectorAll(".thread li"),
	finish = $(".finish"),
	result = $("#result-title");
const stacked = matchMedia("(max-width: 800px), (max-width: 1100px) and (max-aspect-ratio: 1)");
const clamp = (x) => Math.max(0, Math.min(1, x));
function scene(progress) {
	const ease = (start, end) => {
		const t = clamp((progress - start) / (end - start));
		return t * t * (3 - 2 * t);
	};
	const box = figure.getBoundingClientRect();
	const height = innerHeight;
	const center = stacked.matches ? Math.min(height * 0.53, height - $("footer").offsetHeight - box.width * 0.36 - 14) : height * 0.46;
	const scale = Math.min(1.32, (height * 0.84) / box.width);
	conversation(ease);
	lamp(ease);
	const zoom = ease(1.24, 1.8);
	const y = center - box.top - box.width * 0.615;
	assembly.style.transform = `translateY(${y * zoom}px) scale(${1 + (scale - 1) * zoom})`;
	const plug = ease(1.48, 1.7);
	$(".cable").style.opacity = plug;
	$(".cable").style.transform = `translate(${(1 - plug) * 60}px,${(1 - plug) * 25}px)`;
	const light = ease(1.7, 1.92);
	$(".light").style.opacity = light;
	$(".light").style.transform = `scale(${0.5 + 0.5 * light})`;
	$(".rays").style.transform = `scale(${0.75 + 0.25 * ease(1.82, 1.98)})`;
}

function conversation(ease) {
	// Both headlines share a pink underline with the folded speech bubble.
	const enter = ease(0.23, 0.65);
	const leave = ease(1.12, 1.56);
	const open = enter - leave;
	const fold = ease(0, 0.36);
	const bubble = $(".thread h2");
	const middle = bubble.offsetTop + bubble.offsetHeight / 2;
	const origin = intro.offsetTop + $("h1").offsetHeight + 65 * fold - thread.offsetTop - middle;
	const destination = finish.offsetTop - finish.offsetHeight / 2 + result.offsetHeight + scrollY - thread.offsetTop - middle;
	const travel = stacked.matches ? 0 : origin * (1 - enter) + destination * leave;
	thread.style.transformOrigin = `center ${middle}px`;
	thread.style.transform = `translate(${(1 - open) * 10}%,${travel}px) scale(${0.62 + 0.38 * open},${0.09 + 0.91 * open})`;
	thread.style.setProperty("--open", `${100 * open}%`);
	thread.style.setProperty("--caption", ease(0.55, 0.8) - ease(1, 1.24));
	thread.style.setProperty("--reply", ease(0.7, 0.97) - ease(1, 1.2));
	thread.style.opacity = ease(0.13, 0.26) - ease(1.53, 1.74);
	intro.style.transform = `translateY(${stacked.matches ? 0 : 65 * fold}px) scale(${1 - 0.35 * fold}) rotate(${-2 * fold}deg)`;
	intro.style.opacity = 1 - fold;
	intro.inert = fold === 1;
	const headline = ease(1.5, 1.91);
	result.style.transform = `scale(${0.7 + headline * 0.3},${0.25 + headline * 0.75})`;
	result.style.opacity = headline;
	result.style.setProperty("--draw", ease(1.78, 1.97));
	const act = ease(1.76, 1.95);
	const actions = $(".finish .actions");
	actions.style.opacity = act;
	actions.style.transform = `translateY(${(1 - act) * 24}px)`;
	actions.style.visibility = act ? "visible" : "hidden";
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
	const labels = ease(0.83, 1) - ease(1, 1.16);
	guides.style.opacity = $(".labels").style.opacity = labels;
	assembly.style.setProperty("--detail", labels);
	const controls = 1 - ease(1, 1.2);
	$("figcaption").style.opacity = controls;
	figure.inert = controls === 0;
}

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
	const start = Math.max(100, $(".project").offsetTop - parseFloat(getComputedStyle(thread).top));
	const end = $(".result").offsetTop - innerHeight;
	const position = clamp((scrollY - start) / (end - start));
	thread.style.setProperty("--read", `${position * 100}%`);
	const step = Math.min(messages.length - 1, Math.floor(position * messages.length));
	if (!messages[step].hasAttribute("aria-current")) {
		$(".thread [aria-current]")?.removeAttribute("aria-current");
		messages[step].setAttribute("aria-current", "step");
		assembly.dataset.step = step + 1;
	}
	target = clamp((scrollY - 36) / (start - 36)) + clamp((scrollY - end) / (innerHeight * 0.86));
	if (reduced.matches) target = Math.round(target);
	if (lastFrame == null && target !== progress) {
		lastFrame = performance.now();
		requestAnimationFrame(animate);
	}
}
function onResize() {
	thread.style.setProperty("--figure-height", `${figure.offsetHeight}px`);
	scene(progress);
	onScroll();
}
// The page opens on an empty plate, and the nozzle prints the cup. Scrolling on finishes it at once.
function print(now, start) {
	const time = progress || reduced.matches ? Infinity : now - start;
	const t = clamp(time / 2300);
	printed = 0.02 + 0.98 * t * (1.4 - 0.4 * t);
	const lift = clamp((time - 2300) / 380);
	nozzle = lift < 1 ? { sweep: Math.sin(time / 105) * (1 - lift), lift } : undefined;
	drawPlate(plate, printed);
	redraw();
	if (nozzle) requestAnimationFrame((next) => print(next, start));
	else assembly.ariaBusy = null;
}
slider.oninput();
onResize();
assembly.ariaBusy = "true";
requestAnimationFrame((now) => print(now, now));
addEventListener("scroll", onScroll);
addEventListener("resize", onResize);
reduced.addEventListener("change", onScroll);

for (const install of document.querySelectorAll(".install"))
	install.onclick = () => {
		$("#copy span").textContent = "Copy command";
		$("#copy").classList.remove("done");
		$("dialog").showModal();
	};
$("#copy").onclick = async () => {
	const command = $("code");
	try {
		await navigator.clipboard.writeText(command.textContent);
		$("#copy span").textContent = "Copied";
		$("#copy").classList.add("done");
	} catch {
		getSelection().selectAllChildren(command);
		$("#copy span").textContent = "Press ⌘C to copy";
	}
};
