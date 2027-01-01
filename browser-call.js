// Runs the call page on this computer only, without a password.
import "dotenv/config";
import Fastify from "fastify";
import { addCallPage } from "./web-call.js";

const origin = "http://127.0.0.1:8081";
const app = Fastify();
app.addHook("onRequest", async (request, reply) => {
  if (request.headers.host !== "127.0.0.1:8081") {
    return reply.code(403).send();
  }
});
addCallPage(app, { origin });
await app.listen({ host: "127.0.0.1", port: 8081 });
console.log("Open " + origin + " to test your voice agent.");
