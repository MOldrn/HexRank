const modes = {
  classic4p: { label: "Classic 4 Player", shortLabel: "4P", deltas: [19, 5, -7, -17], points: [10, 8, 6, 4] },
  classic1v1: { label: "Classic 1v1", shortLabel: "1v1", deltas: [14, -14], points: [15, 10] }
};

const defaultMode = "classic4p";

const roster = [
  ["BrickHarbor", "CA", 92, "rust"],
  ["PipTheory", "US", 83, "lime"],
  ["WheatCircuit", "DE", 105, "gold"],
  ["Timberline", "GB", 76, "green"],
  ["OreAndOrder", "NL", 69, "blue"],
  ["RoadNomad", "AU", 97, "rust"],
  ["HexVoyager", "CA", 82, "green"],
  ["HarborHopper", "US", 71, "blue"],
  ["QuietQuarry", "PL", 89, "gold"],
  ["PineLedger", "SE", 73, "lime"],
  ["StoneSignal", "FR", 69, "rust"],
  ["BarleyBeacon", "GB", 65, "gold"],
  ["PortParade", "ES", 54, "blue"],
  ["SheepShortcut", "NZ", 76, "green"],
  ["SettlerNorth", "NO", 52, "lime"],
  ["DiceOrchard", "BR", 76, "gold"],
  ["AmberPasture", "US", 61, "rust"],
  ["CoastCartel", "PT", 55, "blue"],
  ["CedarCrossing", "FI", 57, "green"],
  ["RollingReef", "MX", 48, "lime"],
  ["QuarryTide", "BE", 42, "blue"],
  ["SiloSkipper", "DK", 51, "gold"],
  ["MossMerchant", "IE", 50, "green"],
  ["RedwoodRelay", "HR", 45, "rust"]
];

const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const liveBoards = typeof colonistSnapshot === "undefined" ? null : colonistSnapshot.boards;
const trackedRankings = liveBoards ? colonistSnapshot.tracked ?? {} : {};
const trackedCountry = id => Object.values(trackedRankings[id]?.modes ?? {}).find(stats => stats.country)?.country ?? null;
const knownFlags = new Set(liveBoards ? colonistSnapshot.flags : roster.map(([, country]) => country));
const players = liveBoards ? [
  ...new Map(Object.values(liveBoards).flatMap(board => board.players.map((player, index) => {
    const id = player.name.toLowerCase();
    return [id, { id, name: player.name, country: player.country ?? trackedCountry(id), color: roster[index % roster.length][3] }];
  }))).values()
] : roster.map(([name, country, , color]) => ({ id: name.toLowerCase(), name, country, color }));
const playersById = new Map(players.map(player => [player.id, player]));
if (liveBoards && typeof trackedPlayerNames !== "undefined") {
  for (const [index, name] of trackedPlayerNames.entries()) {
    const id = name.toLowerCase();
    if (playersById.has(id)) continue;
    const player = { id, name, country: trackedCountry(id), color: roster[index % roster.length][3] };
    players.push(player);
    playersById.set(id, player);
  }
}
const matches = new Map();

