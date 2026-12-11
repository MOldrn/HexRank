import { getStore } from "@netlify/blobs";
import { playerHistoryKey, recentKey, snapshotKey, storeName, validPlayerId } from "../hexrank-store.mjs";

export const config = {
  path: ["/leaderboard-snapshot.js", "/recent-finishes.json", "/api/player-history"]
};

export default async function rankedData(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const { pathname, searchParams } = new URL(request.url);
  let key;
  if (pathname === "/api/player-history") {
    const id = searchParams.get("player");
    if (!validPlayerId(id)) return new Response("Invalid player", { status: 400 });
    key = playerHistoryKey(id);
  } else if (pathname === "/" + snapshotKey) {
    key = snapshotKey;
  } else if (pathname === "/" + recentKey) {
    key = recentKey;
  } else {
    return new Response(null, { status: 404 });
  }

  const playerHistory = pathname === "/api/player-history";
  const profileView = playerHistory && searchParams.get("view") === "profile";
  const fresh = (profileView || key === snapshotKey) && searchParams.get("fresh") === "1";
  const store = getStore(storeName);
  const profile = profileView ? await store.getWithMetadata(key, {
    type: "json", ...(fresh ? { consistency: "strong" } : {})
  }) : null;
  const stored = profileView ? profile && JSON.stringify({
    games: profile.data, bestSeasons: profile.metadata?.bestSeasons
  }) : await store.get(key, fresh ? { consistency: "strong" } : undefined);
  if (stored === null && !playerHistory) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  return new Response(request.method === "HEAD" ? null : (stored ?? (profileView ? '{"games":[]}' : "[]")), {
    headers: {
      "Cache-Control": fresh || stored === null ? "no-store" : "public, max-age=60",
      "Netlify-CDN-Cache-Control": fresh || stored === null ? "no-store" : "public, s-maxage=300",
      ...(playerHistory ? { "Netlify-Vary": "query=player|view|fresh" }
        : key === snapshotKey ? { "Netlify-Vary": "query=fresh" } : {}),
      "Content-Type": key === snapshotKey ? "text/javascript; charset=utf-8" : "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
