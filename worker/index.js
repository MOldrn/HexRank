const snapshotKey = "leaderboard-snapshot.js";
const recentFinishesKey = "recent-finishes.json";
const modes = ["classic4p", "classic1v1"];
const supportedBoardPairs = new Map([[1250, 1250], [2000, 2000], [3000, 2000], [4000, 2000]]);
const maxSnapshotBytes = 5_000_000;
const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day);
const isRating = value => Number.isSafeInteger(value) && value >= 0;
const validPlayer = id => typeof id === "string" && id.length > 0 && id.length <= 128 && id === id.toLowerCase();
const playerKey = id => `player-history/${encodeURIComponent(id)}.json`;

function validMatch(game) {
  return game && typeof game.playedAt === "string" && Number.isFinite(Date.parse(game.playedAt)) &&
    Number.isInteger(game.seats) && game.seats >= 1 && game.seats <= 12 &&
    Number.isInteger(game.place) && game.place >= 1 && game.place <= game.seats &&
    typeof game.duration === "string" && /^\d{2}(?::\d{2}){1,2}$/.test(game.duration) &&
    Array.isArray(game.players) && game.players.length <= 12 && game.players.every(name => typeof name === "string") &&
    (game.standings == null || (Array.isArray(game.standings) && game.standings.length === game.seats &&
      game.standings.every(entry => entry && typeof entry.name === "string" &&
        Number.isInteger(entry.place) && entry.place >= 1 && entry.place <= game.seats &&
        (entry.points === null || isRating(entry.points)))));
}

async function writeRecentFinishes(request, bucket) {
  if (!bucket) return new Response("History storage unavailable", { status: 503 });
  if (Number(request.headers.get("content-length")) > 500_000) {
    return new Response("Summary too large", { status: 413 });
  }
  const body = await request.text();
  if (body.length > 500_000) return new Response("Summary too large", { status: 413 });
  let summary;
  try {
    summary = JSON.parse(body);
  } catch {
    return new Response("Invalid summary JSON", { status: 400 });
  }
  const validPlaces = (places, seats) => Array.isArray(places) && places.length <= 5 &&
    places.every(place => Number.isInteger(place) && place >= 1 && place <= seats);
  if (!summary || typeof summary !== "object" || Array.isArray(summary) ||
      !Object.entries(summary).every(([id, results]) =>
        validPlayer(id) && results && validPlaces(results.classic4p, 4) && validPlaces(results.classic1v1, 2))) {
    return new Response("Invalid finish summary", { status: 422 });
  }
  await bucket.put(recentFinishesKey, body);
  return new Response(null, { status: 204 });
}

async function writePlayerHistories(request, bucket) {
  if (!bucket) return new Response("History storage unavailable", { status: 503 });
  if (Number(request.headers.get("content-length")) > 1_000_000) return new Response("History too large", { status: 413 });
  let profiles;
  try {
    const body = await request.text();
    if (body.length > 1_000_000) return new Response("History too large", { status: 413 });
    profiles = JSON.parse(body).profiles;
  } catch {
    return new Response("Invalid history JSON", { status: 400 });
  }
  if (!Array.isArray(profiles) || !profiles.length || profiles.length > 20 || !profiles.every(profile =>
    validPlayer(profile?.id) && Array.isArray(profile.games) && profile.games.length <= 40 && profile.games.every(validMatch)
  )) return new Response("Invalid history", { status: 422 });
  await Promise.all(profiles.map(({ id, games }) => bucket.put(playerKey(id), JSON.stringify(games))));
  return Response.json({ saved: profiles.length });
}

