const view = document.querySelector("#view");
const hero = document.querySelector(".hero");
const search = document.querySelector("#search-input");
const searchForm = document.querySelector("#player-search");
const suggestionsList = document.querySelector("#player-suggestions");
const playerLookup = searchForm.parentElement;
const heroContent = playerLookup.parentElement;
const headerLookup = document.querySelector(".header-lookup");
let suggestedPlayers = [];
let activeSuggestion = -1;
const leaderboardPageSize = 100;
const matchBatchSize = 20;
const modeKeys = Object.keys(modes);
const localFile = location.protocol === "file:";
const modePaths = { classic4p: "4p", classic1v1: "1v1" };
const pathModes = new Map(Object.entries(modePaths).map(([mode, path]) => [path, mode]));
const finishes = ["", "1st", "2nd", "3rd", "4th"];
const rankFormat = new Intl.NumberFormat("en");
const rank = value => rankFormat.format(value);
// Public leaderboard totals verified on 17 Dec 2026.
const rankedPopulation = { classic4p: 39_156, classic1v1: 45_168 };
const topPercentFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const signed = value => value > 0 ? `+${value}` : `${value}`;
const snapshotDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Zagreb" });
const snapshotDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Zagreb" });
const rankArtwork = new Set(["diamond", "platinum", "gold", "silver"]);

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return ""; }
}

function escapeText(value) {
  const span = document.createElement("span");
  span.textContent = value;
  return span.innerHTML;
}

function appUrl(path) {
  return localFile ? `#${path}` : path;
}

function href(url) {
  return url.replaceAll("&", "&amp;");
}

function defaultProfileMode(id) {
  return liveBoards ? modeKeys.find(key => snapshotProfileStats(id, key)) ?? defaultMode : defaultMode;
}

function defaultMatchFilter(mode) {
  return liveBoards && mode === "classic1v1" ? mode : "all";
}

function matchFilter(value) {
  if (value === "all") return value;
  if (modeKeys.includes(value)) return value;
  if (value === "4") return defaultMode;
  if (value === "2") return "classic1v1";
  return pathModes.get(value);
}

function profileLink(id, mode = defaultProfileMode(id), queue) {
  const path = `/player/${encodeURIComponent(id)}`;
  const modePath = modePaths[mode] && mode !== defaultProfileMode(id) ? `/${modePaths[mode]}` : "";
  const filter = matchFilter(queue);
  const filterPath = filter && filter !== defaultMatchFilter(mode) ? `/matches/${modePaths[filter] ?? filter}` : "";
  return appUrl(path + modePath + filterPath);
}

function leaderboardLink(mode, page, country, player) {
  const modePath = modePaths[mode] && mode !== defaultMode ? `/${modePaths[mode]}` : "";
  const countryPath = /^[A-Z]{2}$/i.test(country ?? "") ? `/country/${country.toLowerCase()}` : "";
  const pagePath = page > 1 ? `/page/${page}` : "";
  const query = player ? `?${new URLSearchParams({ player })}` : "";
  return appUrl("/leaderboard" + modePath + countryPath + pagePath + query);
}

const leaderboardPageForIndex = index => Math.floor(index / leaderboardPageSize) + 1;

function searchLink(query) {
  return appUrl("/search?" + new URLSearchParams({ q: query }));
}

function readRoute(path, query) {
  const [route = "", ...parts] = path.split("/").filter(Boolean).map(safeDecode);
  const id = route === "player" || route === "match" ? parts.shift()?.toLowerCase() ?? "" : "";
  const params = new URLSearchParams(query);
  if (route === "leaderboard" || route === "player") {
    const mode = pathModes.get(parts[0]);
    if (mode) {
      params.set("mode", mode);
      parts.shift();
    }
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const [key, value] = parts.slice(index, index + 2);
      if (route === "leaderboard" && (key === "country" || key === "page")) params.set(key, value);
      if (route === "player" && key === "matches") params.set("queue", value);
    }
  }
  return { route, id, params };
}

function readFragment(fragment) {
  const [path, query] = fragment.split(/\?(.*)/s, 2);
  return readRoute(path, query);
}

function currentRoute() {
  const fragment = location.hash.slice(1);
  const legacy = /^(?:\/?(?:home|leaderboard|player|search|match)(?:[/?]|$)|\/$)/.test(fragment);
  if (localFile || (legacy && ["/", "/index.html"].includes(location.pathname))) {
    const state = readFragment(legacy ? fragment : "");
    if (!localFile) {
      const { route, id, params } = state;
      const url = route === "search" || (route === "leaderboard" && params.has("q")) ? searchLink(params.get("q") ?? "")
        : route === "player" ? profileLink(id, selectedMode(params, "mode", defaultProfileMode(id)), params.get("queue"))
        : route === "leaderboard" ? leaderboardLink(selectedMode(params, "mode", defaultMode), currentPage(params.get("page"), Infinity), params.get("country"), params.get("player"))
        : route === "match" ? `/match/${encodeURIComponent(id)}${params.size ? `?${params}` : ""}`
        : "/";
      history.replaceState(null, "", url);
    }
    return state;
  }
  return readRoute(location.pathname === "/index.html" ? "/" : location.pathname, location.search);
}

function selectedMode(params, key, fallback) {
  const value = params.get(key);
  return modeKeys.includes(value) ? value : fallback;
}

function avatar(player) {
  return `<span class="avatar ${player.color}" aria-hidden="true">${escapeText(player.name.slice(0, 2).toUpperCase())}</span>`;
}

function division(player) {
  return `<span class="division ${player.division?.toLowerCase() ?? ""}">${rankEmblem(player)} ${player.division ?? "—"}</span>`;
}

function rankEmblem(stats, label = "") {
  const tier = stats.division?.toLowerCase();
  return rankArtwork.has(tier) ? `<img class="rank-emblem" src="./ranks/${tier}.svg" alt="${label}"${label ? ` title="${label}"` : ""} width="72" height="72">` : "";
}

function finish(result, mode) {
  const label = mode === defaultMode ? finishes[result.place] : (result.place === 1 ? "W" : "L");
  const tone = mode === defaultMode ? result.place : (result.place === 1 ? 1 : 4);
  return `<span class="finish place-${tone}">${label}</span>`;
}

function countryFlag(player) {
  if (!knownFlags.has(player.country)) return "";
  const code = player.country.toLowerCase();
  const country = escapeText(regions.of(player.country)).replaceAll('"', "&quot;");
  return `<img class="country-flag" src="./flags/${code}.svg" width="20" height="15" alt="${country}" title="${country}">`;
}

function playerLink(player, mode) {
  return `<a class="player-link" href="${profileLink(player.id, mode)}">${avatar(player)}<span class="player-name">${escapeText(player.name)}${countryFlag(player)}</span></a>`;
}

function controls(prefix, label, options, current, link) {
  return `<nav class="segmented" aria-label="${label}">${options.map(([value, name]) =>
    `<a id="${prefix}-${value || "all"}" href="${href(link(value))}"${current === value ? ' aria-current="true"' : ""}>${name}</a>`
  ).join("")}</nav>`;
}

const modeOptions = modeKeys.map(key => [key, modes[key].shortLabel]);

function currentPage(requested, total) {
  return Math.min(total, Math.max(1, Number.parseInt(requested, 10) || 1));
}

