// Asks npm and PyPI about a package, and turns the answers into one decision.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const NEW_DAYS = 30;
const POPULAR = 100_000;
const MAX_CHECKS = 60;
const DAY = 86_400_000;

async function get(url, fetcher) {
  const res = await fetcher(url, { signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

/** Returns { state: "missing" | "removed" | "new" | "ok" | "unreachable", days? }. */
export async function checkPackage({ registry, name }, fetcher = fetch, now = Date.now()) {
  try {
    let created;
    if (registry === "npm") {
      // Popular packages stop here, because their full record can be over 10 MB.
      const week = await get(`https://api.npmjs.org/downloads/point/last-week/${name}`, fetcher).catch(() => null);
      if (week?.downloads >= POPULAR) return { state: "ok" };
      const doc = await get(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, fetcher);
      if (!doc || !doc.versions || !Object.keys(doc.versions).length) return { state: "missing" };
      if (/-security/.test(doc["dist-tags"]?.latest ?? "")) return { state: "removed" };
      created = doc.time?.created;
    } else {
      const doc = await get(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`, fetcher);
      const uploads = Object.values(doc?.releases ?? {}).flat().map((f) => f.upload_time_iso_8601).sort();
      if (!uploads.length) return { state: "missing" };
      created = uploads[0];
    }
    const days = Math.floor((now - Date.parse(created)) / DAY);
    return days < NEW_DAYS ? { state: "new", days: Math.max(days, 0) } : { state: "ok" };
  } catch {
    return { state: "unreachable" };
  }
}

/** Reads .npmrc files to learn which names come from a private registry. */
export function privateNpm(cwd, home = homedir()) {
  const scopes = new Set();
  let everything = false;
  const read = (dir) => {
    let text = "";
    try {
      text = readFileSync(join(dir, ".npmrc"), "utf8");
    } catch {}
    for (const line of text.split(/\r?\n/)) {
      const [, scope, url] = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*["']?([^\s"']+)/.exec(line) ?? [];
      if (!url || /^https?:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/.test(url)) continue;
      if (scope) scopes.add(scope);
      else everything = true;
    }
  };
  read(home);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    read(dir);
    if (dir === dirname(dir)) break;
  }
  return (name) => everything || scopes.has(name.split("/")[0]);
}

const SITE = { npm: "npm", pypi: "PyPI" };
const quote = (p) => `"${p.name}"${p.from ? ` (listed in ${p.from})` : ""}`;

/** One decision for the whole command, or null when there is nothing to say. */
export async function decide(packages, { fetcher = fetch, now = Date.now(), skip = [], isPrivate = () => false } = {}) {
  const wanted = packages.filter((p) => !skip.includes(p.name) && !(p.registry === "npm" && !p.unknown && !p.otherRegistry && isPrivate(p.name)));
  const plain = wanted.filter((p) => !p.unknown && !p.otherRegistry);
  const checked = await Promise.all(plain.slice(0, MAX_CHECKS).map(async (p) => ({ p, ...(await checkPackage(p, fetcher, now)) })));

  const deny = [];
  const ask = [];
  for (const { p, state, days } of checked) {
    if (state === "missing")
      deny.push(`${quote(p)} does not exist on ${SITE[p.registry]}. The name was probably made up or misspelled. Anyone could register it later and fill it with malware.`);
    if (state === "removed") deny.push(`${quote(p)} was taken down by npm for security reasons.`);
    if (state === "new") ask.push(`${quote(p)} first appeared on ${SITE[p.registry]} ${days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`}. Attackers often register names that AI tools make up.`);
    if (state === "unreachable") ask.push(`${quote(p)} could not be checked, because ${SITE[p.registry]} did not answer.`);
  }
  for (const p of wanted) {
    if (p.unknown) ask.push(`The package name ${quote(p)} is filled in when the command runs, so it could not be checked.`);
    if (p.otherRegistry) ask.push(`This command installs from a different source, ${p.name}, which could not be checked.`);
  }
  if (plain.length > MAX_CHECKS) ask.push(`Only the first ${MAX_CHECKS} of ${plain.length} packages were checked.`);

  if (deny.length)
    return {
      decision: "deny",
      reason: `Package Check blocked this command.\n- ${[...deny, ...ask].join("\n- ")}\nDo not try to get around this. Find the real package name in the project's official documentation, or tell the user what you need. If the user knows the package is private, they can add its name to PACKAGE_CHECK_SKIP in their Claude Code settings.`,
    };
  if (ask.length) return { decision: "ask", reason: `Package Check needs you to look at this.\n- ${ask.join("\n- ")}` };
  return null;
}
