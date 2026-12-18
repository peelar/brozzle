import { renderUnicodeCompact } from "uqr";
import { accounts, loginCode, owner } from "../src/accounts.ts";

if (process.argv[2] !== "pair") throw new Error("Use pair");
// Signs one browser in as the studio's owner, made now when there is none, as the Mac app does. Like t3code's `t3 pair`.
const origin = process.env.ORIGIN ?? "http://localhost:8080";
const link = `${origin}/login#code=${loginCode(await owner(await accounts(origin)))}`;
console.log(`${renderUnicodeCompact(link)}\n\nOpen this link, or scan the code, within 10 minutes. It signs in one browser or app.\n${link}`);