function pagination(page, totalPages, url) {
  if (totalPages < 2) return "";
  const first = Math.max(1, page - 2);
  const last = Math.min(totalPages, page + 2);
  const pages = Array.from({ length: last - first + 1 }, (_, index) => {
    const number = first + index;
    return number === page
      ? `<span aria-current="page" aria-label="Page ${number}">${number}</span>`
      : `<a href="${href(url(number))}" aria-label="Page ${number}">${number}</a>`;
  }).join("");
  const arrow = (number, label, symbol, jump = false) => {
    const className = jump ? "pagination-arrow pagination-jump" : "pagination-arrow";
    return number < 1 || number > totalPages || number === page
      ? `<span class="${className} pagination-disabled" aria-hidden="true">${symbol}</span>`
      : `<a class="${className}" href="${href(url(number))}" aria-label="${label}">${symbol}</a>`;
  };
  return `<nav class="pagination" aria-label="Leaderboard pages">
    ${arrow(1, "First page", "«", true)}${arrow(page - 1, "Previous page", "‹")}
    ${pages}
    ${arrow(page + 1, "Next page", "›")}${arrow(totalPages, "Last page", "»", true)}
  </nav>`;
}

function tableFooter(start, length, total, page, totalPages, url) {
  return `<div class="table-footer">
    <span>Showing ${rank(start + 1)}–${rank(start + length)} of ${rank(total)} players</span>
    ${pagination(page, totalPages, url)}
  </div>`;
}

function leaderboardSource(mode, country = "") {
  const board = liveBoards[mode];
  return `<p>${country ? "From the global top" : "Top"} ${rank(board.players.length)} · Updated <time datetime="${board.collectedAt}">${snapshotDate.format(new Date(board.collectedAt))}</time></p>`;
}

const leaderboardCountries = [...new Set(modeKeys.flatMap(mode =>
  leagues[mode].rankings.map(player => player.country)
))].filter(code => /^[A-Z]{2}$/.test(code ?? "") && code !== "ZZ")
  .map(code => [code, regions.of(code)])
  .sort(([, first], [, second]) => first.localeCompare(second));

let recentFinishesRequest;

async function loadRecentFinishes() {
  try {
    const response = await fetch("./recent-finishes.json", { signal: AbortSignal.timeout(5000) });
    if (response.ok) {
      const recent = await response.json();
      if (recent && typeof recent === "object" && !Array.isArray(recent)) return recent;
    }
  } catch {
    // Older builds and file previews may only have the bundled match history.
  }
  const { players } = await loadPublicHistory();
  return Object.fromEntries(Object.entries(players).map(([id, games]) =>
    [id, Object.fromEntries(modeKeys.map(mode => [mode, recentResults(games, mode)]))]));
}

function recentResults(games, mode) {
  const seats = mode === defaultMode ? 4 : 2;
  return games.filter(game => game.seats === seats).slice(0, 5).map(game => game.place);
}

function showLeaderboardFinishes(leaderboard, mode) {
  recentFinishesRequest ??= loadRecentFinishes().catch(() => {
    recentFinishesRequest = null;
    return null;
  });
  recentFinishesRequest.then(data => {
    if (!leaderboard.isConnected) return;
    for (const cell of leaderboard.querySelectorAll("[data-recent-player]")) {
      const id = safeDecode(cell.dataset.recentPlayer);
      const games = loadedPublicHistories.get(id);
      const saved = data && Object.hasOwn(data, id) ? data[id]?.[mode] : undefined;
      const places = saved ?? (games ? recentResults(games, mode) : []);
      if (places?.length) cell.innerHTML = places.map(place => finish({ place }, mode)).join("");
    }
  });
}

function leaderboardFinishes(player, mode) {
  const results = liveBoards ? '<span class="muted" title="Recent results unavailable">—</span>'
    : player.recent.map(result => finish(result, mode)).join("");
  return `<div class="finishes"${liveBoards ? ` data-recent-player="${encodeURIComponent(player.id)}"` : ""}>${results}</div>`;
}

function leaderboardPodium(players, mode, targetId) {
  if (!players.length) return "";
  return `<ol class="leaderboard-podium" aria-label="Top three players">${players.map((player, index) => {
    const place = index + 1;
    return `<li class="podium-place podium-place-${place}${player.id === targetId ? " leaderboard-player-target" : ""}">
      <span class="podium-position">${finishes[place]}</span>
      ${playerLink(player, mode)}
      ${division(player)}
      <dl class="podium-stats">
        <div><dt>Rating</dt><dd>${rank(player.rating)}</dd></div>
        <div><dt>Win rate</dt><dd>${percent(player.winRate)}</dd></div>
        <div class="podium-games"><dt>Games</dt><dd>${rank(player.games)}</dd></div>
      </dl>
      <div class="podium-form"><span>Last 5</span>${leaderboardFinishes(player, mode)}</div>
    </li>`;
  }).join("")}</ol>`;
}

function leaderboard(params) {
  const mode = selectedMode(params, "mode", defaultMode);
  const country = leaderboardCountries.find(([code]) => code === params.get("country")?.toUpperCase())?.[0] ?? "";
  const rankings = leagues[mode].rankings;
  const results = country ? rankings.filter(player => player.country === country) : rankings;
  const targetId = params.get("player");
  const targetIndex = targetId ? results.findIndex(player => player.id === targetId) : -1;
  const totalPages = Math.ceil(results.length / leaderboardPageSize);
  const page = targetIndex >= 0 ? leaderboardPageForIndex(targetIndex) : currentPage(params.get("page"), totalPages);
  const start = (page - 1) * leaderboardPageSize;
  const rows = results.slice(start, start + leaderboardPageSize);
  const podium = page === 1 ? rows.slice(0, 3) : [];
  const tableRows = rows.slice(podium.length);
  const pageLink = next => leaderboardLink(mode, next, country);
  view.innerHTML = `
    <section aria-labelledby="view-heading">
      <div class="section-head">
        <div>
          <h1 id="view-heading" tabindex="-1">Leaderboard</h1>
          ${liveBoards ? leaderboardSource(mode, country) : ""}
        </div>
        <div class="leaderboard-controls">
          <label class="leaderboard-country">
            <span class="sr-only">Country</span>
            <select id="leaderboard-country" data-mode="${mode}">
              <option value="">Global</option>
              ${leaderboardCountries.map(([code, name]) =>
                `<option value="${code}"${code === country ? " selected" : ""}>${escapeText(name)}</option>`
              ).join("")}
            </select>
          </label>
          ${controls("mode", "Leaderboard mode", modeOptions, mode, value => leaderboardLink(value, 1, country))}
        </div>
      </div>
      ${leaderboardPodium(podium, mode, targetId)}
      ${tableRows.length ? `<div class="panel">
        <div class="table-scroll">
          <table class="leaderboard">
            <thead><tr>
              <th scope="col">${country ? "Country rank" : "Rank"}</th><th scope="col">Player</th><th scope="col">Division</th>
              <th scope="col" class="numeric">Rating</th><th scope="col" class="numeric">Win rate</th>
              <th scope="col" class="numeric">Games</th><th scope="col">Last 5</th>
            </tr></thead>
            <tbody>${tableRows.map((player, index) => {
              const position = country ? start + podium.length + index + 1 : player.rank;
              return `
              <tr${player.id === targetId ? ' class="leaderboard-player-target"' : ""}>
                <td class="position">#${position}</td>
                <td>${playerLink(player, mode)}</td>
                <td>${division(player)}</td>
                <td class="numeric rating">${rank(player.rating)}</td>
                <td class="numeric winrate">${percent(player.winRate)}</td>
                <td class="numeric muted">${player.games}</td>
                <td>${leaderboardFinishes(player, mode)}</td>
              </tr>`;
            }).join("")}</tbody>
          </table>
        </div>
        ${tableFooter(start, rows.length, results.length, page, totalPages, pageLink)}
      </div>` : rows.length ? "" : '<div class="panel empty"><p>No players from this country in the current standings for this mode.</p></div>'}
    </section>`;
  if (liveBoards && rows.length) showLeaderboardFinishes(view.firstElementChild, mode);
  return view.querySelector(".leaderboard-player-target .player-link");
}

