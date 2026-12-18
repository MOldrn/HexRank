import { getStore } from "@netlify/blobs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { playerHistoryKey, recentKey, snapshotKey, storeName, validBestSeasons, validPlayerId } from "../netlify/hexrank-store.mjs";
import { recentFinishes } from "./recent-finishes.mjs";

async function publishStandings(store, snapshot, ratings, observedAt) {
  const contents = `const colonistSnapshot = ${JSON.stringify(snapshot)};\nconst colonistRatingHistory = ${JSON.stringify(ratings)};\n`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await store.getMetadata(snapshotKey, { consistency: "strong" });
    if (existing?.metadata?.observedAt >= observedAt) return false;
    const write = await store.set(snapshotKey, contents, {
      metadata: { observedAt }, ...(existing ? { onlyIfMatch: existing.etag } : { onlyIfNew: true })
    });
    if (write.modified) return true;
  }
  throw new Error("Profiles were uploaded, but the live leaderboard kept changing before the snapshot could be saved.");
}

const [sourcePath, ...options] = process.argv.slice(2);
const upload = options.includes("--upload");
const trackedOnly = options.includes("--tracked-only");
if (!sourcePath || options.some(option => !["--upload", "--tracked-only"].includes(option))) {
  throw new Error("Usage: node scripts/seed-netlify.mjs <trusted snapshot folder> [--upload] [--tracked-only]");
}

const trackedList = await readFile(new URL("../dist/tracked-players.js", import.meta.url), "utf8");
const trackedNames = runInNewContext(trackedList + "\n;trackedPlayerNames", {}, { timeout: 5000 });
const trackedIds = new Set(trackedNames.map(name => name.toLowerCase()));
const snapshotScript = await readFile(resolve(sourcePath, snapshotKey), "utf8");
const { snapshot, ratings } = runInNewContext(
  snapshotScript + "\n;({ snapshot: colonistSnapshot, ratings: colonistRatingHistory })", {}, { timeout: 5000 }
);
const historyScript = await readFile(resolve(sourcePath, "match-history.js"), "utf8");
const { players, bestSeasons: bundledBest } = runInNewContext(historyScript + "\n;colonistMatchHistory", {}, { timeout: 30_000 });
let detachedBest;
try {
  detachedBest = runInNewContext((await readFile(resolve(sourcePath, "best-seasons.js"), "utf8")) +
    "\n;localBestSeasons", {}, { timeout: 5000 });
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const bestSeasons = { ...bundledBest, ...detachedBest };
const boards = ["classic4p", "classic1v1"].map(mode => snapshot.boards[mode]);
if (!Array.isArray(snapshot.flags) || !Array.isArray(ratings) || !boards.every(board =>
  Number.isFinite(Date.parse(board?.collectedAt)) && Array.isArray(board.players) && board.players.length > 0
)) {
  throw new Error("The snapshot must have valid standings for both ranked modes and rating history.");
}

const ids = trackedOnly ? trackedIds : new Set([
  ...trackedIds, ...boards.flatMap(board => board.players.map(player => player.name.toLowerCase()))
]);
const histories = Object.entries(players).filter(([id, games]) =>
  ids.has(id) && validPlayerId(id) && Array.isArray(games) && games.length > 0
);
if (!histories.length) throw new Error("The snapshot has no match histories for the selected players.");
if (trackedOnly && histories.length !== trackedIds.size) {
  const found = new Set(histories.map(([id]) => id));
  throw new Error(`Missing saved histories for ${trackedNames.filter(name => !found.has(name.toLowerCase())).join(", ")}.`);
}

const finishes = recentFinishes(Object.fromEntries(histories));
const historiesById = new Map(histories);
const profiles = [...ids].filter(validPlayerId).flatMap(id => {
  const best = Object.hasOwn(bestSeasons, id) ? bestSeasons[id] : undefined;
  if (best !== undefined && !validBestSeasons(best)) throw new Error(`Invalid Best Seasons for ${id}.`);
  const games = historiesById.get(id);
  return games || best ? [{ id, games: games ?? [], best }] : [];
});
console.log(`4P: ${boards[0].players.length} players. 1v1: ${boards[1].players.length} players. Histories: ${histories.length} profiles.`);
console.log(`Best Seasons checked: ${profiles.filter(profile => profile.best).length} profiles. Tracked ranked cards: ${Object.keys(snapshot.tracked ?? {}).length}.`);
if (upload) {
  const siteID = process.env.NETLIFY_SITE_ID?.trim();
  const token = process.env.NETLIFY_AUTH_TOKEN?.trim();
  if (!siteID || !token) throw new Error("Set NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN in your local shell before uploading.");
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error("Invalid Netlify token format. Copy only the token value from Netlify and paste it once.");
  }

  const store = getStore(storeName, { siteID, token });
  const observedAt = Math.min(...boards.map(board => Date.parse(board.collectedAt)));

  for (let start = 0; start < profiles.length; start += 8) {
    await Promise.all(profiles.slice(start, start + 8).map(async ({ id, games, best }) => {
      const key = playerHistoryKey(id);
      const created = await store.setJSON(key, games, { onlyIfNew: true, ...(best && { metadata: { bestSeasons: best } }) });
      if (created.modified || !best) return;
      const prior = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
      if (prior?.etag && prior.metadata?.bestSeasons === undefined) {
        await store.setJSON(key, prior.data, { onlyIfMatch: prior.etag, metadata: { ...prior.metadata, bestSeasons: best } });
      }
    }));
    if ((start + 8) % 400 === 0) console.log(`Processed ${start + 8} profiles.`);
  }
  if (!trackedOnly) {
    const storedFinishes = await store.getWithMetadata(recentKey, { type: "json", consistency: "strong" });
    await store.setJSON(recentKey, { ...finishes, ...storedFinishes?.data },
      storedFinishes ? { onlyIfMatch: storedFinishes.etag } : { onlyIfNew: true });

    if (!(await publishStandings(store, snapshot, ratings, observedAt))) {
      console.log("Kept the live leaderboard snapshot because it is already as recent as the local snapshot.");
    }
  }
  console.log("Published the ranked data to Netlify Blobs.");
} else {
  console.log("Local check complete. Pass --upload to send this dataset to Netlify.");
}
