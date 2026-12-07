import { mkdir, open, readFile, rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";
import { chromium } from "playwright";
import { writeRecentFinishes } from "./recent-finishes.mjs";
import { declineOptionalCookies } from "./colonist-profile.mjs";

const dist = new URL("../dist/", import.meta.url);
const data = new URL("../data/", import.meta.url);
const snapshot = vm.runInNewContext(
  (await readFile(new URL("leaderboard-snapshot.js", dist), "utf8")) + "\ncolonistSnapshot"
);
const modes = ["classic1v1", "classic4p"];
const trackedOnly = process.argv.includes("--tracked");
const trackedNames = await readOptional(new URL("tracked-players.js", dist), contents =>
  vm.runInNewContext(contents + "\ntrackedPlayerNames"), []);
const requestedMode = process.argv.find(arg => arg.startsWith("--mode="))?.split("=")[1];
const requestedPlayer = process.argv.find(arg => arg.startsWith("--player="))?.slice("--player=".length).trim().toLowerCase();
const selectionPath = process.argv.find(arg => arg.startsWith("--players-file="))?.slice("--players-file=".length);
const selection = selectionPath ? new Set(JSON.parse(await readFile(selectionPath, "utf8"))) : null;
const backfill = process.argv.includes("--backfill");
const bestSeasonsOnly = process.argv.includes("--best-seasons-only");
const directProfiles = process.argv.includes("--direct-profiles");
if (requestedMode && !modes.includes(requestedMode)) throw new Error("Use --mode=classic4p or --mode=classic1v1");
const maxProfiles = Number(process.argv.find(arg => arg.startsWith("--max-profiles="))?.split("=")[1] ?? Infinity);
if (!(maxProfiles > 0) || (Number.isFinite(maxProfiles) && !Number.isSafeInteger(maxProfiles))) {
  throw new Error("--max-profiles must be a positive integer");
}
const cohort = new Set(modes.flatMap(mode => snapshot.boards[mode].players.map(player => player.name.toLowerCase())));
for (const name of trackedNames) cohort.add(name.toLowerCase());
const historyLimit = Number(process.argv.find(arg => arg.startsWith("--history-limit="))?.split("=")[1] ?? 20);
if (![20, 40].includes(historyLimit)) throw new Error("--history-limit must be 20 or 40");
const intervalMs = 4000;
const published = new URL("match-history.js", dist);
const bestSeasonSnapshot = new URL("best-seasons.js", dist);
const checkpoint = new URL(`.capture-history-${historyLimit}-${snapshot.day}.json`, data);
const cooldown = new URL(".capture-history-cooldown.json", data);
const backfillSuffix = historyLimit === 20 ? "" : "-40";
const unavailablePath = new URL(`.capture-history-backfill${backfillSuffix}-unavailable.json`, data);
const backfillStatus = new URL(`.capture-history-backfill${backfillSuffix}-status.json`, data);
const matchesByPlayer = new Map();
const standingsByMatch = new Map();
let reusedStandings = 0;

function rememberStandings(game) {
  if (game.id && game.standings?.length === game.seats &&
      game.standings.every(entry => Number.isInteger(entry.points))) {
    standingsByMatch.set(game.id, game.standings);
  }
}

async function saveJson(url, contents) {
  const temporary = new URL(url.href + `.${process.pid}.tmp`);
  const file = await open(temporary, "w");
  try {
    await file.writeFile(contents);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, url);
}

async function readOptional(url, parse, fallback) {
  try {
    return parse(await readFile(url, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return fallback;
  }
}

function readGame({ date, rank, players, duration, replay }) {
  const [_, month, day, year, hour, minute] = date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}), (\d{1,2}):(\d{2})$/) ?? [];
  const [place, seats] = rank.split("/").map(Number);
  if (!year || !Number.isInteger(place) || !Number.isInteger(seats) || place < 1 || place > seats ||
      !/^\d{2}(?::\d{2}){1,2}$/.test(duration)) {
    throw new Error("Unexpected public match row");
  }
  const playedAt = new Date(Date.UTC(year, month - 1, day, hour, minute)).toISOString();
  const replayUrl = replay ? new URL(replay) : null;
  const id = replayUrl?.origin === "https://colonist.io" && replayUrl.pathname === "/replay"
    ? replayUrl.searchParams.get("gameId") : null;
  return { playedAt, place, seats, players, duration, ...(/^\d+$/.test(id ?? "") ? { id } : {}) };
}

