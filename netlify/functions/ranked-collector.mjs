import { getStore } from "@netlify/blobs";
import { verify } from "node:crypto";
import { collectorMessage } from "../collector-auth.mjs";
import { playerHistoryKey, recentKey, snapshotKey, storeName, validBestSeasons, validPlayerId } from "../hexrank-store.mjs";
import { supportedBoardSizes } from "../../scripts/leaderboard-limits.mjs";

export const config = { path: "/api/ranked-collector" };

const stateKey = "collector/state.json";
const modeSeats = { classic4p: 4, classic1v1: 2 };
const maxStandingsBytes = 4_000_000;
const headers = { "Cache-Control": "no-store" };

function isAuthorized(request, body) {
  const key = process.env.HEXRANK_COLLECTOR_PUBLIC_KEY;
  const timestamp = request.headers.get("X-HexRank-Time") ?? "";
  const signature = request.headers.get("X-HexRank-Signature") ?? "";
  if (!key || !/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) > 300_000 ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const message = collectorMessage(request.method, new URL(request.url).pathname, timestamp, body);
  return verify(null, message, key, Buffer.from(signature, "base64url"));
}

function validStandings(snapshot, ratings) {
  return /^\d{4}-\d{2}-\d{2}$/.test(snapshot?.day ?? "") &&
    Array.isArray(snapshot.flags) && snapshot.flags.every(flag => /^[A-Z]{2}$/.test(flag)) &&
    supportedBoardSizes(snapshot.boards) &&
    Object.keys(modeSeats).every(mode => {
      const board = snapshot.boards?.[mode];
      return Number.isFinite(Date.parse(board?.collectedAt)) && Array.isArray(board?.players) &&
        board.players.every((player, index) => player?.rank === index + 1 &&
          typeof player.name === "string" && Number.isSafeInteger(player.rating) &&
          Number.isSafeInteger(player.games) && Number.isFinite(player.winRate) &&
          (player.country === null || /^[A-Z]{2}$/.test(player.country)) &&
          (player.division === null || /^(Bronze|Silver|Gold|Platinum|Diamond)$/.test(player.division)));
    }) && Array.isArray(ratings) && ratings.length > 0 && ratings.length <= 30 &&
    ratings.at(-1)?.day === snapshot.day;
}

async function saveStandings(store, { snapshot, ratings }) {
  if (!validStandings(snapshot, ratings)) return false;
  const observedAt = Math.min(...Object.values(snapshot.boards).map(board => Date.parse(board.collectedAt)));
  const existing = await store.getMetadata(snapshotKey, { consistency: "strong" });
  if (existing?.metadata?.observedAt >= observedAt) return true;
  const result = await store.set(snapshotKey,
    `const colonistSnapshot = ${JSON.stringify(snapshot)};\nconst colonistRatingHistory = ${JSON.stringify(ratings)};\n`, {
      metadata: { observedAt }, ...(existing ? { onlyIfMatch: existing.etag } : { onlyIfNew: true })
    });
  return result.modified;
}

function validGame(game) {
  return Number.isFinite(Date.parse(game?.playedAt)) && Number.isInteger(game?.seats) && game.seats >= 1 && game.seats <= 12 &&
    Number.isInteger(game.place) && game.place >= 1 && game.place <= game.seats && typeof game.duration === "string" &&
    Array.isArray(game.players) && game.players.every(name => typeof name === "string") &&
    (game.standings == null || (Array.isArray(game.standings) && game.standings.length === game.seats &&
      game.standings.every(entry => typeof entry?.name === "string" && Number.isInteger(entry.place) &&
        entry.place >= 1 && entry.place <= game.seats && (entry.points === null || Number.isInteger(entry.points)))));
}

async function saveHistories(store, { profiles }) {
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 30 ||
      !profiles.every(profile => validPlayerId(profile?.id) && Array.isArray(profile.games) &&
        profile.games.length <= 40 && profile.games.every(validGame) &&
        (profile.bestSeasons === undefined ? profile.games.length > 0 : validBestSeasons(profile.bestSeasons)))) return false;
  const withGames = profiles.filter(({ games }) => games.length);
  const recent = withGames.length ? (await store.get(recentKey, { type: "json", consistency: "strong" })) ?? {} : null;
  for (const { id, games } of withGames) {
    const newest = games.toSorted((first, second) => Date.parse(second.playedAt) - Date.parse(first.playedAt));
    Object.defineProperty(recent, id, { enumerable: true, configurable: true, writable: true,
      value: Object.fromEntries(Object.entries(modeSeats).map(([mode, seats]) =>
        [mode, newest.filter(game => game.seats === seats).slice(0, 5).map(game => game.place)])) });
  }
  await Promise.all(profiles.map(async ({ id, games, bestSeasons }) => {
    const key = playerHistoryKey(id);
    if (!games.length) {
      const previous = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
      await store.setJSON(key, previous?.data ?? [], { metadata: { ...previous?.metadata, bestSeasons } });
      return;
    }
    const existing = bestSeasons === undefined ? await store.getMetadata(key, { consistency: "strong" }) : null;
    const metadata = bestSeasons === undefined ? existing?.metadata : { bestSeasons };
    await store.setJSON(key, games, { metadata });
  }));
  if (recent) await store.setJSON(recentKey, recent);
  return true;
}

export default async function collector(request) {
  if (request.method !== "GET" && request.method !== "PUT") return new Response(null, { status: 405, headers });
  if (Number(request.headers.get("Content-Length")) > maxStandingsBytes) return new Response(null, { status: 413, headers });
  const body = request.method === "PUT" ? await request.text() : "";
  const bytes = Buffer.byteLength(body);
  if (bytes > maxStandingsBytes) return new Response(null, { status: 413, headers });
  if (!isAuthorized(request, body)) return new Response(null, { status: 401, headers });
  const store = getStore(storeName);
  if (request.method === "GET") {
    return Response.json((await store.get(stateKey, { type: "json", consistency: "strong" })) ?? {}, { headers });
  }
  let payload;
  try { payload = JSON.parse(body); } catch { return new Response(null, { status: 400, headers }); }
  if (payload?.kind !== "standings" && bytes > 3_000_000) return new Response(null, { status: 413, headers });
  if (payload?.kind === "standings" && await saveStandings(store, payload)) return new Response(null, { status: 204, headers });
  if (payload?.kind === "matches" && await saveHistories(store, payload)) return new Response(null, { status: 204, headers });
  if (payload?.kind === "state" && (payload.cursor === "" || validPlayerId(payload.cursor)) &&
      Number.isSafeInteger(payload.cooldown) && payload.cooldown >= 0) {
    await store.setJSON(stateKey, { cursor: payload.cursor, cooldown: payload.cooldown });
    return new Response(null, { status: 204, headers });
  }
  return new Response(null, { status: 422, headers });
}
