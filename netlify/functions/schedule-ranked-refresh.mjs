export const config = { schedule: "*/20 * * * *" };

const dispatchUrl = "https://api.github.com/repos/MOldrn/HexRank/actions/workflows/collect-ranked.yml/dispatches";

export default async function scheduleRankedRefresh() {
  const token = process.env.HEXRANK_GITHUB_DISPATCH_TOKEN;
  if (!token) throw new Error("HEXRANK_GITHUB_DISPATCH_TOKEN is missing.");

  const response = await fetch(dispatchUrl, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "HexRank-Netlify-Scheduler"
    },
    body: JSON.stringify({ ref: "main", inputs: { source: "netlify" } }),
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`GitHub rejected the scheduled refresh (HTTP ${response.status}).`);

  console.log("GitHub accepted the scheduled ranked refresh.");
  return new Response(null, { status: 204 });
}
