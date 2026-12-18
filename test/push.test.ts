// A browser can read a notification only if it is encrypted exactly as RFC 8291 says. Its worked example checks that.
import assert from "node:assert/strict";
import { it } from "node:test";
import { encrypt } from "../src/push.ts";

it("encrypts a push as in RFC 8291's example", () => {
	const sealed = encrypt(
		Buffer.from("When I grow up, I want to be a watermelon"),
		{ p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
		Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
		Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"),
	);
	assert.equal(
		sealed.toString("base64url"),
		"DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
	);
});
