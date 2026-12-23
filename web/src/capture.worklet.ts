// Hands the microphone's samples to the page in 20 ms frames. "end" sends what is left and says so.
declare class AudioWorkletProcessor {
	readonly port: MessagePort;
}
declare const registerProcessor: (name: string, processor: new () => AudioWorkletProcessor) => void;
declare const sampleRate: number;

registerProcessor(
	"capture",
	class extends AudioWorkletProcessor {
		frame = new Float32Array(Math.round(sampleRate / 50));
		length = 0;
		open = true;
		constructor() {
			super();
			this.port.onmessage = () => {
				this.port.postMessage(this.frame.slice(0, this.length));
				this.port.postMessage(null);
				this.open = false;
			};
		}
		process([input]: Float32Array[][]) {
			for (const sample of input?.[0] ?? []) {
				this.frame[this.length++] = sample;
				if (this.length < this.frame.length) continue;
				this.port.postMessage(this.frame);
				this.length = 0;
			}
			return this.open;
		}
	},
);
