import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const configuredSite = new URL(process.env.HEXRANK_SITE_URL ?? "");
if (configuredSite.protocol !== "https:" || configuredSite.username || configuredSite.password) {
  throw new Error("HEXRANK_SITE_URL must be an HTTPS site URL");
}
const site = configuredSite.origin;
const file = new URL("../dist/leaderboard-snapshot.js", import.meta.url);
const { snapshot, history } = runInNewContext((await readFile(file, "utf8")) +
  "\n({ snapshot: colonistSnapshot, history: colonistRatingHistory })");
const expected = new Date(Math.min(...Object.values(snapshot.boards).map(board => Date.parse(board.collectedAt)))).toISOString();
let token = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) token += chunk;
if (!token.trim()) throw new Error("Missing private Site service credential");
const headers = { "OAI-Sites-Authorization": `Bearer ${token.trim()}` };

const uploaded = await fetch(`${site}/api/leaderboard-snapshot`, {
  method: "PUT",
  headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify({ snapshot, history }),
  redirect: "error",
  signal: AbortSignal.timeout(30_000)
});
if (!uploaded.ok) throw new Error(`Snapshot upload returned HTTP ${uploaded.status}`);
const { observedAt } = await uploaded.json();
const live = await fetch(`${site}/leaderboard-snapshot.js`, {
  method: "HEAD", headers, redirect: "error", signal: AbortSignal.timeout(30_000)
});
if (!live.ok || live.headers.get("x-hexrank-observed-at") !== observedAt || observedAt < expected) {
  throw new Error("Could not verify the uploaded snapshot");
}
console.log(`Verified private Site snapshot recorded at ${observedAt}.`);
