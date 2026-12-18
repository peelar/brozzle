// What browsers offer only over HTTPS, for a studio that is opened by its plain HTTP address at home.

/** Like `crypto.randomUUID()`. */
export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Answers whether the text is on the clipboard. */
export async function copy(text: string): Promise<boolean> {
	if (navigator.clipboard)
		return navigator.clipboard.writeText(text).then(
			() => true,
			() => false,
		);
	const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
	field.style.position = "fixed";
	const focused = document.activeElement;
	document.body.append(field);
	field.select();
	const isCopied = document.execCommand("copy");
	field.remove();
	if (focused instanceof HTMLElement) focused.focus();
	return isCopied;
}
