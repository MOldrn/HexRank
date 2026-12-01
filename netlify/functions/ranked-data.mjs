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
  const stored = await getStore(storeName).get(key);
  if (stored === null && !playerHistory) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  return new Response(request.method === "HEAD" ? null : (stored ?? "[]"), {
    headers: {
      "Cache-Control": stored === null ? "no-store" : "public, max-age=60",
      "Netlify-CDN-Cache-Control": stored === null ? "no-store" : "public, s-maxage=300",
      ...(playerHistory ? { "Netlify-Vary": "query=player" } : {}),
      "Content-Type": key === snapshotKey ? "text/javascript; charset=utf-8" : "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
