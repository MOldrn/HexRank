export async function declineOptionalCookies(page) {
  const consent = page.locator(".fc-consent-root");
  const decline = consent.getByRole("button", { name: /^(do not consent|reject all|necessary only)$/i }).first();
  if (await decline.isVisible()) {
    await decline.click({ timeout: 5000 });
    return true;
  }
  const manage = consent.getByRole("button", { name: "Manage options", exact: true });
  if (!(await manage.isVisible())) return false;
  await manage.click({ timeout: 5000 });
  await consent.locator("button.fc-confirm-choices:visible").first().click({ timeout: 7000 });
  return true;
}

export async function readTrackedRankings(page, name, countryCodes) {
  const url = `https://colonist.io/profile/${encodeURIComponent(name)}`;
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  if (!response?.ok() || page.url() !== url) throw new Error("Public profile could not be opened");
  const root = page.locator("#profile_react_root");
  const ranked = root.getByRole("button", { name: "Ranked See all", exact: true });
  await ranked.waitFor({ timeout: 8000 });
  await declineOptionalCookies(page);
  try {
    await ranked.click({ timeout: 6000 });
  } catch (error) {
    if (!(await declineOptionalCookies(page))) throw error;
    await ranked.click({ timeout: 6000 });
  }
  await root.getByRole("heading", { name: `${name}'s Ranked`, exact: true }).waitFor({ timeout: 8000 });
  await root.getByText("Rating", { exact: true }).first().waitFor({ timeout: 8000 });
  const entries = await root.evaluate(container => {
    return ["Base Game", "1v1"].map(icon => {
      const card = container.querySelector(`img[alt="${icon}"]`)?.parentElement?.parentElement?.parentElement;
      const [progress, stats] = card?.children[1]?.children ?? [];
      return {
        progress: progress?.innerText.trim() ?? "",
        stats: Array.from(stats?.children ?? [], field =>
          Array.from(field.children, value => value.textContent.trim()))
      };
    });
  });
  const regions = new Intl.DisplayNames(["en"], { type: "region" });
  const countries = new Map(countryCodes.map(code => [regions.of(code), code]));
  const parseRank = value => /^#[\d,]+$/.test(value) ? Number(value.slice(1).replaceAll(",", "")) : null;
  const modes = Object.fromEntries(entries.map(({ progress, stats }, index) => {
    const mode = index === 0 ? "classic4p" : "classic1v1";
    const fields = Object.fromEntries(stats.filter(field => field.length === 2));
    const placement = progress.match(/^(\d+)\s*\/\s*(\d+) placement games played$/);
    if (placement) return [mode, { placement: { played: Number(placement[1]), required: Number(placement[2]) } }];
    const division = progress.match(/^(Bronze|Silver|Gold|Platinum|Diamond)(?: [IVX]+)?$/)?.[1];
    const rating = Number(fields.Rating?.replaceAll(",", ""));
    const games = Number(fields.Games?.replaceAll(",", ""));
    const winRate = Number(fields["Win %"]?.match(/^([\d.]+)%$/)?.[1]);
    if (!division || !Number.isSafeInteger(rating) || !Number.isSafeInteger(games) || !(winRate >= 0 && winRate <= 100)) {
      throw new Error(`Unexpected public ranked stats for ${mode}`);
    }
    const countryField = stats.find(([label, value]) => countries.has(label) && parseRank(value) !== null);
    return [mode, {
      division, divisionLabel: progress, rating, games, winRate, rank: parseRank(fields.Global),
      country: countryField ? countries.get(countryField[0]) : null,
      countryRank: countryField ? parseRank(countryField[1]) : null
    }];
  }));
  return { collectedAt: new Date().toISOString(), modes };
}