function readStandings(rows, game) {
  const standings = rows.map(([name, rankText = "", pointsText = ""]) => {
    const [place, seats] = rankText.split("/").map(Number);
    const points = pointsText.match(/^(\d+)(?:\s*\/\s*\d+)?$/)?.[1];
    if (!name || seats !== game.seats || !Number.isInteger(place) || place < 1 || place > seats) return null;
    return { name, place, points: points === undefined ? null : Number(points) };
  });
  return standings.length === game.seats && standings.every(Boolean) ? standings : null;
}

async function readBestSeasons(profile, timeout = 3500) {
  const heading = profile.getByRole("heading", { name: "Best Seasons", exact: true });
  if (!(await heading.waitFor({ timeout }).then(() => true, () => false))) return null;
  return heading.evaluate(element => {
    const modes = new Map([["4 Players", "classic4p"], ["1v1", "classic1v1"]]);
    const sections = element.closest("section")?.querySelectorAll("button") ?? [];
    return Object.fromEntries([...sections].flatMap(button => {
      const mode = modes.get(button.firstElementChild?.textContent.trim());
      const badge = button.firstElementChild?.nextElementSibling;
      const label = badge?.querySelector("img[alt]")?.alt.trim() || badge?.textContent.trim();
      const division = label?.match(/^(Bronze|Silver|Gold|Platinum|Diamond)(?: [IVX]+)?$/)?.[1] ?? null;
      const position = /^#[1-9]\d{0,8}$/.test(label);
      const season = Number(button.lastElementChild?.textContent.trim().match(/^S(\d{1,3})$/)?.[1]);
      return mode && (division || position) && season > 0 ? [[mode, { division, label, season }]] : [];
    }));
  });
}

