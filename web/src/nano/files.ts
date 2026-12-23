/** What the phone's speech model consists of, in bytes. The studio serves these at `/api/dictation/model/`. */
export const FILES: Record<string, number> = {
	"encoder-fp16.onnx": 728_663,
	"encoder-fp16.onnx.data": 213_176_832,
	"decoder.bin": 57_731_072,
	"decoder.json": 10_956,
	"mel_filters.bin": 131_584,
	"tokenizer.json": 174_739,
};
export const CACHE = "brozzle-speech-1";
export const address = (name: string) => `/api/dictation/model/${name}`;
