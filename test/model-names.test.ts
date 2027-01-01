import assert from "node:assert/strict";
import { test } from "node:test";
import { modelName } from "../src/model-names.ts";

test("a model has one readable name, whichever provider lists it", () => {
	for (const [id, given, name] of [
		["anthropic/claude-fable-5.2", "Anthropic: Claude Fable 5.2", "Claude Fable 5.2"],
		["claude-fable-5-2", undefined, "Claude Fable 5.2"],
		["claude-fable-5.2", "claude-fable-5.2", "Claude Fable 5.2"],
		["x-ai/grok-4.7", "SpaceXSI: Grok 4.7", "Grok 4.7"],
		["grok-4.7", undefined, "Grok 4.7"],
		["openai/gpt-6.3-astra", undefined, "GPT-6.3 Astra"],
		["gpt-4o", undefined, "GPT-4o"],
		["o3-mini", undefined, "o3 Mini"],
		["openai/gpt-oss-120b", undefined, "GPT-OSS 120B"],
		["deepseek-v4.1-flash", undefined, "DeepSeek V4.1 Flash"],
		["qwen4-35b-a3b", undefined, "Qwen4 35B A3B"],
		["claude-sonnet-4-5-20250929", undefined, "Claude Sonnet 4.5 20250929"],
		["Meta-Llama-3.1-8B-Instruct", undefined, "Meta Llama 3.1 8B Instruct"],
		["llama3.1:8b", undefined, "Llama3.1 (8B)"],
		["amazon/ergo-1.0", "Amazon Ergo", "Amazon Ergo"],
	] as const)
		assert.equal(modelName(id, given), name, id);
});
