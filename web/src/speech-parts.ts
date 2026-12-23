/** Frames a second, as the worklet sends them. */
const RATE = 50;
/** Shorter parts lose the context the model spells and punctuates with. */
const MIN = 6 * RATE;
const LONG = 9 * RATE;
const MAX = 25 * RATE;
/** A short part ends only at a pause between sentences, a long one also at a breath. */
const PAUSE = 0.5 * RATE;
const BREATH = 0.3 * RATE;
/** Speech in a row for less than this is a click or a breath. The model turns those into words nobody said. */
const HEARD = 0.1 * RATE;

/**
 * Cuts 20 ms frames of a recording into parts at pauses. Speech is what stands 12 dB above the noise around it. The noise
 * level falls at once and rises slowly, so speech doesn't pass for noise. Stretches without speech are left out.
 */
export function splitter() {
	let frames: Float32Array[] = [];
	let levels: number[] = [];
	let floor = Infinity;
	/** The longest stretch of speech in these frames, and the one going on. */
	let heard = 0;
	let spoken = 0;
	let quiet = 0;
	const take = (count: number) => {
		const part = frames.slice(0, count);
		frames = frames.slice(count);
		levels = levels.slice(count);
		const isSpeech = heard >= HEARD;
		heard = 0;
		spoken = 0;
		quiet = 0;
		return isSpeech ? part : undefined;
	};
	return {
		/** The part that this frame completes, if any. */
		push(frame: Float32Array) {
			let energy = 0;
			for (const sample of frame) energy += sample * sample;
			const level = Math.sqrt(energy / frame.length);
			// Bounded, so digital silence doesn't make any noise speech, and a recording that opens with speech doesn't pass for noise.
			floor = Math.min(0.01, Math.max(0.0003, Math.min(level, floor * 1.007)));
			const speech = level > Math.max(floor * 4, 0.0018);
			frames.push(frame);
			levels.push(level);
			spoken = speech ? spoken + 1 : 0;
			heard = Math.max(heard, spoken);
			quiet = speech ? 0 : quiet + 1;
			// Before the first words, keep half a second: they often start softly.
			if (heard < HEARD && quiet > RATE) {
				take(frames.length - RATE / 2);
				quiet = RATE / 2;
				return;
			}
			if (frames.length >= MAX) {
				const last = levels.slice(-5 * RATE);
				return take(levels.length - last.length + last.indexOf(Math.min(...last)));
			}
			if (quiet >= (frames.length >= LONG ? BREATH : PAUSE) && frames.length >= MIN) return take(frames.length - Math.floor(quiet / 2));
		},
		/** What is left when the recording ends. */
		rest: () => take(frames.length),
	};
}