function searchResults(params) {
  const query = (params.get("q") || "").trim();
  const results = findPlayers(query);
  search.value = query;
  view.innerHTML = `
    <section class="search-results" aria-labelledby="view-heading">
      <div class="section-head"><div><h2 id="view-heading" tabindex="-1">Search results</h2><p>${results.length} ${results.length === 1 ? "player" : "players"} for “${escapeText(query)}”</p></div></div>
      ${results.length ? `<ul class="panel player-results">${results.map(player => `<li>${playerLink(player)}</li>`).join("")}</ul>`
      : `<div class="panel empty"><h3>No players found</h3>
        ${liveBoards ? '<p>Search covers players in the captured 4P and 1v1 standings.</p>'
        : `<p class="search-examples">Try <a href="${profileLink("piptheory")}">PipTheory</a> or <a href="${profileLink("brickharbor")}">BrickHarbor</a>.</p>`}
      </div>`}
    </section>`;
}

function findPlayers(query) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  return players
    .filter(player => player.id.includes(term))
    .sort((a, b) => Number(b.id.startsWith(term)) - Number(a.id.startsWith(term)));
}

function closeSuggestions() {
  suggestedPlayers = [];
  activeSuggestion = -1;
  suggestionsList.hidden = true;
  search.setAttribute("aria-expanded", "false");
  search.removeAttribute("aria-activedescendant");
}

function updateSuggestions() {
  closeSuggestions();
  suggestedPlayers = findPlayers(search.value).slice(0, 5);
  if (!suggestedPlayers.length) return;
  suggestionsList.innerHTML = suggestedPlayers.map(player => `
    <li id="suggestion-${encodeURIComponent(player.id)}" role="option" aria-selected="false" data-player="${encodeURIComponent(player.id)}">
      ${avatar(player)}<span class="player-name suggestion-name">${escapeText(player.name)}${countryFlag(player)}</span>
    </li>`).join("");
  suggestionsList.hidden = false;
  search.setAttribute("aria-expanded", "true");
}

