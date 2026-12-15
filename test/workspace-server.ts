// Exercise the inner studio with a single simulated workspace and no public gateway.
import { server } from "../src/workspace.ts";
server.prependListener("request", (req) => {
	req.headers["x-brozzle-session"] = "test";
});
server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log("Listening on " + process.env.ORIGIN));
