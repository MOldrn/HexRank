import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { collectorMessage } from "../netlify/collector-auth.mjs";

const site = new URL(process.env.HEXRANK_SITE_URL ?? "");
const key = process.env.HEXRANK_COLLECTOR_KEY;
if (site.protocol !== "https:" || !key) throw new Error("Set the HexRank site URL and collector key.");
const service = new URL("/api/ranked-collector", site);
const windowSize = 20;

async function request(path, options = {}) {
  const response = await fetch(new URL(path, site), { redirect: "error", signal: AbortSignal.timeout(30000), ...options });
  if (!response.ok) throw new Error(`${new URL(path, site).pathname} returned HTTP ${response.status}`);
  return response;
}

function collectorRequest(method, body = "") {
  const timestamp = Date.now().toString();
  const signature = sign(null, collectorMessage(method, service.pathname, timestamp, body), key);
  return request(service, {
    method, headers: {
      "X-HexRank-Time": timestamp, "X-HexRank-Signature": signature.toString("base64url"),
      "Content-Type": "application/json"
    }, ...(body ? { body } : {})
  });
}

function publish(kind, data) {
  return collectorRequest("PUT", JSON.stringify({ kind, ...data }));
}

async function snapshot(read) {
  return runInNewContext(await read() + "\n;({snapshot: colonistSnapshot, ratings: colonistRatingHistory})", {}, { timeout: 5000 });
}

function run(script, ...args) {
  const { HEXRANK_COLLECTOR_KEY: _credential, ...env } = process.env;
  const result = spawnSync(process.execPath, ["scripts/" + script, ...args], { stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${script} exited with status ${result.status ?? result.signal}`);
}

async function readCooldown(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; return 0; }
}

const state = await (await collectorRequest("GET")).json();
if (state.cooldown > Date.now()) {
  console.log(`Colonist cooldown remains active until ${new Date(state.cooldown).toISOString()}.`);
  process.exit(0);
}
await mkdir("data", { recursive: true });
const previous = await snapshot(async () => (await request("/leaderboard-snapshot.js?collector=" + Date.now())).text());
await writeFile("data/.previous-rating-history.json", JSON.stringify(previous.ratings));

let cursor = state.cursor ?? "";
try {
  run("collect-leaderboards.mjs", "--hourly");
  const standings = await snapshot(() => readFile("dist/leaderboard-snapshot.js", "utf8"));
  await publish("standings", standings);
  console.log("Published both complete leaderboards and rating history.");

  const trackedScript = await readFile("dist/tracked-players.js", "utf8");
  const tracked = runInNewContext(trackedScript + "\n;trackedPlayerNames", {}, { timeout: 5000 })
    .map(name => name.toLowerCase());
  const trackedSet = new Set(tracked);
  const allIds = [...new Set(Object.values(standings.snapshot.boards).flatMap(board =>
    board.players.map(player => player.name.toLowerCase())))].filter(id => !trackedSet.has(id)).sort();
  const offset = allIds.findIndex(id => id > cursor);
  const rotation = offset < 0 ? allIds : [...allIds.slice(offset), ...allIds.slice(0, offset)];
  const batch = rotation.slice(0, windowSize);
  const selected = [...trackedSet, ...batch];
  if (selected.length > 30) throw new Error("This history batch exceeds the collector upload limit.");

  const saved = Object.fromEntries(await Promise.all(selected.map(async id => [
    id, await (await request("/api/player-history?player=" + encodeURIComponent(id))).json()
  ])));
  await writeFile("data/.selected-players.json", JSON.stringify(selected));
  await writeFile("dist/match-history.js", `const colonistMatchHistory = ${JSON.stringify({ players: saved })};\n`);
  run("collect-match-history.mjs", "--history-limit=40", "--players-file=data/.selected-players.json");
  const output = await readFile("dist/match-history.js", "utf8");
  const { players } = runInNewContext(output + "\n;colonistMatchHistory", {}, { timeout: 5000 });
  const changed = selected.flatMap(id => players[id]?.length && JSON.stringify(players[id]) !== JSON.stringify(saved[id])
    ? [{ id, games: players[id] }] : []);
  if (changed.length) await publish("matches", { profiles: changed });
  console.log(`Checked a batch of ${selected.length} profiles and published ${changed.length} changed histories.`);
  if (!(await readCooldown("data/.capture-history-cooldown.json"))) cursor = batch.at(-1) ?? cursor;
} finally {
  const cooldown = Math.max(await readCooldown("data/.capture-history-cooldown.json"),
    await readCooldown("data/.capture-leaderboard-cooldown.json"));
  await publish("state", { cursor, cooldown });
}