async function collectPlayer(page, name, isPaused, direct = false) {
  const dialog = direct ? page.locator("body") : page.getByRole("dialog");
  const username = page.locator("tbody").getByText(name, { exact: true }).first();
  const advanceLeaderboard = () => page.evaluate(() => {
    const rows = document.querySelectorAll("tbody tr");
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      const text = row.cells[0]?.textContent.trim() ?? "";
      if (!/^#\s*[\d,]+$/.test(text) || !row.getClientRects().length) continue;
      row.scrollIntoView({ block: "start" });
      return text;
    }
    return "";
  });
  let stalled = 0;
  let lastRank = "";
  for (let attempt = 0; !direct && attempt < 36 && stalled < 3 && !(await username.count()); attempt++) {
    if (isPaused()) throw new Error("Colonist rate limit");
    const rank = await advanceLeaderboard();
    stalled = rank === lastRank ? stalled + 1 : 0;
    lastRank = rank;
    await page.waitForTimeout(550);
  }
  const search = page.getByPlaceholder("Search Player");
  try {
    if (direct) {
      const source = `https://colonist.io/profile/${encodeURIComponent(name)}`;
      const response = await page.goto(source, { waitUntil: "domcontentloaded", timeout: 30000 });
      if (!response?.ok() || page.url() !== source) throw new Error("Public profile could not be opened");
    } else {
      if (!(await username.count())) await search.fill(name, { timeout: 3000 });
      await username.click({ timeout: 4000 });
    }
    const best = await readBestSeasons(dialog);
    if (best && !isPaused()) bestSeasons.set(name.toLowerCase(), best);
    const historyButton = dialog.getByRole("button", { name: "History", exact: true });
    if (direct) await declineOptionalCookies(page);
    try {
      await historyButton.click({ timeout: 6000 });
    } catch (error) {
      if (!direct || !(await declineOptionalCookies(page))) throw error;
      await historyButton.click({ timeout: 6000 });
    }
    await dialog.getByText("Duration", { exact: true }).waitFor({ timeout: 8000 });
    await dialog.getByText(`${name}'s History`, { exact: true }).waitFor({ timeout: 3000 });
    const history = dialog.getByRole("table").first();
    const rows = history.locator(":scope > tbody > tr");
    await rows.first().waitFor({ timeout: 8000 });
    const entries = await rows.evaluateAll((elements, limit) => elements.map((row, rowIndex) => {
      const [date, rank, opponents, duration, replay] = row.cells;
      if (!duration) return null;
      return { rowIndex, date: date.innerText.trim(), rank: rank.innerText.trim(),
        players: [...opponents.querySelectorAll("span[tabindex]")].map(player => player.innerText.trim()).filter(Boolean),
        duration: duration.innerText.trim(), replay: replay?.querySelector("a[href]")?.href };
    }).filter(Boolean).slice(0, limit), historyLimit);
    const games = entries.map(readGame);
    for (const [index, game] of games.entries()) {
      if (isPaused()) break;
      const cached = standingsByMatch.get(game.id);
      if (cached?.length === game.seats && cached.some(entry =>
        entry.name.toLowerCase() === name.toLowerCase() && entry.place === game.place)) {
        game.standings = cached;
        reusedStandings++;
        continue;
      }
      const { rowIndex } = entries[index];
      const trigger = rows.nth(rowIndex).locator(":scope > td").first();
      const tables = rows.nth(rowIndex + 1).locator("table");
      const table = tables.filter({ has: page.getByRole("columnheader", { name: "VP", exact: true }) }).last();
      let opened = false;
      try {
        await trigger.click({ timeout: 5000 }).catch(async error => {
          if (!direct || !(await declineOptionalCookies(page))) throw error;
          await trigger.click({ timeout: 5000 });
        });
        opened = true;
        await table.getByRole("columnheader", { name: "VP", exact: true }).waitFor({ timeout: 3000 });
        const columns = await table.evaluate(detail => [...detail.tBodies[0].rows]
          .filter(row => row.cells.length >= 3)
          .map(row => [...row.cells].slice(0, 3).map(cell => cell.innerText.trim())));
        game.standings = readStandings(columns, game);
        rememberStandings(game);
      } catch (error) {
        console.warn(`Could not read standings for ${name}, game ${index + 1}: ${error.message.split("\n")[0]}`);
      }
      if (opened && await tables.count()) {
        try {
          await trigger.click({ timeout: 5000 });
        } catch (error) {
          console.warn(`Could not close standings for ${name}, game ${index + 1}: ${error.message.split("\n")[0]}`);
          break;
        }
      }
    }
    return games.sort((a, b) => b.playedAt.localeCompare(a.playedAt));
  } finally {
    if (!direct) {
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      if (await close.isVisible()) await close.click({ timeout: 3000 });
      await dialog.waitFor({ state: "hidden", timeout: 3000 });
      if (await search.inputValue()) await search.fill("");
    }
  }
}

await mkdir(data, { recursive: true });
for (const entry of await readOptional(checkpoint, JSON.parse, [])) matchesByPlayer.set(...entry);
const earlier = await readOptional(published, contents => vm.runInNewContext(contents + "\ncolonistMatchHistory"), { players: {} });
const previous = earlier.players;
const savedBestSeasons = await readOptional(bestSeasonSnapshot,
  contents => vm.runInNewContext(contents + "\n;localBestSeasons"), {});
const bestSeasons = new Map(Object.entries({ ...earlier.bestSeasons, ...savedBestSeasons }));

function saveBestSeasons() {
  return saveJson(bestSeasonSnapshot, `const localBestSeasons = ${JSON.stringify(Object.fromEntries(bestSeasons))};\n`);
}