function moveSuggestion(event) {
  if (event.key === "Escape" && !suggestionsList.hidden) {
    event.preventDefault();
    closeSuggestions();
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (suggestionsList.hidden) updateSuggestions();
  if (!suggestedPlayers.length) return;

  event.preventDefault();
  const options = suggestionsList.children;
  options[activeSuggestion]?.setAttribute("aria-selected", "false");
  const offset = event.key === "ArrowDown" ? 1 : -1;
  const index = activeSuggestion === -1 && offset === -1 ? options.length - 1 : activeSuggestion + offset;
  activeSuggestion = (index + options.length) % options.length;
  const option = options[activeSuggestion];
  option.setAttribute("aria-selected", "true");
  search.setAttribute("aria-activedescendant", option.id);
  option.scrollIntoView({ block: "nearest" });
}

function ratingChart(series, division, label, daily = false) {
  if (!series.length) return `<section class="panel chart">
    <div class="panel-head"><div><h3>Rating trend</h3><p>No rating recorded for this mode yet.</p></div></div>
  </section>`;
  const first = series[0];
  const latest = series.at(-1);
  const ratings = series.map(point => point.rating);
  const low = Math.floor((Math.min(...ratings) - 5) / 25) * 25;
  const high = Math.ceil((Math.max(...ratings) + 5) / 25) * 25;
  const multiple = series.length > 1;
  const showDots = daily || !multiple;
  const delta = latest.rating - first.rating;
  const points = series.map((point, index) => {
    const progress = daily ? (point.playedAt - first.playedAt) / Math.max(1, latest.playedAt - first.playedAt)
      : index / Math.max(1, series.length - 1);
    return { x: multiple ? 20 + 560 * progress : 300, y: 15 + 125 * (high - point.rating) / (high - low) };
  });
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const description = multiple ? `Rating from ${rank(first.rating)} to ${rank(latest.rating)} across ${series.length} ${daily ? "daily snapshots" : "ranked games"}`
    : `Rating ${rank(first.rating)} on ${formatDate(first.playedAt)}`;
  return `<section class="panel chart ${division?.toLowerCase() ?? ""}">
    <div class="panel-head"><div><h3>Rating trend</h3><p>${label}</p></div>
      <strong class="${multiple ? (delta >= 0 ? "positive" : "negative") : ""}">${multiple ? signed(delta) : rank(latest.rating)}</strong>
    </div>
    <div class="chart-body">
      <div class="chart-labels" aria-hidden="true"><span>${rank(high)}</span><span>${rank(low)}</span></div>
      <div class="chart-plot">
        <svg viewBox="0 0 600 155" preserveAspectRatio="none" role="img" aria-label="${description}">
          <defs><linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#aab7ff" stop-opacity=".29"/><stop offset="1" stop-color="#aab7ff" stop-opacity="0"/></linearGradient></defs>
          <path class="chart-grid" d="M0 15H600 M0 77.5H600 M0 140H600" vector-effect="non-scaling-stroke"/>
          ${multiple ? `<polygon points="20,140 ${line} 580,140" fill="url(#chart-fill)"/>
          <polyline class="chart-trend" points="${line}" fill="none" stroke-width="2.5" vector-effect="non-scaling-stroke"/>` : ""}
          ${showDots ? points.map(({ x, y }) => `<ellipse class="chart-point" cx="${x}" cy="${y}" rx="${multiple ? 8 : 12}" ry="${multiple ? 2.5 : 4}"/>`).join("") : ""}
        </svg>
        ${showDots ? points.map(({ x, y }, index) => {
          const { playedAt, rating } = series[index];
          const date = formatDate(playedAt);
          const elo = `${rank(rating)} Elo`;
          const align = x < 150 ? "start" : x > 450 ? "end" : "center";
          return `<span class="chart-point-target" tabindex="0" role="img" aria-label="${elo} on ${date}"
            data-align="${align}" style="left: ${x / 6}%; top: ${100 * y / 155}%">
            <span class="chart-tooltip" aria-hidden="true"><strong>${elo}</strong><span>${date}</span></span>
          </span>`;
        }).join("") : ""}
      </div>
    </div>
    <div class="chart-dates${multiple ? "" : " chart-dates-single"}" aria-hidden="true"><span>${formatDate(first.playedAt)}</span>${multiple ? `<span>${formatDate(latest.playedAt)}</span>` : ""}</div>
  </section>`;
}

function snapshotRatingChart(player, mode, stats, ranked) {
  const history = ranked?.history ?? (typeof colonistRatingHistory === "undefined" ? [] : colonistRatingHistory);
  const series = history.flatMap(({ day, ratings }) => {
    const entry = ratings[mode].find(([id]) => id === player.id);
    return entry ? [{ playedAt: new Date(day), rating: entry[1] }] : [];
  });
  if (!series.length && stats) series.push({ playedAt: new Date(ranked?.snapshot.day ?? colonistSnapshot.day), rating: stats.rating });
  return ratingChart(series, stats?.division, "Daily snapshots", true);
}

function recentForm(results) {
  const places = Math.max(...results.map(result => result.seats ?? modes[result.mode]?.points.length ?? result.place));
  const counts = Array(places + 1).fill(0);
  for (const { place } of results) counts[place]++;
  const distribution = counts.slice(1).map((count, index) => {
    const place = index + 1;
    return { label: finishes[place] ?? `${place}th`, count, tone: `place-${Math.min(place, 4)}` };
  });
  const wins = counts[1];
  const losses = results.length - wins;
  const winRate = Math.round(100 * wins / results.length);
  return `
    <div class="recent-overview">
      <div class="form-ring" style="--form-win-rate: ${winRate}%" aria-label="${winRate}% win rate" role="img"><span aria-hidden="true">${winRate}%</span></div>
      <div class="recent-label"><h2>Last ${results.length}</h2>
        <p><span class="positive">${wins}W</span> <span class="negative">${losses}L</span></p></div>
    </div>
    <div class="recent-placements">
      <h3>Finish distribution</h3>
      <div class="placement-strip" aria-hidden="true">${distribution.filter(({ count }) => count > 0).map(({ count, tone }) =>
        `<span class="${tone}" style="flex: ${count}"></span>`).join("")}</div>
      <dl>${distribution.map(({ label, count, tone }) => `<div>
        <dt class="finish ${tone}">${label}</dt><dd>${count}</dd>
      </div>`).join("")}</dl>
    </div>`;
}

function finishDistribution(stats) {
  const distribution = finishes.slice(1).map((label, index) => {
    const count = stats.matches.filter(result => result.place === index + 1).length;
    return { label, share: 100 * count / stats.games };
  });
  return `<section class="panel placements">
    <h2>Finish distribution</h2>
    <div class="placement-strip" aria-hidden="true">${distribution.map(({ share }, index) =>
      `<span class="place-${index + 1}" style="width: ${share}%"></span>`).join("")}</div>
    <dl>${distribution.map(({ label, share }) => `<div><dt>${label}</dt><dd>${percent(share)}</dd></div>`).join("")}</dl>
  </section>`;
}

function bestSeasonRow(best) {
  if (!Number.isInteger(best?.season) || typeof best.label !== "string") return "";
  const tier = best?.division?.toLowerCase();
  const position = best.division === null && /^#[1-9]\d{0,8}$/.test(best.label);
  if (!position && !rankArtwork.has(tier) && tier !== "bronze") return "";
  return `<dl class="best-season">
    <dt>Best season</dt>
    <dd>${rankEmblem(best)}<strong class="${position ? "best-season-position" : `division ${tier}`}">${escapeText(best.label)}</strong><span>Season ${best.season}</span></dd>
  </dl>`;
}

function profileSummary(stats, mode, link, emptyMessage = "", bestSeason = null) {
  return `<section class="panel ranked-summary">
    <div class="panel-head">
      <h2>Ranked</h2>
      ${controls("mode", "Ranked stats mode", modeOptions, mode, link)}
    </div>
    ${stats ? `<div class="rank-identity">
      ${rankEmblem(stats)}
      <div><strong class="division ${stats.division?.toLowerCase() ?? ""}">${escapeText(stats.divisionLabel ?? stats.division ?? "—")}</strong>
      ${Number.isInteger(stats.rank) ? `<span class="muted">Global rank #${rank(stats.rank)}</span>` : ""}
      ${stats.countryRank === null ? "" : `<span class="muted country-rank"><strong>#${rank(stats.countryRank)}</strong> in ${escapeText(regions.of(stats.country))}</span>`}
    </div>
    </div>
    <dl class="profile-stats">
      <div><dt>Rating</dt><dd>${rank(stats.rating)}</dd></div>
      <div><dt>W / L</dt><dd>${stats.wins === null ? '<span class="muted" title="Win and loss totals unavailable">—</span>'
        : `${rank(stats.wins)} <span class="muted">/</span> ${rank(stats.losses)}`}</dd></div>
      <div><dt>Win rate</dt><dd>${percent(stats.winRate)}</dd></div>
    </dl>` : `<p class="empty">${emptyMessage}</p>`}
    <div class="best-season-slot">${bestSeasonRow(bestSeason)}</div>
  </section>`;
}

function matchCard(result) {
  const match = matches.get(result.matchId);
  const won = result.place === 1;
  const outcome = result.mode === defaultMode ? `${finishes[result.place]} place` : (won ? "Victory" : "Defeat");
  const detailsId = `match-expanded-${match.id}`;
  return `<li class="match-card ${won ? "match-win" : "match-loss"}">
    <div class="match-card-summary">
      <div class="match-queue">
        <span class="match-result-token" aria-hidden="true">${finish(result, result.mode)}</span>
        <div><strong>Ranked ${modes[result.mode].shortLabel}</strong><span>${result.points} VP</span><span class="sr-only">${outcome}</span></div>
      </div>
      <ul class="match-lineup" aria-label="Players in finish order">${match.results.map(({ playerId, place }) => {
        const entrant = playersById.get(playerId);
        return `<li><a class="lineup-player${playerId === result.playerId ? " lineup-viewed" : ""}" href="${profileLink(playerId, result.mode)}">
          ${avatar(entrant)}<span>${entrant.name}</span><small>${finishes[place]}</small>
        </a></li>`;
      }).join("")}</ul>
      <button class="match-detail-toggle" type="button" aria-expanded="false" aria-controls="${detailsId}" aria-label="Details for ranked ${modes[result.mode].shortLabel} match on ${formatDate(result.playedAt)}">
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>
    <div class="match-expanded table-scroll" id="${detailsId}" hidden>${matchStandings(match)}</div>
  </li>`;
}

function matchDay(result) {
  return result.playedAt.toISOString().slice(0, 10);
}

function matchGroups(rows, dailyRecords, renderCard = matchCard) {
  const byDate = new Map();
  for (const result of rows) {
    const day = matchDay(result);
    if (!byDate.has(day)) byDate.set(day, []);
    byDate.get(day).push(result);
  }
  return Array.from(byDate, ([day, results]) => {
    const { games, wins } = dailyRecords.get(day);
    const losses = games - wins;
    const winRate = Math.round(100 * wins / games);
    return `
    <section class="match-day" aria-labelledby="matches-${day}">
      <h2 id="matches-${day}">
        <time datetime="${day}">${formatDate(results[0].playedAt)}</time>
        <span class="match-day-record">
          ${games} ${games === 1 ? "game" : "games"}
          <span class="match-day-divider" aria-hidden="true">/</span>
          <span aria-hidden="true"><span class="positive">${wins}W</span> <span class="negative">${losses}L</span></span>
          <span class="sr-only">${wins} wins, ${losses} losses</span>
          <span class="match-day-divider" aria-hidden="true">/</span>
          <span>${winRate}%<span class="sr-only"> win rate</span></span>
        </span>
      </h2>
      <ul class="match-list">${results.map(renderCard).join("")}</ul>
    </section>
    `;
  }).join("");
}

function appendMatchHistory(container, rows, renderCard, visibleCount = matchBatchSize) {
  if (!rows.length) return;
  const dailyRecords = new Map();
  for (const result of rows) {
    const day = matchDay(result);
    if (!dailyRecords.has(day)) dailyRecords.set(day, { games: 0, wins: 0 });
    const record = dailyRecords.get(day);
    record.games++;
    record.wins += Number(result.place === 1);
  }
  let visible = Math.min(rows.length, Math.max(matchBatchSize, visibleCount));
  const summary = document.createElement("section");
  summary.className = "panel recent-form";
  summary.innerHTML = recentForm(rows.slice(0, visible));
  container.prepend(summary);

  const groups = document.createElement("div");
  groups.className = "match-batches";
  groups.innerHTML = matchGroups(rows.slice(0, visible), dailyRecords, renderCard);
  container.append(groups);
  if (visible === rows.length) return;

  const more = document.createElement("button");
  more.type = "button";
  more.className = "page-link match-load-more";
  more.textContent = "Load more";
  more.addEventListener("click", () => {
    const next = Math.min(rows.length, visible + matchBatchSize);
    const fragment = document.createElement("template");
    fragment.innerHTML = matchGroups(rows.slice(visible, next), dailyRecords, renderCard);
    const firstNewControl = fragment.content.querySelector(".match-detail-toggle");
    const first = fragment.content.firstElementChild;
    const last = groups.lastElementChild;
    if (first && last && first.getAttribute("aria-labelledby") === last.getAttribute("aria-labelledby")) {
      last.querySelector(".match-list").append(...first.querySelector(".match-list").children);
      first.remove();
    }
    groups.append(fragment.content);
    visible = next;
    summary.innerHTML = recentForm(rows.slice(0, visible));
    firstNewControl?.focus({ preventScroll: true });
    if (visible === rows.length) more.remove();
  });
  container.append(more);
}

function publicFinish(game) {
  if (game.seats === 2) return finish(game, "classic1v1");
  if (game.seats === 4) return finish(game, defaultMode);
  return `<span class="finish place-${game.place === 1 ? 1 : 4}">${game.place}/${game.seats}</span>`;
}

let publicHistoryRequest;
let bundledHistory;
let publicPlacements;
const loadedPublicHistories = new Map();
const loadedBestSeasons = new Map();
const pendingHistoryLoads = new Map();

function loadSnapshotScript(doc, src, timeout = 0) {
  return new Promise((resolve, reject) => {
    const script = doc.createElement("script");
    script.src = src;
    let timer;
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error("Snapshot could not load."));
    };
    script.onload = () => { clearTimeout(timer); resolve(); };
    script.onerror = fail;
    if (timeout) timer = setTimeout(fail, timeout);
    doc.head.append(script);
  });
}