function sampleLeague(modeKey) {
  const isFourPlayer = modeKey === defaultMode;
  const { deltas, points } = modes[modeKey];
  const playersPerMatch = points.length;
  const rankings = players.map((player, index) => {
    const order = isFourPlayer ? index : index * 7 % roster.length;
    return {
      ...player,
      targetGames: isFourPlayer ? roster[index][2] : 38 + (index * 17) % 64,
      skill: (roster.length - order) / 180,
      rating: (isFourPlayer ? 1770 : 1860) - order * 7,
      matches: []
    };
  });
  let seed = isFourPlayer ? 943 : 72313;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function play(round, group, entrants) {
    const id = `${isFourPlayer ? "g" : "duel"}${round}-${group}`;
    const playedAt = new Date(Date.UTC(2026, 7, 1 + Math.floor(round * 0.8), group + (isFourPlayer ? 0 : 12)));
    const results = entrants
      .map(player => ({ player, performance: random() + player.skill }))
      .sort((a, b) => b.performance - a.performance)
      .map(({ player }, position) => {
        player.rating += deltas[position];
        const result = {
          playerId: player.id, place: position + 1, points: points[position],
          delta: deltas[position], rating: player.rating
        };
        player.matches.push({ matchId: id, mode: modeKey, playedAt, ...result });
        return result;
      });
    matches.set(id, { id, mode: modeKey, playedAt, results });
  }
  const lastRound = Math.max(...rankings.map(player => player.targetGames));
  for (let round = 0; round < lastRound; round++) {
    const entrants = rankings.filter(player => player.targetGames > lastRound - 1 - round);
    for (let i = entrants.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [entrants[i], entrants[j]] = [entrants[j], entrants[i]];
    }
    for (let start = 0; start + playersPerMatch <= entrants.length; start += playersPerMatch) {
      play(round, start / playersPerMatch, entrants.slice(start, start + playersPerMatch));
    }
  }
  rankings.sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
  const countryRanks = new Map();
  rankings.forEach((player, index) => {
    player.rank = index + 1;
    player.countryRank = (countryRanks.get(player.country) ?? 0) + 1;
    countryRanks.set(player.country, player.countryRank);
    player.games = player.matches.length;
    player.wins = player.matches.filter(result => result.place === 1).length;
    player.losses = player.games - player.wins;
    player.winRate = 100 * player.wins / player.games;
    player.recent = player.matches.slice(-5).reverse();
    player.division = player.rating >= 1910 ? "Diamond" : player.rating >= 1800 ? "Platinum" : player.rating >= 1700 ? "Gold" : "Silver";
  });
  return { rankings, byPlayer: new Map(rankings.map(player => [player.id, player])) };
}

function winTotals({ games, winRate }) {
  // The published win percentage is rounded to one decimal place.
  const minWins = Math.max(0, Math.ceil(games * (winRate - 0.05) / 100 - 1e-9));
  const maxWins = Math.min(games, Math.ceil(games * (winRate + 0.05) / 100 - 1e-9) - 1);
  const wins = minWins === maxWins ? minWins : null;
  return { wins, losses: wins === null ? null : games - wins };
}

function snapshotLeague(board) {
  const countryRanks = new Map();
  const rankings = board.players.map(player => {
    const country = player.country;
    const countryRank = country && country !== "ZZ" ? (countryRanks.get(country) ?? 0) + 1 : null;
    if (countryRank !== null) countryRanks.set(country, countryRank);
    return {
      ...playersById.get(player.name.toLowerCase()), ...player, countryRank, ...winTotals(player)
    };
  });
  return { rankings, byPlayer: new Map(rankings.map(player => [player.id, player])) };
}

const leagues = Object.fromEntries(Object.keys(modes).map(key => [
  key, liveBoards ? snapshotLeague(liveBoards[key]) : sampleLeague(key)
]));
function snapshotProfileStats(id, mode, snapshot) {
  const board = snapshot?.boards[mode] ?? liveBoards[mode];
  let boardStats = leagues[mode].byPlayer.get(id);
  if (snapshot) {
    const index = board.players.findIndex(player => player.name.toLowerCase() === id);
    const player = board.players[index];
    boardStats = player && {
      ...player, ...winTotals(player),
      countryRank: player.country && player.country !== "ZZ"
        ? board.players.slice(0, index + 1).filter(row => row.country === player.country).length : null
    };
  }
  const tracked = (snapshot ? snapshot.tracked : trackedRankings)?.[id];
  const stats = tracked?.modes[mode];
  if (!Number.isFinite(stats?.rating) ||
      (boardStats && Date.parse(board.collectedAt) > Date.parse(tracked.collectedAt))) return boardStats;
  return { ...stats, ...winTotals(stats) };
}
const regions = new Intl.DisplayNames(["en"], { type: "region" });
const percent = value => `${value.toFixed(1)}%`;
const formatDate = value => dateFormat.format(value);
