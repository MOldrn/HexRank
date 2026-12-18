import { spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { leaderboardLimits } from "./leaderboard-limits.mjs";

const root = new URL("../", import.meta.url);
const stateFile = new URL("data/.local-collector-state.json", root);
const selectionFile = new URL("data/.local-collector-players.json", root);
const refreshInterval = 10 * 60_000;
const failedRefreshDelay = 5 * 60_000;
const recheckMissingAfter = 60 * 60_000;
const batchSize = 12;
const maintenance = process.argv.includes("--maintenance");

async function load(path, parse, fallback) {
  try {
    return parse(await readFile(new URL(path, root), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return fallback;
  }
}

function run(script, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/" + script, ...args], { cwd: root, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("exit", code => resolve(code === 0));
  });
}

async function readProfileState() {
  const { boards } = await load("dist/leaderboard-snapshot.js",
    contents => runInNewContext(contents + "\n;colonistSnapshot", {}, { timeout: 5000 }));
  const tracked = await load("dist/tracked-players.js", contents => runInNewContext(contents + "\n;trackedPlayerNames"), []);
  const histories = await load("dist/match-history.js",
    contents => runInNewContext(contents + "\n;colonistMatchHistory", {}, { timeout: 30_000 }), { players: {} });
  const best = await load("dist/best-seasons.js",
    contents => runInNewContext(contents + "\n;localBestSeasons", {}, { timeout: 5000 }), {});
  histories.bestSeasons = { ...histories.bestSeasons, ...best };
  const players = [...new Set([...Object.values(boards).flatMap(board => board.players.map(player => player.name)),
    ...tracked].map(name => name.toLowerCase()))];
  return { players, histories, tracked: tracked.map(name => name.toLowerCase()) };
}

function completeHistory(histories, id) {
  const games = histories.players[id];
  return games?.length > 0 && (games.length >= 40 || histories.depth?.[id] === 40) &&
    games.every(game => game.standings?.length === game.seats);
}

function selectProfiles({ players, histories, tracked }, lastAttempt, now, maintenance = false) {
  const attempted = id => lastAttempt.get(id) ?? 0;
  const oldestFirst = (first, second) => attempted(first) - attempted(second);
  const missing = players.filter(id =>
    !completeHistory(histories, id) || !Object.hasOwn(histories.bestSeasons ?? {}, id));
  const eligible = missing.filter(id => attempted(id) <= now - recheckMissingAfter).sort(oldestFirst);
  if (missing.length && !maintenance) {
    const missingGames = eligible.filter(id => !completeHistory(histories, id));
    const seasonOnly = !missingGames.length;
    return {
      batch: (seasonOnly ? eligible : missingGames).slice(0, batchSize),
      seasonOnly,
      remaining: missing.length,
      nextRetry: Math.min(...missing.map(id => attempted(id) + recheckMissingAfter))
    };
  }

  const dueTracked = (maintenance ? tracked : tracked.filter(id => attempted(id) <= now - refreshInterval)).slice(0, batchSize);
  const missingIds = new Set(missing);
  const rotation = (maintenance ? players.filter(id => !missingIds.has(id)) : players).sort(oldestFirst);
  return { batch: [...new Set([...dueTracked, ...eligible, ...rotation])].slice(0, batchSize), remaining: missing.length };
}

await mkdir(new URL("data/", root), { recursive: true });
const stored = await load(stateFile, JSON.parse, {});
const lastAttempt = new Map(Object.entries(stored.lastAttempt ?? {}));
const initialBoards = await load("dist/leaderboard-snapshot.js",
  contents => runInNewContext(contents + "\n;colonistSnapshot.boards", {}, { timeout: 5000 }), {});
const captured = Object.entries(leaderboardLimits).map(([mode, limit]) => {
  const board = initialBoards[mode];
  return board?.players.length === limit ? Date.parse(board.collectedAt) : 0;
});
const lastCompleteLeaderboard = Math.min(...captured);
let nextLeaderboard = lastCompleteLeaderboard
  ? Math.max(stored.nextLeaderboard ?? 0, lastCompleteLeaderboard + refreshInterval) : 0;
let nextProfiles = maintenance ? stored.nextProfiles ?? 0 : 0;
const saveState = async () => {
  const temporary = new URL(stateFile.href + `.${process.pid}.tmp`);
  await writeFile(temporary, JSON.stringify({ nextLeaderboard, nextProfiles, lastAttempt: Object.fromEntries(lastAttempt) }));
  await rename(temporary, stateFile);
};

while (true) {
  try {
    const cooldown = Math.max(...await Promise.all(
      ["data/.capture-history-cooldown.json", "data/.capture-leaderboard-cooldown.json"].map(path => load(path, JSON.parse, 0))
    ));
    if (cooldown > Date.now()) {
      console.log(`Colonist cooldown until ${new Date(cooldown).toISOString()}.`);
      await delay(cooldown - Date.now());
      continue;
    }

    if (Date.now() >= nextLeaderboard) {
      const started = Date.now();
      const success = await run("collect-leaderboards.mjs", "--hourly");
      nextLeaderboard = success || maintenance ? started + refreshInterval : Date.now() + failedRefreshDelay;
      await saveState();
      if (!success) continue;
    }

    const now = Date.now();
    if (now < nextProfiles) {
      await delay(Math.max(1000, Math.min(nextProfiles, nextLeaderboard) - now));
      continue;
    }
    const profileState = await readProfileState();
    const { batch, seasonOnly, remaining, nextRetry } = selectProfiles(profileState, lastAttempt, now, maintenance);
    if (!batch.length) {
      await delay(Math.max(1000, Math.min(nextRetry ?? Infinity, nextLeaderboard) - now));
      continue;
    }

    if (maintenance) {
      console.log(`Maintenance: refreshing ${batch.length} player profiles.`);
    } else if (remaining) {
      console.log(`Backfill: ${profileState.players.length - remaining}/${profileState.players.length} profiles complete. Checking ${batch.length} for ${seasonOnly ? "Best Seasons" : "matches and Best Seasons"}.`);
    }
    await writeFile(selectionFile, JSON.stringify(batch));
    const mode = seasonOnly ? "--best-seasons-only" : "--direct-profiles";
    const success = await run("collect-match-history.mjs", mode, "--history-limit=40",
      "--players-file=data/.local-collector-players.json");
    const completed = Date.now();
    if (maintenance) nextProfiles = now + refreshInterval;
    for (const id of batch) lastAttempt.set(id, completed);
    await saveState();
    if (!success) await delay(30_000);
  } catch (error) {
    console.error(`Local collector could not complete this pass: ${error.message}`);
    await delay(30_000);
  }
}
