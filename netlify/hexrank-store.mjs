export const storeName = "hexrank";
export const snapshotKey = "leaderboard-snapshot.js";
export const recentKey = "recent-finishes.json";

export function validPlayerId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 128 && id === id.toLowerCase();
}

export function playerHistoryKey(id) {
  return `player-history/${encodeURIComponent(id)}.json`;
}