function validUpdate({ snapshot, history }) {
  return validDay(snapshot?.day) && Array.isArray(snapshot.flags) &&
    snapshot.flags.every(code => typeof code === "string" && /^[A-Z]{2}$/.test(code)) &&
    Array.isArray(snapshot.boards?.classic1v1?.players) &&
    supportedBoardPairs.get(snapshot.boards?.classic4p?.players?.length) === snapshot.boards.classic1v1.players.length &&
    modes.every(mode => {
      const board = snapshot.boards?.[mode];
      const expectedSource = mode === "classic4p" ? "Classic4P" : "Classic1v1/";
      return board?.source === `https://colonist.io/leaderboards/${expectedSource}` &&
        Number.isFinite(Date.parse(board.collectedAt)) && Array.isArray(board.players) &&
        board.players.every((player, index) => player?.rank === index + 1 &&
          typeof player.name === "string" && player.name.length > 0 && isRating(player.rating) &&
          isRating(player.games) && Number.isFinite(player.winRate) && player.winRate >= 0 && player.winRate <= 100 &&
          (player.country === null || (typeof player.country === "string" && /^[A-Z]{2}$/.test(player.country))) &&
          (player.division === null || ["Bronze", "Silver", "Gold", "Platinum", "Diamond"].includes(player.division))) &&
        new Set(board.players.map(player => player.name.toLowerCase())).size === board.players.length;
    }) && Array.isArray(history) && history.length > 0 && history.length <= 30 &&
    history.at(-1)?.day === snapshot.day && history.every((entry, index) =>
      validDay(entry?.day) && (!index || history[index - 1].day < entry.day) &&
      modes.every(mode => Array.isArray(entry.ratings?.[mode]) &&
        entry.ratings[mode].length <= Math.max(2000, snapshot.boards[mode].players.length) + 20 &&
        entry.ratings[mode].every(pair => Array.isArray(pair) && typeof pair[0] === "string" && isRating(pair[1]))
      ));
}

async function writeSnapshot(request, bucket) {
  if (!bucket) return new Response("Snapshot storage unavailable", { status: 503 });
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response("JSON required", { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > maxSnapshotBytes) {
    return new Response("Snapshot too large", { status: 413 });
  }
  let data;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > maxSnapshotBytes) return new Response("Snapshot too large", { status: 413 });
    data = JSON.parse(body);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  if (!data || !validUpdate(data)) return new Response("Invalid or incomplete standings", { status: 422 });

  const { snapshot, history } = data;
  const observedAt = new Date(Math.min(...modes.map(mode => Date.parse(snapshot.boards[mode].collectedAt)))).toISOString();
  const previous = await bucket.head(snapshotKey);
  if (previous?.customMetadata?.observedAt >= observedAt) {
    return Response.json({ observedAt: previous.customMetadata.observedAt });
  }
  const body = `const colonistSnapshot = ${JSON.stringify(snapshot)};\nconst colonistRatingHistory = ${JSON.stringify(history)};\n`;
  const result = await bucket.put(snapshotKey, body, {
    customMetadata: { observedAt },
    onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" }
  });
  if (!result) return new Response("Snapshot changed during upload", { status: 409 });
  return Response.json({ observedAt });
}

export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/api/leaderboard-snapshot" && request.method === "PUT") {
      // The owner-private Sites dispatch authenticates both visitors and the service caller.
      return writeSnapshot(request, env.BUCKET);
    }
    if (pathname === "/api/player-history") {
      if (request.method === "PUT") return writePlayerHistories(request, env.BUCKET);
      if (request.method !== "GET") return new Response(null, { status: 405 });
      const player = searchParams.get("player");
      if (!validPlayer(player)) return new Response("Invalid player", { status: 400 });
      const history = await env.BUCKET?.get(playerKey(player));
      return history ? new Response(history.body, {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }
      }) : new Response("No history saved", { status: 404 });
    }
    if (pathname === `/${recentFinishesKey}` && request.method === "PUT") {
      return writeRecentFinishes(request, env.BUCKET);
    }
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405 });
    const appRoute = /^(?:\/(?:leaderboard(?:\/.*)?|search\/?|(?:player|match)\/.+)|\/)$/;
    const path = appRoute.test(pathname) ? "/index.html" : pathname;
    if (path === `/${recentFinishesKey}`) {
      const saved = await env.BUCKET?.get(recentFinishesKey);
      if (saved) return new Response(request.method === "HEAD" ? null : saved.body, {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }
      });
    }
    if (path === `/${snapshotKey}` && env.BUCKET) {
      const saved = await env.BUCKET.get(snapshotKey);
      if (saved) return new Response(request.method === "HEAD" ? null : saved.body, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "private, no-store",
          "x-hexrank-observed-at": saved.customMetadata.observedAt }
      });
    }
    if (!Object.hasOwn(assets, path)) return new Response("Not found", { status: 404 });
    const { type, binary, content } = assets[path];
    const body = binary ? Uint8Array.from(atob(content), character => character.charCodeAt(0)) : content;
    return new Response(request.method === "HEAD" ? null : body, {
      headers: { "content-type": type, "cache-control": "private, no-cache" }
    });
  }
};
