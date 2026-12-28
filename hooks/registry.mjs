// Asks npm and PyPI about a package, and turns the answers into one decision.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isPublic } from "./commands.mjs";

export const NEW_DAYS = 30;
const POPULAR = 100_000;
const MAX_CHECKS = 60;
const DAY = 86_400_000;

async function get(url, fetcher, stop) {
  const signal = AbortSignal.timeout(8_000);
  const res = await fetcher(url, { signal: stop ? AbortSignal.any([signal, stop]) : signal, headers: { accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

/** Returns { state: "missing" | "removed" | "new" | "ok" | "unreachable", days? }. */
export async function checkPackage({ registry, name }, fetcher = fetch, now = Date.now()) {
  try {
    let created;
    if (registry === "npm") {
      // Ask for both at once. A popular package needs no more checks, and its full record can be over 10 MB, so stop that download.
      const stop = new AbortController();
      const record = get(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, fetcher, stop.signal);
      record.catch(() => {});
      const week = await get(`https://api.npmjs.org/downloads/point/last-week/${name}`, fetcher).catch(() => null);
      if (week?.downloads >= POPULAR) {
        stop.abort();
        return { state: "ok" };
      }
      const doc = await record;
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

const GUESS = "a setting in .npmrc whose name is only filled in later";

/** One side of an .npmrc line, read as npm does: quotes as JSON, otherwise up to a comment. */
function iniValue(text) {
  let t = text.trim();
  if (!/^(".*"|'.*')$/s.test(t)) return t.replace(/[;#].*$/, "").trim();
  if (t[0] === "'") t = t.slice(1, -1);
  try {
    return String(JSON.parse(t));
  } catch {
    return t;
  }
}

/**
 * Reads .npmrc files and returns a lookup from a package name to { trusted, urls, isPublicToo }. urls are the registries other than the public one.
 * Only the person's own .npmrc is trusted. One inside a project may have come from someone else, so every
 * registry it names counts. That way a harmless line cannot hide a harmful one.
 */
export function npmRegistry(cwd, home = homedir()) {
  const read = (dir) => {
    let text = "";
    try {
      text = readFileSync(join(dir, ".npmrc"), "utf8");
    } catch {}
    return text.replace(/^\uFEFF/, "").split(/[\r\n]+/).flatMap((line) => {
      const at = line.indexOf("=");
      const key = iniValue(line.slice(0, Math.max(at, 0)));
      // npm fills in ${NAME} in setting names too, so this one could turn out to be a registry.
      if (key.includes("${") && !key.startsWith("//")) return [{ scope: "", url: GUESS, guess: true }];
      const [, scope = ""] = /^(?:(@[^:]+):)?registry(?:\[\])?$/.exec(key) ?? [null, null];
      const url = iniValue(line.slice(at + 1));
      return scope !== null && url ? [{ scope, url }] : [];
    });
  };
  const guesses = [];
  const own = new Map(read(home).filter((r) => !r.guess).map(({ scope, url }) => [scope, url]));
  const project = [];
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (dir !== resolve(home)) for (const r of read(dir)) (r.guess ? guesses : project).push(r);
    if (dir === dirname(dir)) break;
  }
  const lookup = (name) => {
    const keys = [name.split("/")[0], ""];
    const urls = project.filter((r) => keys.includes(r.scope) && !isPublic(r.url)).map((r) => r.url);
    const key = project.some((r) => r.scope === keys[0]) ? keys[0] : "";
    if (urls.length) return { trusted: false, urls, isPublicToo: project.some((r) => r.scope === key && isPublic(r.url)) };
    for (const key of keys) {
      if (project.some((r) => r.scope === key)) break;
      if (own.has(key)) return { trusted: !isPublic(own.get(key)), urls: [] };
    }
    return { trusted: false, urls: [] };
  };
  // A guess adds a question. It never replaces the normal check.
  return (name) => {
    const { trusted, urls, isPublicToo } = lookup(name);
    if (!guesses.length) return { trusted, urls, isPublicToo };
    return { trusted: false, urls: [...urls, ...guesses.map((r) => r.url)], isPublicToo: urls.length ? isPublicToo : !trusted };
  };
}

const SITE = { npm: "npm", pypi: "PyPI" };
/** Names come from commands and files that others may have written, so none may add lines or long text to a message. */
const show = (text) => {
  const clean = text.replace(/[^\x20-\x7e]/g, "?");
  return clean.length > 100 ? `${clean.slice(0, 100)}...` : clean;
};
const quote = (p) => `"${show(p.name)}"${p.from ? ` (listed in ${show(p.from)})` : ""}`;
/** Shows where a source really points, without any login in it. */
const source = (name) => {
  if (name === GUESS) return name;
  try {
    const { protocol, host, pathname } = new URL(name);
    // The end of a host name says who owns it, so a long one loses its start.
    return `${protocol}//${host.length > 100 ? `...${host.slice(-100)}` : host}${show(pathname)}`;
  } catch {
    return "at an address that could not be read";
  }
};

/** One decision for the whole command, or null when there is nothing to say. */
export async function decide(packages, { fetcher = fetch, now = Date.now(), skip = [], registryOf = () => ({ urls: [] }) } = {}) {
  const isPlain = (p) => !p.unknown && !p.unreadable && !p.otherRegistry;
  const wanted = new Map();
  for (const p of packages) {
    const from = p.registry === "npm" && isPlain(p) ? registryOf(p.name, p.dir) : { urls: [] };
    if (skip.includes(p.name) || from.trusted) continue;
    const entries = from.urls.length ? from.urls.map((name) => ({ registry: "npm", otherRegistry: true, name })) : [p];
    if (from.isPublicToo) entries.push(p);
    for (const entry of entries) if (!skip.includes(entry.name)) wanted.set(`${entry.registry} ${entry.name}`, entry);
  }
  const plain = [...wanted.values()].filter(isPlain);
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
  for (const p of wanted.values()) {
    if (p.unknown) ask.push(`${quote(p)} is only filled in when the command runs, so it could not be checked.`);
    if (p.unreadable) ask.push(`What ${quote(p)} contains could not be read before the command runs.`);
    if (p.otherRegistry) ask.push(`This command uses a different package source, ${source(p.name)}, which could not be checked.`);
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
