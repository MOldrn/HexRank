import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { recentFinishes } from "./recent-finishes.mjs";

const configuredSite = new URL(process.env.HEXRANK_SITE_URL ?? "");
if (configuredSite.protocol !== "https:" || configuredSite.username || configuredSite.password) {
  throw new Error("HEXRANK_SITE_URL must be an HTTPS site URL");
}
const endpoint = new URL("/api/player-history", configuredSite).href;
const file = new URL("../dist/match-history.js", import.meta.url);
const journal = new URL("../data/.capture-history-published.json", import.meta.url);
const temporary = new URL(journal.href + `.${process.pid}.tmp`);
const { players } = runInNewContext((await readFile(file, "utf8")) + "\ncolonistMatchHistory");
let known = {};
try {
  known = JSON.parse(await readFile(journal, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const pending = Object.entries(players).flatMap(([id, games]) => {
  if (!games.some(game => game.standings?.length)) return [];
  const hash = createHash("sha256").update(JSON.stringify(games)).digest("hex");
  return Object.hasOwn(known, id) && known[id] === hash ? [] : [{ id, games, hash }];
});
let token = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) token += chunk;
if (!token.trim()) throw new Error("Missing private Site service credential");
const headers = { "OAI-Sites-Authorization": `Bearer ${token.trim()}` };

for (let start = 0; start < pending.length; start += 20) {
  const batch = pending.slice(start, start + 20);
  const uploaded = await fetch(endpoint, {
    method: "PUT", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ profiles: batch.map(({ id, games }) => ({ id, games })) }),
    redirect: "error", signal: AbortSignal.timeout(30_000)
  });
  if (!uploaded.ok) throw new Error(`Match history upload returned HTTP ${uploaded.status}`);
  if ((await uploaded.json()).saved !== batch.length) throw new Error("Match history upload count differed");
  const first = batch[0];
  const live = await fetch(`${endpoint}?player=${encodeURIComponent(first.id)}`, {
    headers, redirect: "error", signal: AbortSignal.timeout(30_000)
  });
  if (!live.ok || JSON.stringify(await live.json()) !== JSON.stringify(first.games)) {
    throw new Error("Could not verify the uploaded match history");
  }
  for (const { id, hash } of batch) {
    Object.defineProperty(known, id, { value: hash, enumerable: true, configurable: true, writable: true });
  }
  await writeFile(temporary, JSON.stringify(known));
  await rename(temporary, journal);
}
const summary = await fetch(new URL("/recent-finishes.json", endpoint), {
  method: "PUT", headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify(recentFinishes(players)),
  redirect: "error", signal: AbortSignal.timeout(30_000)
});
if ([404, 405].includes(summary.status)) {
  console.warn("The deployed site does not support recent finish uploads yet.");
} else if (!summary.ok) {
  throw new Error(`Recent finish upload returned HTTP ${summary.status}`);
}
console.log(`Published and verified ${pending.length} updated match histories.`);