async function readBundledHistory(fresh) {
  if (!localFile) {
    await loadSnapshotScript(document, "./match-history.js");
    return colonistMatchHistory;
  }

  // Use a clean document so the snapshot's const declarations can run again.
  const frame = document.createElement("iframe");
  frame.hidden = true;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const suffix = fresh ? `?updated=${Date.now()}` : "";
    await Promise.all([
      loadSnapshotScript(doc, new URL("./match-history.js" + suffix, document.baseURI)),
      loadSnapshotScript(doc, new URL("./best-seasons.js" + suffix, document.baseURI)).catch(() => {})
    ]);
    const reader = doc.createElement("script");
    reader.textContent = `
      if (typeof colonistMatchHistory !== "undefined") {
        window.profileSnapshot = {
          players: colonistMatchHistory.players,
          bestSeasons: {
            ...colonistMatchHistory.bestSeasons,
            ...(typeof localBestSeasons === "undefined" ? {} : localBestSeasons)
          }
        };
      }
    `;
    doc.head.append(reader);
    return frame.contentWindow.profileSnapshot;
  } finally {
    frame.remove();
  }
}

function loadPublicHistory(fresh = false) {
  if (publicHistoryRequest) return publicHistoryRequest;
  if (bundledHistory && !fresh) return Promise.resolve(bundledHistory);
  publicHistoryRequest = readBundledHistory(fresh).then(snapshot => {
    if (!snapshot?.players) throw new Error("Match snapshot is unreadable.");
    bundledHistory = snapshot;
    publicPlacements = null;
    if (fresh) recentFinishesRequest = null;
    return snapshot;
  }).finally(() => {
    publicHistoryRequest = null;
  });
  return publicHistoryRequest;
}

async function loadPlayerHistory(id, fresh = false) {
  if (!localFile) {
    try {
      const path = `./api/player-history?view=profile&player=${encodeURIComponent(id)}${fresh ? "&fresh=1" : ""}`;
      const response = await fetch(path, { signal: AbortSignal.timeout(5000), cache: fresh ? "no-store" : "default" });
      if (response.ok) {
        const payload = await response.json();
        const games = Array.isArray(payload) ? payload : payload?.games;
        if (Array.isArray(games)) {
          loadedPublicHistories.set(id, games);
          if (payload.bestSeasons) loadedBestSeasons.set(id, payload.bestSeasons);
          return;
        }
      }
      if (fresh) throw new Error("Match history could not be updated.");
    } catch (error) {
      if (fresh) throw error;
    }
  }
  const { players, bestSeasons: best } = await loadPublicHistory(fresh);
  loadedPublicHistories.set(id, Object.hasOwn(players, id) ? players[id] : []);
  if (best && Object.hasOwn(best, id)) loadedBestSeasons.set(id, best[id]);
}

function publicMatchPlacements(game, player) {
  if (game.standings?.length === game.seats) {
    return game.standings.map(entry => ({ ...entry, id: entry.name.toLowerCase() }));
  }
  if (!publicPlacements && bundledHistory) {
    publicPlacements = new Map();
    for (const [id, games] of Object.entries(bundledHistory.players)) {
      for (const result of games) {
        if (!result.id) continue;
        if (!publicPlacements.has(result.id)) publicPlacements.set(result.id, { reports: new Map() });
        const entry = publicPlacements.get(result.id);
        entry.reports.set(id, { seats: result.seats, place: result.place });
        if (result.standings?.length === result.seats) entry.standings = result.standings;
      }
    }
  }
  const saved = publicPlacements?.get(game.id);
  const standings = saved?.standings;
  if (standings?.length === game.seats) {
    return standings.map(entry => ({ ...entry, id: entry.name.toLowerCase() }));
  }
  const participants = game.players.map(name => name.toLowerCase());
  const completeDuel = game.seats === 2 && participants.length === 2 &&
    new Set(participants).size === 2 && participants.includes(player.id) && [1, 2].includes(game.place);
  return game.players.map(name => {
    const id = name.toLowerCase();
    const report = saved?.reports.get(id);
    const place = id === player.id ? game.place
      : report?.seats === game.seats ? report.place
      : completeDuel ? 3 - game.place : null;
    return { name, id, place };
  });
}

function publicLineupPlayer({ id, name }, player) {
  const entry = playersById.get(id);
  const label = `${avatar(entry ?? { name, color: player.color })}<span>${escapeText(name)}</span>`;
  if (entry && id !== player.id) return `<a class="lineup-player" href="${href(profileLink(id))}">${label}</a>`;
  return `<span class="lineup-player${id === player.id ? " lineup-viewed" : ""}">${label}</span>`;
}

const matchAgeFormat = new Intl.RelativeTimeFormat("en");
const matchDateTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

