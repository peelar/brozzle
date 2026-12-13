// Prepares an empty Bambuddy for the print tests and prints the environment they need:
//   docker run -d --name bambuddy-test -p 127.0.0.1:8100:8000 ghcr.io/maziggy/bambuddy:1.4.0
//   node test/bambuddy.ts http://127.0.0.1:8100 bambuddy-test > .env.test
// Its printer has an address reserved for documentation, so nothing can print.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { openAsBlob } from "node:fs";

const [url, container] = process.argv.slice(2);
if (!url || !container) throw new Error("Give the address and the container name of an empty Bambuddy");

type Auth = { token?: string; key?: string };

async function call<T>(method: string, path: string, body?: object, { token, key }: Auth = {}): Promise<T> {
	const response = await fetch(`${url}/api/v1${path}`, {
		method,
		headers: {
			...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
			...(token ? { Authorization: `Bearer ${token}` } : {}),
			...(key ? { "X-API-Key": key } : {}),
		},
		...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
	});
	if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${await response.text()}`);
	return (await response.json()) as T;
}

const password = () => `${randomBytes(18).toString("base64url")}aA1!`;
const login = async (username: string, secret: string): Promise<Auth> =>
	({ token: (await call<{ access_token: string }>("POST", "/auth/login", { username, password: secret })).access_token });

const secret = password();
await call("POST", "/auth/setup", { auth_enabled: true, admin_username: "admin", admin_password: secret });
const admin = await login("admin", secret);
await call("PATCH", "/settings/", { mcp_enabled: true, require_plate_clear: true }, admin);

const NOTHING = {
	can_queue: false,
	can_control_printer: false,
	can_read_status: false,
	can_manage_library: false,
	can_manage_inventory: false,
	can_manage_maintenance: false,
	can_manage_archives: false,
	can_manage_projects: false,
};

/** A key can do what its user's group may do. Only a user can make a key, so the group may do that until the key exists. */
async function makeKey(name: string, permissions: string[], allowed: Partial<typeof NOTHING>): Promise<string> {
	const group = await call<{ id: number }>("POST", "/groups/", { name, permissions: [...permissions, "api_keys:create"] }, admin);
	const username = name.toLowerCase().replaceAll(" ", "-");
	const userSecret = password();
	await call("POST", "/users/", { username, password: userSecret, group_ids: [group.id] }, admin);
	const { key } = await call<{ key: string }>("POST", "/api-keys/", { name, ...NOTHING, ...allowed }, await login(username, userSecret));
	await call("PATCH", `/groups/${group.id}`, { permissions }, admin);
	return key;
}

const agent = await makeKey(
	"Print agent",
	[
		"printers:read",
		"printers:control",
		"camera:view",
		"queue:read_all",
		"queue:create",
		"queue:update_own",
		"queue:delete_own",
		"queue:reorder",
		"library:read_all",
		"library:upload",
		"library:update_own",
		"library:delete_own",
		"archives:read_all",
		"filaments:read",
		"inventory:read",
		"inventory:view_assignments",
		"settings:read",
		"makerworld:view",
		"makerworld:import",
	],
	{ can_queue: true, can_control_printer: true, can_read_status: true, can_manage_library: true },
);
const approver = await makeKey(
	"Print approver",
	["printers:read", "printers:clear_plate", "queue:read_all", "queue:update_all"],
	{ can_queue: true, can_control_printer: true, can_read_status: true },
);

// Bambuddy only adds a printer that answers, so this one goes straight into its database.
const ADD_PRINTER = `
import sqlite3
db = sqlite3.connect("/app/data/bambuddy.db", timeout=30)
columns = [c for c in db.execute("pragma table_info(printers)") if c[3] and c[4] is None and not c[5]]
row = {c[1]: 0 if c[2].upper() in ("INTEGER", "BOOLEAN", "FLOAT") else "" for c in columns}
row.update(name="Nowhere", serial_number="01P00TESTTEST01", ip_address="192.0.2.1", access_code="00000000", model="P1S", is_active=1, nozzle_count=1)
for name in [c[1] for c in db.execute("pragma table_info(printers)") if c[1] in ("created_at", "updated_at")]:
    row[name] = "2026-01-01 00:00:00.000000"
print(db.execute(f"insert into printers ({','.join(row)}) values ({','.join('?' * len(row))})", list(row.values())).lastrowid)
db.commit()
`;
const printer = Number(execFileSync("docker", ["exec", "-i", container, "python3", "-"], { input: ADD_PRINTER, encoding: "utf8" }));

const sliced = new FormData();
sliced.append("file", await openAsBlob(new URL("fixtures/hook.gcode.3mf", import.meta.url)), "hook.gcode.3mf");
const file = await call<{ id: number }>("POST", "/library/files", sliced, { key: agent });

console.log(`BAMBUDDY_KEY=${agent}
BAMBUDDY_APPROVER_KEY=${approver}
TEST_BAMBUDDY_URL=${url}
TEST_PRINTER_ID=${printer}
TEST_FILE_ID=${file.id}`);
