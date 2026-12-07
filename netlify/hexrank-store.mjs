export const storeName = "hexrank";
export const snapshotKey = "leaderboard-snapshot.js";
export const recentKey = "recent-finishes.json";

export function validPlayerId(id) {
  return typeof id === "string" && id.length > 0 && id.length <= 128 && id === id.toLowerCase();
}

export function playerHistoryKey(id) {
  return `player-history/${encodeURIComponent(id)}.json`;
}

export function validBestSeasons(bestSeasons) {
  return bestSeasons && typeof bestSeasons === "object" && !Array.isArray(bestSeasons) &&
    Object.entries(bestSeasons).every(([mode, best]) =>
      ["classic4p", "classic1v1"].includes(mode) && typeof best?.label === "string" &&
      (best.division === null ? /^#[1-9]\d{0,8}$/.test(best.label)
        : Boolean(best.division) && best.label.match(/^(Bronze|Silver|Gold|Platinum|Diamond)(?: [IVX]+)?$/)?.[1] === best.division) &&
      Number.isInteger(best.season) && best.season > 0 && best.season <= 999);
}