function matchAge(playedAt) {
  const minutes = Math.floor((Date.now() - playedAt) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return matchAgeFormat.format(-minutes, "minute");
  if (minutes < 1440) return matchAgeFormat.format(-Math.floor(minutes / 60), "hour");
  return matchAgeFormat.format(-Math.floor(minutes / 1440), "day");
}

function matchDuration(duration) {
  if (!/^(?:\d{1,2}:)?\d{1,2}:\d{2}$/.test(duration ?? "")) return "";
  const parts = duration.split(":").reverse().map(Number);
  const units = ["s", "m", "h"];
  return parts.map((value, index) => value ? `${value}${units[index]}` : "").reverse().filter(Boolean).join(" ") || "0s";
}

function matchSnapshotRatings(game, mode, lineup) {
  if (!mode) return null;
  const summarize = ratings => {
    const available = ratings.filter(Number.isFinite);
    if (!available.length) return null;
    return {
      ratings,
      average: Math.round(available.reduce((total, rating) => total + rating, 0) / available.length)
    };
  };
  const capturedAt = new Date(liveBoards[mode].collectedAt);
  if (capturedAt <= game.playedAt) {
    const latest = summarize(lineup.map(({ id }) => leagues[mode].byPlayer.get(id)?.rating));
    if (latest) return latest;
  }

  const history = typeof colonistRatingHistory === "undefined" ? [] : colonistRatingHistory;
  const matchDate = snapshotDay.format(game.playedAt);
  const readSnapshot = entry => {
    if (!entry) return null;
    return summarize(lineup.map(({ id }) =>
      entry.ratings[mode]?.find(([playerId]) => playerId === id)?.[1]));
  };
  return readSnapshot(history.findLast(entry => entry.day < matchDate))
    ?? readSnapshot(history.findLast(entry => entry.day === matchDate));
}

function averageEloSummary(mode, average) {
  const division = leagues[mode].rankings.find(
    player => player.rating <= average && player.division
  )?.division;
  const emblem = division ? rankEmblem({ division }, `Estimated ${division} tier`) : "";
  return `<span class="match-average-elo">Average Elo ${emblem}<strong>${rank(average)}</strong></span>`;
}

function publicMatchCard(game, player) {
  const detailsId = `public-match-${game.index}`;
  const lineup = publicMatchPlacements(game, player).sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity));
  const placement = place => finishes[place] ?? String(place);
  const ownPoints = lineup.find(entrant => entrant.id === player.id)?.points;
  const duration = matchDuration(game.duration);
  const won = game.place === 1;
  const label = game.seats === 4 ? "4P" : game.seats === 2 ? "1v1" : `${game.seats} Players`;
  const mode = game.seats === 4 ? defaultMode : game.seats === 2 ? "classic1v1" : undefined;
  const snapshot = matchSnapshotRatings(game, mode, lineup);
  return `<li class="match-card ${won ? "match-win" : "match-loss"}">
    <div class="match-card-summary">
      <div class="match-queue">
        <span class="match-result-token">${publicFinish(game)}</span>
        <div class="match-card-meta">
          <div class="match-card-format">
            <strong>${label}</strong>
            ${Number.isInteger(ownPoints) ? `<span>${ownPoints} VP</span>` : ""}
          </div>
          <time class="match-age" datetime="${game.playedAt.toISOString()}" title="${matchDateTime.format(game.playedAt)}">${matchAge(game.playedAt)}</time>
        </div>
      </div>
      <ul class="match-lineup" aria-label="Players">${lineup.map(entrant => `<li>${publicLineupPlayer(entrant, player)}
        ${entrant.place ? `<small>${placement(entrant.place)}</small>` : ""}</li>`).join("")}</ul>
      <button class="match-detail-toggle" type="button" aria-expanded="false" aria-controls="${detailsId}" aria-label="Match ${game.index + 1} details">
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    </div>
    <div id="${detailsId}" class="match-expanded table-scroll" hidden>
      ${duration || mode ? `<div class="match-detail-meta">
        ${duration ? `<span class="match-detail-duration">Duration <strong>${duration}</strong></span>` : ""}
        ${snapshot ? averageEloSummary(mode, snapshot.average)
          : mode ? "<span>Elo unavailable for this match</span>" : ""}
      </div>` : ""}
      ${standingsTable(lineup, entrant => {
        const entry = playersById.get(entrant.id);
        return entry ? playerLink(entry, mode)
          : `<span class="player-link">${avatar({ name: entrant.name, color: player.color })}<span class="player-name">${escapeText(entrant.name)}</span></span>`;
      }, entrant => entrant.place ? publicFinish({ ...entrant, seats: game.seats }) : missingResult("Finish"), snapshot)}
    </div>
  </li>`;
}

const matchRefreshState = `<div class="panel match-refresh-state" role="status" hidden>
  <span class="match-refresh-spinner" aria-hidden="true"></span><span class="match-refresh-message"></span>
</div>`;

function publicMatchHistory(player, mode, params, visibleCount) {
  const games = (loadedPublicHistories.get(player.id) ?? [])
    .map((game, index) => ({ ...game, index, playedAt: new Date(game.playedAt) }));
  const options = [["all", "All"], ...modeOptions];
  const filter = matchFilter(params.get("queue")) ?? defaultMatchFilter(mode);
  const rows = filter === "all" ? games : games.filter(game => game.seats === (filter === defaultMode ? 4 : 2));
  const history = document.createElement("section");
  history.className = "match-feed public-match-feed";
  history.setAttribute("aria-label", "Match history");
  history.innerHTML = games.length ? `${controls("filter", "Match format", options, filter, next => profileLink(player.id, mode, next))}
    ${rows.length ? "" : '<p class="empty">No games in this format in the captured history.</p>'}`
    : '<section class="panel empty"><h2>Match history</h2><p>No public games have been collected for this player.</p></section>';
  history.insertAdjacentHTML("beforeend", matchRefreshState);
  if (rows.length) appendMatchHistory(history, rows, game => publicMatchCard(game, player), visibleCount);
  return history;
}

const profileUpdates = new Map();
let profileUpdateTimer;
let latestProfileRankings;

async function loadFreshRankings() {
  // The snapshot declares consts, so reload it in a separate document.
  const frame = document.createElement("iframe");
  frame.hidden = true;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    await loadSnapshotScript(doc, new URL(`./leaderboard-snapshot.js?fresh=1&updated=${Date.now()}`, document.baseURI), 8000);
    const reader = doc.createElement("script");
    reader.textContent = `
      if (typeof colonistSnapshot !== "undefined" && typeof colonistRatingHistory !== "undefined") {
        window.rankedSnapshot = { snapshot: colonistSnapshot, history: colonistRatingHistory };
      }
    `;
    doc.head.append(reader);
    const ranked = frame.contentWindow.rankedSnapshot;
    if (!ranked || !modeKeys.every(mode => Array.isArray(ranked.snapshot.boards?.[mode]?.players))) {
      throw new Error("Ranked snapshot is unreadable.");
    }
    return ranked;
  } finally {
    frame.remove();
  }
}