async function backfillBestSeasons() {
  const names = new Map([...Object.values(snapshot.boards).flatMap(board => board.players.map(player => player.name)),
    ...trackedNames].map(name => [name.toLowerCase(), name]));
  const pending = [...names].filter(([id]) => !bestSeasons.has(id) && (!requestedPlayer || requestedPlayer === id) &&
    (!selection || selection.has(id))).slice(0, maxProfiles);
  const statusPath = new URL(".best-seasons-progress.json", data);
  const remaining = () => [...names.keys()].filter(id => !bestSeasons.has(id)).length;
  const failures = new Set();
  let unsaved = 0;
  let resumeAt = await readOptional(cooldown, JSON.parse, 0);

  async function saveProgress() {
    if (unsaved) {
      await saveBestSeasons();
      unsaved = 0;
    }
    const status = { total: names.size, checked: names.size - remaining(), unavailable: [...failures], resumeAt };
    await saveJson(statusPath, JSON.stringify(status));
    console.log(`Best Seasons checked: ${status.checked}/${status.total}. ${failures.size} unavailable this pass.`);
  }

  if (!pending.length) {
    await saveProgress();
    return;
  }
  const browser = await chromium.launch({ channel: process.env.HEXRANK_BROWSER_CHANNEL || "chrome" });
  try {
    const page = await browser.newPage({ locale: "en-US", timezoneId: "UTC" });
    page.on("response", response => {
      if (new URL(response.url()).origin !== "https://colonist.io" || response.status() !== 429) return;
      const retryAfter = response.headers()["retry-after"];
      const retryAt = /^\d+$/.test(retryAfter ?? "") ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      resumeAt = Math.max(resumeAt, Number.isFinite(retryAt) ? retryAt : Date.now() + 10 * 60_000);
    });

    for (let pass = 0; pass < 2; pass++) {
      const batch = pass === 0 ? pending : pending.filter(([id]) => failures.has(id));
      for (const [id, name] of batch) {
        while (true) {
          if (resumeAt > Date.now()) {
            await saveJson(cooldown, JSON.stringify(resumeAt));
            await saveProgress();
            console.log(`Colonist rate limit. Resuming at ${new Date(resumeAt).toISOString()}.`);
            await delay(resumeAt - Date.now());
          }
          resumeAt = 0;
          try {
            const url = `https://colonist.io/profile/${encodeURIComponent(name)}`;
            const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
            if (!response?.ok() || page.url() !== url) throw new Error(`Profile HTTP ${response?.status() ?? "unknown"}`);
            const best = await readBestSeasons(page.locator("body"), 7500);
            if (!best) throw new Error("Best Seasons was unavailable");
            if (!resumeAt) {
              bestSeasons.set(id, best);
              failures.delete(id);
              unsaved++;
            }
          } catch (error) {
            if (!resumeAt) {
              failures.add(id);
              console.warn(`Could not read Best Seasons for ${name}: ${error.message.split("\n")[0]}`);
            }
          }
          if (unsaved >= 20) await saveProgress();
          if (!resumeAt) break;
        }
        await delay(intervalMs);
      }
    }
  } finally {
    await browser.close();
    await saveProgress();
  }
}

if (bestSeasonsOnly) {
  await backfillBestSeasons();
  process.exit(0);
}
for (const games of [...Object.values(previous), ...matchesByPlayer.values()]) {
  for (const game of games) rememberStandings(game);
}
const depth = new Map(Object.entries(earlier.depth ?? {}));
if (historyLimit === 20) {
  for (const [id, games] of Object.entries(previous)) {
    if (games.length > historyLimit || depth.get(id) === 40) matchesByPlayer.set(id, games);
  }
}
const previousDay = earlier.collectedAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zagreb" })
  .format(new Date(earlier.collectedAt)) : "";
const refreshedDay = id => earlier.refreshed?.[id] ?? (previous[id]?.length >= historyLimit ? previousDay : "");
const until = await readOptional(cooldown, JSON.parse, 0);
const unavailable = new Map(backfill ? await readOptional(unavailablePath, JSON.parse, []) : []);
const completeStandings = games => games?.length > 0 && games.every(game => game.standings?.length === game.seats);
const completeHistory = (id, games) => completeStandings(games) &&
  (historyLimit === 20 || games.length >= historyLimit || depth.get(id) === historyLimit);

