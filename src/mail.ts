// Only the account server and host access command have the Cloudflare credentials.
const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, MAIL_FROM: from } = process.env;
export const mailEnabled = !!(account && /^[a-f\d]{32}$/i.test(account) && token && from && /^[^\s@,<>]+@[^\s@,<>]+$/.test(from));
if (from && !mailEnabled) console.warn("Account email is off. Check MAIL_FROM, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.");

const messages = {
	verify: ["Verify your Brozzle email", "Enter this code in Settings to enable email recovery. It expires in 10 minutes."],
	recover: ["Reset your Brozzle password", "Enter this code on the reset password screen. It expires in one hour."],
	invite: ["Your Brozzle invitation", "Choose Create account and enter this invitation code. It expires in 24 hours."],
} as const;

export async function sendCode(origin: string, to: string, kind: keyof typeof messages, code: string) {
	if (!mailEnabled) throw new Error("Configure account email before sending invitations.");
	const [subject, instruction] = messages[kind];
	const text = `${subject}\n\n${instruction}\n\n${code}\n\nStudio: ${origin}/login\n\nIf you weren’t expecting this email, you can ignore it. Keep this code private.`;
	const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`, {
		method: "POST",
		headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
		body: JSON.stringify({ from, to, subject, text }),
		redirect: "error",
		signal: AbortSignal.timeout(10000),
	});
	const { success, result } = (await response.json()) as { success?: boolean; result?: { delivered?: string[]; queued?: string[] } };
	if (!response.ok || !success || !(result?.delivered?.includes(to) || result?.queued?.includes(to))) throw new Error("Cloudflare did not accept the email.");
}