function paintProfileUpdate() {
  clearTimeout(profileUpdateTimer);
  const button = view.querySelector(".profile-update");
  if (!button) return;
  const { id } = currentRoute();
  const state = profileUpdates.get(id);
  const seconds = Math.max(0, Math.ceil(((state?.readyAt ?? 0) - Date.now()) / 1000));
  const busy = Boolean(state?.pending);
  const initialLoad = view.querySelector('.public-match-loading[aria-busy="true"]');
  button.setAttribute("aria-disabled", String(busy || seconds > 0 || Boolean(initialLoad)));
  button.textContent = seconds ? `Update (${seconds}s)` : "Update";
  const feed = view.querySelector(".public-match-feed, .public-match-loading");
  feed.toggleAttribute("data-refreshing", busy);
  const status = feed.querySelector(".match-refresh-state");
  status.hidden = !busy && !state?.error;
  status.toggleAttribute("data-loading", busy);
  const message = busy ? "Updating matches and rating…" : state?.error ?? "";
  const label = status.querySelector(".match-refresh-message");
  if (label.textContent !== message) label.textContent = message;
  if (seconds) profileUpdateTimer = setTimeout(paintProfileUpdate, 1000);
}

function showProfileMatches(player, mode, params, repaintMatches = true) {
  view.querySelector(".best-season-slot").innerHTML = bestSeasonRow(loadedBestSeasons.get(player.id)?.[mode]);
  const feed = view.querySelector(".public-match-feed, .public-match-loading");
  if (repaintMatches || feed.classList.contains("public-match-loading")) {
    const visible = feed.querySelectorAll(".match-card").length;
    feed.replaceWith(publicMatchHistory(player, mode, params, visible));
  }
}

async function updatePlayerProfile(player) {
  const now = Date.now();
  const previous = profileUpdates.get(player.id);
  if (previous?.pending || previous?.readyAt > now ||
      view.querySelector('.public-match-loading[aria-busy="true"]')) return;
  const state = { readyAt: now + 30_000, pending: true };
  profileUpdates.set(player.id, state);
  paintProfileUpdate();
  const before = loadedPublicHistories.get(player.id);
  try {
    const [matches, ranked] = await Promise.allSettled([
      loadPlayerHistory(player.id, true),
      loadFreshRankings(),
      new Promise(resolve => setTimeout(resolve, 350))
    ]);
    if (ranked.status === "fulfilled") latestProfileRankings = ranked.value;
    if (matches.status === "rejected") {
      state.error = ranked.status === "rejected" ? "Match history and rating could not be updated." : "Match history could not be updated.";
    } else if (ranked.status === "rejected") {
      state.error = "Rating could not be updated.";
    }
    const changed = JSON.stringify(loadedPublicHistories.get(player.id)) !== JSON.stringify(before);
    const { route, id, params } = currentRoute();
    if (route === "player" && id === player.id) {
      const mode = selectedMode(params, "mode", defaultProfileMode(id));
      if (ranked.status === "fulfilled") {
        const stats = snapshotProfileStats(id, mode, latestProfileRankings.snapshot);
        const sidebar = view.querySelector(".profile-sidebar");
        const focusId = sidebar.contains(document.activeElement) ? document.activeElement.id : "";
        sidebar.innerHTML = rankedProfileContent(player, mode, params, stats);
        view.querySelector(".profile-ladder").innerHTML = profileLadderRank(id, stats, mode);
        if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
      }
      if (matches.status === "fulfilled") showProfileMatches(player, mode, params, changed);
    }
  } catch {
    state.error = "Profile could not be updated.";
  } finally {
    state.pending = false;
    paintProfileUpdate();
  }
}

function profileLadderRank(id, stats, mode) {
  const position = stats?.rank;
  if (!Number.isInteger(position) || position < 1) return "";
  const total = rankedPopulation[mode];
  const share = 100 * position / total;
  const top = share < 0.01 ? "&lt;0.01" : topPercentFormat.format(share);
  const index = leagues[mode].rankings.findIndex(player => player.id === id);
  const number = `#${rank(position)}`;
  const rankLabel = index < 0 ? `<strong>${number}</strong>`
    : `<a href="${href(leaderboardLink(mode, leaderboardPageForIndex(index), "", id))}" aria-label="View ladder rank ${number} on the ${modes[mode].shortLabel} leaderboard"><strong>${number}</strong></a>`;
  return `<p>${modes[mode].shortLabel} <span class="profile-ladder-divider" aria-hidden="true">|</span>
    Ladder rank ${rankLabel}${
    position <= total ? ` <span title="Based on ${rank(total)} ranked players counted on 17 Dec 2026">(top ${top}%)</span>` : ""
  }</p>`;
}

function rankedProfileContent(player, mode, params, stats) {
  const snapshot = latestProfileRankings?.snapshot;
  const tracked = snapshot ? snapshot.tracked : trackedRankings;
  const placement = tracked?.[player.id]?.modes[mode]?.placement;
  const board = snapshot?.boards[mode] ?? liveBoards[mode];
  const emptyRank = placement
    ? `${placement.played} of ${placement.required} placement games played this season.`
    : `This player is outside the captured top ${rank(board.players.length)} for this mode.`;
  return `${profileSummary(stats, mode, next => profileLink(player.id, next, params.get("queue")),
    emptyRank, loadedBestSeasons.get(player.id)?.[mode])}
    ${snapshotRatingChart(player, mode, stats, latestProfileRankings)}`;
}

function snapshotPlayerProfile(player, params) {
  const mode = selectedMode(params, "mode", defaultProfileMode(player.id));
  const stats = snapshotProfileStats(player.id, mode, latestProfileRankings?.snapshot);
  const historyLoaded = loadedPublicHistories.has(player.id);
  view.innerHTML = `
    <div class="profile-heading panel">
      <div class="profile-identity">${avatar(player)}<div>
        <div class="player-name"><h1 id="view-heading" tabindex="-1">${escapeText(player.name)}</h1>${countryFlag(player)}</div>
        <div class="profile-ladder">${profileLadderRank(player.id, stats, mode)}</div>
        <div class="profile-update-row">
          <button type="button" class="profile-update">Update</button>
        </div>
      </div></div>
    </div>
    <div class="profile-grid">
      <aside class="profile-sidebar" aria-label="Player statistics">
        ${rankedProfileContent(player, mode, params, stats)}
      </aside>
      <section class="public-match-loading" aria-label="Match history" aria-busy="true">
        <div class="panel empty"><p>Loading match history…</p></div>
        ${matchRefreshState}
      </section>
    </div>`;
  const loading = view.querySelector(".public-match-loading");
  view.querySelector(".profile-update").addEventListener("click", () => updatePlayerProfile(player));
  if (historyLoaded) {
    showProfileMatches(player, mode, params);
  } else {
    if (!pendingHistoryLoads.has(player.id)) {
      pendingHistoryLoads.set(player.id, loadPlayerHistory(player.id).finally(() => pendingHistoryLoads.delete(player.id)));
    }
    pendingHistoryLoads.get(player.id).then(() => {
      if (!loading.isConnected) return;
      showProfileMatches(player, mode, params);
      paintProfileUpdate();
    }).catch(() => {
      if (!loading.isConnected) return;
      loading.removeAttribute("aria-busy");
      loading.querySelector(".empty p").textContent = "Match history could not load. Select Update to try again.";
      paintProfileUpdate();
    });
  }
  paintProfileUpdate();
}

