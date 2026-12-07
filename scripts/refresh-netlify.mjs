import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { collectorMessage } from "../netlify/collector-auth.mjs";

const site = new URL(process.env.HEXRANK_SITE_URL ?? "");
const key = process.env.HEXRANK_COLLECTOR_KEY;
if (site.protocol !== "https:" || !key) throw new Error("Set the HexRank site URL and collector key.");
const service = new URL("/api/ranked-collector", site);
const windowSize = 20;
const historyReadConcurrency = 4;
const historyRetryDelays = [1000, 3000];
const transientStatuses = new Set([408, 500, 502, 503, 504]);
const transientNetworkCodes = new Set(["ECONNRESET", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

async function request(path, options = {}) {
  const url = new URL(path, site);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000), ...options });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`${url.pathname} returned HTTP ${response.status}`), { status: response.status });
  }
  return response;
}

async function readSavedHistory(id) {
  const path = "/api/player-history?view=profile&player=" + encodeURIComponent(id);
  for (let attempt = 0; ; attempt++) {
    try {
      const payload = await (await request(path)).json();
      return Array.isArray(payload) ? { games: payload } : payload;
    } catch (error) {
      const retryDelay = historyRetryDelays[attempt];
      const transient = error.name === "TimeoutError" || transientStatuses.has(error.status)
        || transientNetworkCodes.has(error.cause?.code);
      if (!transient || retryDelay === undefined) throw error;
      console.warn(`Retrying saved history for ${id} in ${retryDelay / 1000}s (${error.cause?.code ?? error.status ?? error.name}).`);
      await delay(retryDelay);
    }
  }
}

async function readSavedHistories(ids) {
  const saved = [];
  for (let offset = 0; offset < ids.length; offset += historyReadConcurrency) {
    const group = ids.slice(offset, offset + historyReadConcurrency);
    saved.push(...await Promise.all(group.map(async id => [id, await readSavedHistory(id)])));
  }
  return Object.fromEntries(saved);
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
await writeFile("data/.previous-tracked-profiles.json", JSON.stringify(previous.snapshot.tracked ?? {}));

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

  const saved = await readSavedHistories(selected);
  const savedGames = Object.fromEntries(selected.map(id => [id, saved[id].games]));
  const savedBestSeasons = Object.fromEntries(selected.flatMap(id =>
    saved[id].bestSeasons ? [[id, saved[id].bestSeasons]] : []));
  await writeFile("data/.selected-players.json", JSON.stringify(selected));
  const input = { players: savedGames, bestSeasons: savedBestSeasons };
  await writeFile("dist/match-history.js", `const colonistMatchHistory = ${JSON.stringify(input)};\n`);
  run("collect-match-history.mjs", "--history-limit=40", "--players-file=data/.selected-players.json");
  const output = await readFile("dist/match-history.js", "utf8");
  const { players, bestSeasons } = runInNewContext(output + "\n;colonistMatchHistory", {}, { timeout: 5000 });
  const changed = selected.flatMap(id => {
    const games = players[id] ?? savedGames[id];
    const best = bestSeasons[id];
    const gamesChanged = games.length && JSON.stringify(games) !== JSON.stringify(savedGames[id]);
    const bestChanged = best && JSON.stringify(best) !== JSON.stringify(savedBestSeasons[id]);
    return gamesChanged || bestChanged ? [{ id, games, ...(best && { bestSeasons: best }) }] : [];
  });
  if (changed.length) await publish("matches", { profiles: changed });
  console.log(`Checked a batch of ${selected.length} profiles and published ${changed.length} changed profiles.`);
  if (!(await readCooldown("data/.capture-history-cooldown.json"))) cursor = batch.at(-1) ?? cursor;
} finally {
  const cooldown = Math.max(await readCooldown("data/.capture-history-cooldown.json"),
    await readCooldown("data/.capture-leaderboard-cooldown.json"));
  await publish("state", { cursor, cooldown });
}