function needsHistory(name) {
  const id = name.toLowerCase();
  const games = matchesByPlayer.get(id) ?? (Object.hasOwn(previous, id) ? previous[id] : undefined);
  const hasStandings = games?.some(game => Array.isArray(game.standings));
  if (backfill) return !completeHistory(id, games) && (unavailable.get(id) ?? 0) < 2;
  if (requestedPlayer === id || (directProfiles && selection?.has(id))) return true;
  return (!bestSeasons.has(id) && !matchesByPlayer.has(id)) ||
    !hasStandings || (!matchesByPlayer.has(id) && refreshedDay(id) !== snapshot.day);
}

async function collectPending() {
  let boards = trackedOnly ? [] : (requestedMode ? [requestedMode] : modes).map(mode => snapshot.boards[mode]);
  if (backfill && !requestedMode) {
    const coverage = board => board.players.filter(({ name }) =>
      (matchesByPlayer.get(name.toLowerCase()) ?? previous[name.toLowerCase()])?.length).length;
    boards.sort((a, b) => coverage(a) - coverage(b));
  }
  if (trackedOnly || !requestedMode) {
    const boardedIds = new Set(boards.flatMap(board => board.players.map(player => player.name.toLowerCase())));
    const extraPlayers = trackedNames.filter(name => !boardedIds.has(name.toLowerCase())).map(name => ({ name }));
    if (extraPlayers.length) boards.unshift({ direct: true, players: extraPlayers });
  }
  if (directProfiles) {
    const players = new Map(boards.flatMap(board =>
      board.players.map(player => [player.name.toLowerCase(), player])));
    boards = [{ direct: true, players: [...players.values()] }];
  }
  const selected = ({ name }) => (!requestedPlayer || name.toLowerCase() === requestedPlayer) &&
    (!selection || selection.has(name.toLowerCase()));
  if (requestedPlayer && !boards.some(board => board.players.some(selected))) {
    throw new Error("Requested player is outside the selected leaderboard snapshots");
  }
  if (!boards.some(board => board.players.some(player => selected(player) && needsHistory(player.name)))) return;
  const browser = await chromium.launch({ channel: process.env.HEXRANK_BROWSER_CHANNEL || "chrome" });
  let resumeAt = 0;
  let attempted = 0;
  let collected = 0;
  try {
    const page = await browser.newPage({
      locale: "en-US", timezoneId: "UTC",
      ...(boards.some(board => board.direct) ? { viewport: { width: 1440, height: 1200 } } : {})
    });
    page.on("response", response => {
      if (new URL(response.url()).origin !== "https://colonist.io" || response.status() !== 429) return;
      const retryAfter = response.headers()["retry-after"];
      const retryAt = /^\d+$/.test(retryAfter ?? "") ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      resumeAt = Math.max(resumeAt, Number.isFinite(retryAt) ? retryAt : Date.now() + 10 * 60_000);
    });
    const groups = backfill ? [false, true] : [null];
    for (const { board, existing } of groups.flatMap(existing => boards.map(board => ({ board, existing })))) {
      if (resumeAt || attempted >= maxProfiles) break;
      const pending = board.players.filter(player =>
        selected(player) && needsHistory(player.name) &&
        (existing === null || Boolean((matchesByPlayer.get(player.name.toLowerCase()) ??
          previous[player.name.toLowerCase()])?.length) === existing));
      if (!pending.length) continue;
      if (!board.direct) {
        const response = await page.goto(board.source, { waitUntil: "domcontentloaded", timeout: 30000 });
        if (!response?.ok()) throw new Error(`Leaderboard HTTP status ${response?.status() ?? "unknown"}`);
        await page.locator("tbody tr").first().waitFor({ timeout: 15000 });
      }
      for (const { name } of pending) {
        if (resumeAt || attempted >= maxProfiles) break;
        if (backfill && !needsHistory(name)) continue;
        attempted++;
        const id = name.toLowerCase();
        try {
          const games = await collectPlayer(page, name, () => Boolean(resumeAt), board.direct);
          if (resumeAt) break;
          const saved = new Map((matchesByPlayer.get(id) ?? previous[id] ?? [])
            .filter(game => game.id && game.standings).map(game => [game.id, game.standings]));
          for (const game of games) {
            if (!game.standings && saved.has(game.id)) game.standings = saved.get(game.id);
          }
          if (games.length || !previous[id]?.length) matchesByPlayer.set(id, games);
          if (!resumeAt && completeStandings(games)) depth.set(id, historyLimit);
          if (backfill && !resumeAt) {
            if (completeHistory(id, games)) unavailable.delete(id);
            else unavailable.set(id, (unavailable.get(id) ?? 0) + 1);
          }
          if (++collected % 10 === 0) {
            await saveJson(checkpoint, JSON.stringify([...matchesByPlayer]));
            console.log(`Collected ${collected} profiles in this batch.`);
          }
        } catch (error) {
          console.warn(`Could not read ${name}: ${error.message.split("\n").slice(0, 7).join("\n")}`);
          if (backfill && !resumeAt) unavailable.set(id, (unavailable.get(id) ?? 0) + 1);
          if (!resumeAt && await page.getByRole("dialog").isVisible()) {
            await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
          }
        }
        if (!resumeAt && attempted < maxProfiles) await page.waitForTimeout(intervalMs);
      }
    }
  } finally {
    await browser.close();
    await saveJson(checkpoint, JSON.stringify([...matchesByPlayer]));
    if (backfill) await saveJson(unavailablePath, JSON.stringify([...unavailable]));
    if (resumeAt) {
      await saveJson(cooldown, JSON.stringify(resumeAt));
      console.warn(`Colonist returned HTTP 429. Collection paused until ${new Date(resumeAt).toISOString()} or later.`);
    }
  }
}