function playerProfile(player, params) {
  if (liveBoards) return snapshotPlayerProfile(player, params);
  const mode = selectedMode(params, "mode", defaultMode);
  const queue = matchFilter(params.get("queue")) ?? "all";
  const stats = leagues[mode].byPlayer.get(player.id);
  const ratingGames = stats.matches.slice(-20);
  const results = (queue !== "all" ? leagues[queue].byPlayer.get(player.id).matches.slice()
    : modeKeys.flatMap(key => leagues[key].byPlayer.get(player.id).matches))
    .sort((a, b) => b.playedAt - a.playedAt);
  view.innerHTML = `
    <div class="profile-heading panel">
      <div class="profile-identity">${avatar(player)}<div><div class="player-name"><h1 id="view-heading" tabindex="-1">${player.name}</h1>${countryFlag(player)}</div></div></div>
    </div>
    <div class="profile-grid">
      <aside class="profile-sidebar" aria-label="Player statistics">
        ${profileSummary(stats, mode, next => profileLink(player.id, next, queue))}
        ${ratingChart(ratingGames, stats.division, `Last ${ratingGames.length} ranked games`)}
        ${mode === defaultMode ? finishDistribution(stats) : ""}
      </aside>
      <section class="match-feed" aria-label="Match history">
        ${controls("filter", "Match mode filter", [["all", "All"], ...modeOptions], queue, next => profileLink(player.id, mode, next))}
      </section>
    </div>`;
  appendMatchHistory(view.querySelector(".match-feed"), results);
}

function matchStandings(match) {
  return standingsTable(match.results, result => playerLink(playersById.get(result.playerId), match.mode),
    result => finish(result, match.mode));
}

function missingResult(label) {
  return `<span class="muted" title="${label} unavailable">—</span>`;
}

function standingsTable(results, renderPlayer, renderResult, snapshot) {
  const ratings = snapshot?.ratings;
  return `<table class="history">
    <caption class="sr-only">Match standings</caption>
    <thead><tr><th scope="col">Result</th><th scope="col">Player</th><th scope="col" class="numeric">Points</th>${ratings ? `<th scope="col" class="numeric">Elo</th>` : ""}</tr></thead>
    <tbody>${results.map((result, index) => `<tr><td>${renderResult(result)}</td>
      <td>${renderPlayer(result)}</td>
      <td class="numeric">${result.points ?? missingResult("Points")}</td>
      ${ratings ? `<td class="numeric">${Number.isFinite(ratings[index]) ? rank(ratings[index]) : missingResult("Elo")}</td>` : ""}</tr>`).join("")}</tbody>
  </table>`;
}

function matchDetails(match, params) {
  const back = params.get("back") || "";
  const backRoute = readFragment(back.replace(/^#/, ""));
  const backId = backRoute.route === "player" ? backRoute.id : params.get("player");
  const player = playersById.get(backId);
  const backParams = back ? backRoute.params : params;
  const playerBack = player && profileLink(player.id, selectedMode(backParams, "mode", back ? defaultProfileMode(player.id) : match.mode),
    backParams.get("queue"));
  view.innerHTML = `
    <a class="back" href="${href(playerBack || leaderboardLink(match.mode, 1))}">${player ? `${player.name}’s profile` : "Leaderboard"}</a>
    <div class="section-head"><div><h1 id="view-heading" tabindex="-1">Match results</h1>
    <p>${modes[match.mode].label} · <time datetime="${match.playedAt.toISOString()}">${formatDate(match.playedAt)}</time></p></div></div>
    <div class="panel table-scroll">${matchStandings(match)}</div>`;
}

function render(moveFocus = false) {
  closeSuggestions();
  const previousControl = document.activeElement?.closest(".segmented") ? document.activeElement.id : "";
  const { route, id, params } = currentRoute();
  const home = !route || route === "home";
  const searching = route === "search" || (route === "leaderboard" && params.has("q"));
  const compactLookup = !home && !searching;
  const destination = compactLookup ? headerLookup : heroContent;
  if (playerLookup.parentElement !== destination) destination.append(playerLookup);
  headerLookup.hidden = !compactLookup;
  hero.hidden = compactLookup;
  view.hidden = home;
  document.body.classList.toggle("searching", searching);
  setCurrentPage("brand-home", home);
  setCurrentPage("nav-board", route === "leaderboard" && !searching);

  if (!searching) search.value = "";
  let leaderboardTarget;
  if (home) view.replaceChildren();
  else if (searching) searchResults(params);
  else if (route === "leaderboard") leaderboardTarget = leaderboard(params);
  else if (route === "player" && playersById.has(id)) playerProfile(playersById.get(id), params);
  else if (route === "match" && matches.has(id)) matchDetails(matches.get(id), params);
  else view.innerHTML = `<div class="panel empty"><h1 id="view-heading" tabindex="-1">Page not found</h1><p>That player or match may be outside the demo dataset.</p><a class="page-link" href="${appUrl("/")}">Search players</a></div>`;

  if (leaderboardTarget) {
    leaderboardTarget.focus({ preventScroll: true });
    leaderboardTarget.scrollIntoView({ block: "center", inline: "nearest" });
    return;
  }
  const heading = document.getElementById(home ? "headline" : "view-heading");
  if (!moveFocus) return;
  const replacement = previousControl && document.getElementById(previousControl);
  if (replacement) replacement.focus({ preventScroll: true });
  else {
    window.scrollTo(0, 0);
    heading.focus({ preventScroll: true });
  }
}

function setCurrentPage(id, current) {
  const nav = document.getElementById(id);
  if (current) nav.setAttribute("aria-current", "page");
  else nav.removeAttribute("aria-current");
}

function navigate(url) {
  if (localFile && location.hash !== url) {
    location.hash = url;
    return;
  }
  if (!localFile && `${location.pathname}${location.search}${location.hash}` !== url) history.pushState(null, "", url);
  render(true);
}

if (localFile) {
  document.getElementById("brand-home").href = appUrl("/");
  document.getElementById("nav-board").href = appUrl("/leaderboard");
}
document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || localFile) return;
  const link = event.target.closest("a[href]");
  const url = link?.getAttribute("href");
  if (!url?.startsWith("/") || url.startsWith("//") || link.target || link.hasAttribute("download")) return;
  event.preventDefault();
  navigate(url);
});
document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  document.querySelector("#main").focus();
});
view.addEventListener("click", event => {
  const toggle = event.target.closest(".match-detail-toggle");
  if (!toggle) return;
  const details = document.getElementById(toggle.getAttribute("aria-controls"));
  const expanded = details.hidden;
  details.hidden = !expanded;
  toggle.setAttribute("aria-expanded", String(expanded));
});
view.addEventListener("change", event => {
  const select = event.target;
  if (select.id === "leaderboard-country") navigate(leaderboardLink(select.dataset.mode, 1, select.value));
});
search.addEventListener("input", updateSuggestions);
search.addEventListener("focus", updateSuggestions);
search.addEventListener("keydown", moveSuggestion);
searchForm.addEventListener("focusout", event => {
  if (!searchForm.contains(event.relatedTarget)) closeSuggestions();
});
suggestionsList.addEventListener("pointerdown", event => {
  if (event.target.closest("[data-player]")) event.preventDefault();
});
suggestionsList.addEventListener("click", event => {
  const option = event.target.closest("[data-player]");
  if (option) navigate(profileLink(safeDecode(option.dataset.player)));
});
searchForm.addEventListener("submit", event => {
  event.preventDefault();
  const query = search.value.trim();
  if (!query) return;
  const player = suggestedPlayers[activeSuggestion] || playersById.get(query.toLowerCase());
  navigate(player ? profileLink(player.id) : searchLink(query));
});
window.addEventListener(localFile ? "hashchange" : "popstate", () => render(true));
render();
