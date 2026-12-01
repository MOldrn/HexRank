import { getStore } from "@netlify/blobs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { playerHistoryKey, recentKey, snapshotKey, storeName, validPlayerId } from "../netlify/hexrank-store.mjs";
import { recentFinishes } from "./recent-finishes.mjs";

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
const { players } = runInNewContext(historyScript + "\n;colonistMatchHistory", {}, { timeout: 5000 });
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
console.log(`4P: ${boards[0].players.length} players. 1v1: ${boards[1].players.length} players. Histories: ${histories.length} profiles.`);
if (upload) {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_AUTH_TOKEN;
  if (!siteID || !token) throw new Error("Set NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN in your local shell before uploading.");

  const store = getStore(storeName, { siteID, token });
  const observedAt = Math.min(...boards.map(board => Date.parse(board.collectedAt)));
  const existing = trackedOnly ? null : await store.getMetadata(snapshotKey, { consistency: "strong" });
  if (existing?.metadata?.observedAt > observedAt) {
    throw new Error("Netlify already has newer standings. Use a newer local snapshot.");
  }

  for (let start = 0; start < histories.length; start += 8) {
    await Promise.all(histories.slice(start, start + 8).map(([id, games]) =>
      store.setJSON(playerHistoryKey(id), games, { onlyIfNew: true })));
    if ((start + 8) % 400 === 0) console.log(`Processed ${start + 8} profiles.`);
  }
  if (!trackedOnly) {
    await store.setJSON(recentKey, finishes, { onlyIfNew: true });

    const write = await store.set(snapshotKey,
      `const colonistSnapshot = ${JSON.stringify(snapshot)};\nconst colonistRatingHistory = ${JSON.stringify(ratings)};\n`, {
        metadata: { observedAt }, ...(existing ? { onlyIfMatch: existing.etag } : { onlyIfNew: true })
      });
    if (!write.modified) throw new Error("The Netlify snapshot changed during the upload. Check the latest version before retrying.");
  }
  console.log("Published the ranked data to Netlify Blobs.");
} else {
  console.log("Local check complete. Pass --upload to send this dataset to Netlify.");
}