if (!process.argv.includes("--publish-only")) {
  if (Date.now() < until) console.warn(`Collection paused until ${new Date(until).toISOString()} or later.`);
  else await collectPending();
}
const outputIds = requestedPlayer || selection ? new Set([...Object.keys(previous), ...cohort]) : cohort;
const players = Object.fromEntries([...outputIds].flatMap(id => {
  const games = matchesByPlayer.get(id) ?? (Object.hasOwn(previous, id) ? previous[id] : undefined);
  return games ? [[id, games.map(({ replay, ...game }) => {
    const matchId = game.id ?? (replay ? new URL(replay).searchParams.get("gameId") : null);
    return /^\d+$/.test(matchId ?? "") ? { ...game, id: matchId } : game;
  })]] : [];
}));
if (directProfiles) await saveBestSeasons();
if (!Object.keys(players).length) throw new Error("No match histories collected");
const refreshed = Object.fromEntries(Object.keys(players).flatMap(id => {
  const day = matchesByPlayer.has(id) ? snapshot.day : refreshedDay(id);
  return day ? [[id, day]] : [];
}));
const capturedDepths = Object.fromEntries([...depth].filter(([id]) => Object.hasOwn(players, id)));
const capturedBestSeasons = Object.fromEntries([...bestSeasons].filter(([id]) => outputIds.has(id)));
const historyData = JSON.stringify({ collectedAt: new Date().toISOString(), players, refreshed, depth: capturedDepths, bestSeasons: capturedBestSeasons });
await saveJson(published, `const colonistMatchHistory = JSON.parse(${JSON.stringify(historyData)});\n`);
await writeRecentFinishes(players, dist);
console.log(`Saved ${Object.keys(players).length}/${cohort.size} profiles, including ${matchesByPlayer.size} from the current checkpoint.`);
if (backfill) {
  const complete = Object.entries(players).filter(([id, games]) => completeHistory(id, games)).length;
  const remaining = [...cohort].filter(needsHistory).length;
  await saveJson(backfillStatus, JSON.stringify({ complete, total: cohort.size, remaining, unavailable: cohort.size - complete - remaining }));
  console.log(`Match detail backfill: ${complete}/${cohort.size} profiles with standings, ${remaining} queued.`);
  if (reusedStandings) console.log(`Reused verified standings for ${reusedStandings} match results.`);
}
