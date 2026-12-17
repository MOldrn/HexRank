import { access, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright";
import { readTrackedRankings } from "./colonist-profile.mjs";
import { leaderboardLimits } from "./leaderboard-limits.mjs";

const outputDirectory = new URL("../data/", import.meta.url);
const sources = {
  classic4p: "https://colonist.io/leaderboards/Classic4P",
  classic1v1: "https://colonist.io/leaderboards/Classic1v1/"
};
const minimum = 50;
const trackedOnly = process.argv.includes("--tracked-only");
const hourly = process.argv.includes("--hourly");
const refresh = hourly || process.argv.includes("--refresh");
const runId = `${Date.now()}-${process.pid}`;
const dayFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zagreb" });
const day = dayFormat.format(new Date());
const published = new URL("../dist/leaderboard-snapshot.js", import.meta.url);
const capturePath = mode => new URL(`.capture-${day}-${mode}.json`, outputDirectory);
const attemptPath = mode => new URL(`.attempt-${day}-${mode}${refresh ? `-${runId}` : ""}`, outputDirectory);
const cooldownPath = new URL(".capture-leaderboard-cooldown.json", outputDirectory);
const historyCooldownPath = new URL(".capture-history-cooldown.json", outputDirectory);
let resumeAt = 0;

class DuplicatePlayerError extends Error {}

function requireSourceAvailable() {
  if (resumeAt > Date.now()) throw new Error(`Colonist rate limit. Next attempt after ${new Date(resumeAt).toISOString()}.`);
}

function readRows({ limit, minimum = 1, scroll = false }) {
  const rows = new Map();
  let lastRow;
  let lastRank = 0;

  function capture(element) {
    const text = element.innerText?.trim() ?? "";
    const rank = Number(text.match(/^#\s*([\d,]+)\b/)?.[1]?.replaceAll(',', ''));
    if (!(rank >= 1 && rank <= limit) || !/\d+(?:[.,]\d+)?\s*%/.test(text) || text.length > 300) return false;
    if (rows.has(rank)) return true;
    const fields = Array.from(element.children, child => ({
      text: child.innerText?.trim() ?? "",
      images: Array.from(child.querySelectorAll("img"), img => ({
        alt: img.alt,
        asset: new URL(img.src, location.href).pathname.split("/").at(-1)
      }))
    }));
    if (fields.length !== 6) return false;
    rows.set(rank, { rank, fields });
    if (rank > lastRank) {
      lastRank = rank;
      lastRow = element;
    }
    return true;
  }

  for (const row of document.querySelectorAll("tr, [role=row]")) capture(row);
  if (!rows.size) {
    for (const leaf of document.querySelectorAll("td, span, div")) {
      if (!/^#\s*[\d,]+$/.test(leaf.innerText?.trim() ?? "")) continue;
      let parent = leaf.parentElement;
      for (let depth = 0; parent && depth < 5; depth++, parent = parent.parentElement) {
        if (capture(parent)) break;
      }
    }
  }
  if (scroll && lastRow) lastRow.scrollIntoView({ block: "start" });
  return rows.size >= minimum ? [...rows.values()].sort((a, b) => a.rank - b.rank) : false;
}

async function collectRows(page, limit) {
  const firstRows = await page.waitForFunction(readRows, { limit }, { timeout: 30000, polling: 500 });
  const ranks = new Map((await firstRows.jsonValue()).map(row => [row.rank, row]));
  let stalled = 0;
  for (let step = 0; ranks.size < limit && step < 220 && stalled < 6; step++) {
    requireSourceAvailable();
    const previousSize = ranks.size;
    const visible = await page.evaluate(readRows, { limit, scroll: true });
    for (const row of visible || []) ranks.set(row.rank, row);
    stalled = ranks.size === previousSize ? stalled + 1 : 0;
    if (ranks.size < limit) await page.waitForTimeout(500);
  }
  const consecutive = [];
  for (let rank = 1; ranks.has(rank); rank++) consecutive.push(ranks.get(rank));
  return consecutive;
}

async function capture(mode, source, page) {
  const limit = leaderboardLimits[mode];
  requireSourceAvailable();
  if (!hourly) {
    try {
      await writeFile(attemptPath(mode), new Date().toISOString(), { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.log(`${mode}: already attempted on ${day}. Skipping.`);
      return;
    }
  }
  let rows;
  for (let attempt = 0; ; attempt++) {
    requireSourceAvailable();
    const response = await page.goto(source, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (!response?.ok()) throw new Error(`${mode}: source HTTP status ${response?.status() ?? "unknown"}`);
    const expectedPath = new URL(source).pathname.replace(/\/$/, "");
    const actualUrl = new URL(page.url());
    const actualPath = actualUrl.pathname.replace(/\/$/, "");
    const defaultAlias = mode === "classic4p" && actualPath === "/leaderboards";
    if (actualUrl.origin !== new URL(source).origin || (actualPath !== expectedPath && !defaultAlias)) {
      throw new Error(`${mode}: source redirected to ${page.url()}`);
    }
    rows = await collectRows(page, limit);
    requireSourceAvailable();
    const required = hourly ? limit : minimum;
    if (rows.length < required) throw new Error(`${mode}: only ${rows.length} of ${required} required ranks found`);
    try {
      validateRows(mode, rows);
      break;
    } catch (error) {
      if (!(error instanceof DuplicatePlayerError) || attempt > 0) throw error;
      console.warn(`${mode}: retrying from the top after a duplicate player appeared at different ranks.`);
      await page.waitForTimeout(3000);
    }
  }
  const capture = { source, collectedAt: new Date().toISOString(), rows };
  console.log(`${mode}: captured ${rows.length} public rows.`);
  if (hourly) return capture;
  const temporary = new URL(`.capture-${day}-${mode}-${runId}.json`, outputDirectory);
  await writeFile(
    temporary,
    JSON.stringify(capture, null, 2) + "\n",
    { flag: "wx" }
  );
  await rename(temporary, capturePath(mode));
}

function parseRow({ rank, fields }, index) {
  const [position, player, division, rating, winRate, games] = fields;
  if (fields.length !== 6 || rank !== index + 1 || position.text.replaceAll(",", "").replace(/\s/g, "") !== `#${rank}` || !player.text) {
    throw new Error(`Unexpected columns at rank ${rank}`);
  }
  const country = player.images.find(img => /^[A-Z]{2}$/.test(img.alt))?.alt ?? null;
  const tier = division.images.map(img => img.asset.match(/^(bronze|silver|gold|platinum|diamond)\./i)?.[1]).find(Boolean);
  const score = Number(rating.text.replaceAll(",", ""));
  const winPercentage = Number(winRate.text.replace(/%$/, ""));
  const gamesPlayed = Number(games.text.replaceAll(",", ""));
  if (!/^\d[\d,]*$/.test(rating.text) || !Number.isSafeInteger(score) ||
      !/^\d+(?:\.\d+)?%$/.test(winRate.text) || !(winPercentage >= 0 && winPercentage <= 100) ||
      !/^\d[\d,]*$/.test(games.text) || !Number.isSafeInteger(gamesPlayed)) {
    throw new Error(`Unexpected stats at rank ${rank}`);
  }
  return { rank, name: player.text, country, division: tier ? tier[0].toUpperCase() + tier.slice(1).toLowerCase() : null,
    rating: score, winRate: winPercentage, games: gamesPlayed };
}

function validateRows(mode, rows) {
  if (rows.length < minimum || rows.length > leaderboardLimits[mode]) throw new Error(`${mode}: unexpected capture size`);
  const players = rows.map(parseRow);
  if (new Set(players.map(player => player.name.toLowerCase())).size !== players.length) {
    throw new DuplicatePlayerError(`${mode}: duplicate player names`);
  }
  return players;
}

function ratingsFor({ day, boards, tracked = {} }) {
  return {
    day,
    ratings: Object.fromEntries(Object.keys(sources).map(mode => {
      const ratings = new Map(boards[mode].players.map(({ name, rating }) => [name.toLowerCase(), rating]));
      for (const [id, profile] of Object.entries(tracked)) {
        const rating = profile.modes[mode]?.rating;
        if (Number.isFinite(rating) && dayFormat.format(new Date(profile.collectedAt)) === day) ratings.set(id, rating);
      }
      return [mode, [...ratings]];
    }))
  };
}

async function readRatingHistory(current) {
  for (const [file, parse] of [
    [new URL(".previous-rating-history.json", outputDirectory), JSON.parse],
    [new URL("../dist/leaderboard-snapshot.js", import.meta.url),
      contents => runInNewContext(contents + "\n;colonistRatingHistory", {}, { timeout: 5000 })]
  ]) {
    try {
      const history = parse(await readFile(file, "utf8"));
      return [...history.filter(entry => entry.day < current.day).slice(-29), ratingsFor(current)];
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const earlierFiles = (await readdir(outputDirectory))
    .filter(name => /^leaderboards-\d{4}-\d{2}-\d{2}\.json$/.test(name) && name < `leaderboards-${current.day}.json`)
    .sort().slice(-29);
  const earlier = await Promise.all(earlierFiles.map(async name =>
    JSON.parse(await readFile(new URL(name, outputDirectory), "utf8"))
  ));
  return [...earlier, current].map(ratingsFor);
}

async function updateSnapshot(boards, tracked, flags) {
  const snapshot = { day, boards, tracked };
  const ratingHistory = await readRatingHistory(snapshot);
  const archive = new URL(`leaderboards-${day}.json`, outputDirectory);
  const archivedTemporary = new URL(`.capture-archive-${day}-${runId}.tmp`, outputDirectory);
  await writeFile(archivedTemporary, JSON.stringify(snapshot, null, 2) + "\n");
  await rename(archivedTemporary, archive);
  const temporary = new URL(`../dist/.leaderboard-snapshot-${process.pid}.tmp`, import.meta.url);
  await writeFile(temporary, `const colonistSnapshot = ${JSON.stringify({ ...snapshot, flags }, null, 2)};\n` +
    `const colonistRatingHistory = ${JSON.stringify(ratingHistory)};\n`);
  await rename(temporary, published);
  console.log(`Validated and saved standings for ${day} (${Object.entries(boards).map(([mode, board]) =>
    `${mode}: ${board.players.length}`).join(", ")}).`);
}

async function readOptional(file, parse) {
  try { return parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

await mkdir(outputDirectory, { recursive: true });
for (const file of [cooldownPath, historyCooldownPath]) {
  try {
    resumeAt = Math.max(resumeAt, JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const previous = await readOptional(published, contents => runInNewContext(contents + "\n;colonistSnapshot", {}, { timeout: 5000 }));
if (trackedOnly && previous?.day !== day) throw new Error("Collect today's leaderboards before refreshing tracked profiles.");
const trackedNames = await readOptional(new URL("../dist/tracked-players.js", import.meta.url),
  contents => runInNewContext(contents + "\n;trackedPlayerNames", {}, { timeout: 5000 })) ?? [];
const previousTracked = await readOptional(new URL(".previous-tracked-profiles.json", outputDirectory), JSON.parse) ?? previous?.tracked ?? {};
const tracked = Object.fromEntries(trackedNames.flatMap(name => {
  const id = name.toLowerCase();
  return Object.hasOwn(previousTracked, id) ? [[id, previousTracked[id]]] : [];
}));
const flags = (await readdir(new URL("../dist/flags/", import.meta.url))).filter(name => /^[a-z]{2}\.svg$/.test(name))
  .map(name => name.slice(0, 2).toUpperCase());
const pending = [];
for (const entry of trackedOnly ? [] : Object.entries(sources)) {
  const [mode] = entry;
  if (hourly) {
    pending.push(entry);
    continue;
  }
  try {
    await access(attemptPath(mode));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    pending.push(entry);
  }
}
const captures = {};
if (pending.length || ((trackedOnly || hourly) && trackedNames.length)) {
  requireSourceAvailable();
  const browser = await chromium.launch({ channel: process.env.HEXRANK_BROWSER_CHANNEL || "chrome" });
  try {
    const page = await browser.newPage({ locale: "en-US" });
    page.on("response", response => {
      if (new URL(response.url()).origin !== "https://colonist.io" || response.status() !== 429) return;
      const retryAfter = response.headers()["retry-after"];
      const next = /^\d+$/.test(retryAfter ?? "") ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
      resumeAt = Math.max(resumeAt, Date.now() + 3_600_000, Number.isFinite(next) ? next : 0);
    });
    for (const [mode, source] of pending) captures[mode] = await capture(mode, source, page);
    for (const name of trackedNames) {
      requireSourceAvailable();
      try {
        const profile = await readTrackedRankings(page, name, flags);
        requireSourceAvailable();
        tracked[name.toLowerCase()] = profile;
        console.log(`Read public ranked profile for ${name}.`);
      } catch (error) {
        console.warn(`Could not refresh ${name}'s rank: ${error.message.split("\n")[0]}`);
      }
    }
  } finally {
    await browser.close();
    if (resumeAt > Date.now()) {
      for (const file of [cooldownPath, historyCooldownPath]) await writeFile(file, JSON.stringify(resumeAt));
    }
  }
} else {
  console.log(`Using the captures already collected on ${day}; no new requests sent.`);
}
requireSourceAvailable();
const boards = trackedOnly ? previous.boards : Object.fromEntries(await Promise.all(Object.keys(sources).map(async mode => {
  const capture = captures[mode] ?? JSON.parse(await readFile(capturePath(mode), "utf8"));
  return [mode, { source: capture.source, collectedAt: capture.collectedAt, players: validateRows(mode, capture.rows) }];
})));
await updateSnapshot(boards, tracked, flags);
