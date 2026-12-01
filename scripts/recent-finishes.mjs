import { rename, writeFile } from "node:fs/promises";

export function recentFinishes(players) {
  return Object.fromEntries(Object.entries(players).map(([id, games]) => {
    const newest = games.toSorted((first, second) => Date.parse(second.playedAt) - Date.parse(first.playedAt));
    const results = seats => newest.filter(game => game.seats === seats && game.place >= 1 && game.place <= seats)
      .slice(0, 5).map(game => game.place);
    return [id, { classic4p: results(4), classic1v1: results(2) }];
  }));
}

export async function writeRecentFinishes(players, dist) {
  const target = new URL("recent-finishes.json", dist);
  const temporary = new URL(`.recent-finishes-${process.pid}.tmp`, dist);
  await writeFile(temporary, JSON.stringify(recentFinishes(players)));
  await rename(temporary, target);
}
