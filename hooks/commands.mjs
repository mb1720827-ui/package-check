// Finds the packages a shell command would install or run.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

/**
 * Splits a command line into simple commands, each a list of words.
 * shortcut: not a full shell parser. $(...) inside double quotes is not looked into.
 */
export function splitCommands(line, powershell = false) {
  const escape = powershell ? "`" : "\\";
  const commands = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const heredocs = [];
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === escape && i + 1 < line.length) {
      const next = line[++i];
      if (next === "\r" && line[i + 1] === "\n") i++;
      else if (next !== "\n") word = (word ?? "") + next;
    } else if (powershell && c === "@" && /^@(['"])\r?\n/.test(line.slice(i, i + 4))) {
      // A here-string is text, not commands.
      const end = line.indexOf(`\n${line[i + 1]}@`, i);
      word = (word ?? "") + "text";
      i = end < 0 ? line.length : end + 2;
    } else if (c === "'" || c === '"') {
      word ??= "";
      for (i++; i < line.length && line[i] !== c; i++) {
        if (c === '"' && line[i] === escape && i + 1 < line.length) i++;
        word += line[i];
      }
    } else if (!powershell && c === "<" && line[i + 1] === "<" && line[i + 2] !== "<") {
      const [all, , quote, name] = /^<<(-?)\s*(['"]?)([\w.-]+)\2/.exec(line.slice(i, i + 200)) ?? [];
      if (name) {
        heredocs.push(name);
        i += all.length - 1;
      }
    } else if (c === "\n") {
      endCommand();
      // Skip the text of any here-documents that start on this line.
      while (heredocs.length) {
        const name = heredocs.shift();
        let end = i;
        do {
          const start = end + 1;
          end = line.indexOf("\n", start);
          if (end < 0) end = line.length;
          i = end;
          if (line.slice(start, end).trim() === name) break;
        } while (end < line.length);
      }
    } else if (c === "#" && word === null) {
      const end = line.indexOf("\n", i);
      i = (end < 0 ? line.length : end) - 1;
    } else if (";|&(){}".includes(c) || (c === "`" && !powershell)) {
      // ${VAR} belongs to the word; $( starts a new command.
      if (c === "{" && word?.endsWith("$")) {
        const end = line.indexOf("}", i);
        word += line.slice(i, end < 0 ? line.length : end + 1);
        i = end < 0 ? line.length : end;
      } else endCommand();
    } else if (/\s/.test(c)) endWord();
    else if ((c === ">" || c === "<") && !(word && /[\w\]]$/.test(word) && !/^\d$/.test(word))) {
      // Redirection: drop the file name that follows.
      word = null;
      const rest = /^[<>&\d]*\s*[^\s;|&()]*/.exec(line.slice(i))[0];
      i += Math.max(rest.length, 1) - 1;
    } else word = (word ?? "") + c;
  }
  endCommand();
  return commands;
}

const program = (word) => word.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|ps1|bat)$/, "");

const NPM_ADD = new Set("install i in ins inst insta instal isnt isnta isntal isntall add ci clean-install install-test it".split(" "));
const WRAPPERS = new Set("sudo env command exec nohup time xargs then do else if while ! & corepack doas cross-env nice stdbuf".split(" "));

// Options followed by a separate value, which must not be read as a package name.
const NPM_VALUES = new Set(
  "--prefix --workspace --registry --tag --loglevel --cache --userconfig --globalconfig --omit --include --filter -F -C --dir --cwd --store-dir --otp --before --install-strategy --cpu --os --libc --script-shell --modules-folder --mutex --network-timeout --backend --config --call --node-options --package".split(" "),
);
const PIP_VALUES = new Set(
  "-r --requirement --requirements -c --constraint --constraints -t --target -i --index-url --extra-index-url --index --default-index -f --find-links --prefix --root --python -p --platform --python-version --implementation --abi --group -G --extra -E --extras --source --only-binary --no-binary --timeout --retries --proxy --cert --client-cert --trusted-host --progress-bar --upgrade-strategy --cache-dir --log --src -e --editable --with --with-requirements --with-editable --from --directory --project --package --exclude-newer --suffix --spec --pip-args --branch --rev --tag --optional --marker --bounds --index-strategy --resolution --config-settings -C --directory --override --overrides --link-mode --env-file --color --categories".split(" "),
);

/** Separates plain words from options. first: stop at the first plain word, because the rest belongs to the tool being run. */
function readArgs(args, takesValue, first = false) {
  const plain = [];
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      plain.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      plain.push(a);
      if (first) break;
    }
    else if (a.startsWith("--") && a.includes("=")) options.push([a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]);
    else if (takesValue.has(a)) options.push([a, args[++i] ?? ""]);
    else options.push([a, ""]);
  }
  const values = (...names) => options.filter(([o]) => names.includes(o)).map(([, v]) => v);
  return { plain, values, has: (...names) => options.some(([o]) => names.includes(o)) };
}

const isUnknown = (s) => /[$%`]|^!/.test(s);

/** The registry name in an npm spec, or null when it does not come from a registry. */
export function npmName(spec) {
  const real = /^(?:@[^/@]+\/)?[^/@]+@npm:(.+)$/.exec(spec)?.[1] ?? spec.replace(/^npm:/, "");
  if (/^[.~/\\]|^[a-z]:[\\/]|:\/\/|^(file|link|workspace|portal|patch|git|github|gitlab|bitbucket|gist|jsr|catalog|https?):|\.(tgz|tar\.gz|tar)$/i.test(real)) return null;
  const m = /^(@[^/@\s]+\/[^/@\s]+|[^/@\s]+)(?:@(.*))?$/.exec(real);
  if (!m || /^(git|https?|file|link|workspace|portal|patch|catalog|github|jsr):|:\/\//i.test(m[2] ?? "")) return null;
  return m[1];
}

/** The registry name in a pip requirement, or null when it does not come from a registry. */
export function pipName(spec) {
  const text = spec.trim();
  if (/^[.~/\\]|^[a-z]:[\\/]|:\/\/|\.(whl|zip|tar\.gz|tgz)$/i.test(text) || /^[^;]*\s@\s/.test(text)) return null;
  return /^([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)\s*(?:\[[^\]]*\])?\s*(?:$|[=<>!~;@,(\s])/i.exec(text)?.[1] ?? null;
}

const readText = (path) => {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
};

/** Looks for a file in a folder and the folders above it, as npm does. */
function findUp(cwd, ...parts) {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const path = join(dir, ...parts);
    if (existsSync(path)) return path;
    if (dir === dirname(dir)) return null;
  }
}

function fromPackageJson(cwd) {
  const path = findUp(cwd, "package.json");
  let json;
  try {
    json = JSON.parse(readText(path));
  } catch {
    return [];
  }
  const wanted = { ...json?.optionalDependencies, ...json?.devDependencies, ...json?.dependencies };
  return Object.entries(wanted)
    .filter(([name]) => !findUp(dirname(path), "node_modules", name, "package.json"))
    .map(([name, version]) => npmName(`${name}@${version}`))
    .filter(Boolean)
    .map((name) => ({ registry: "npm", name, from: "package.json" }));
}

function fromRequirements(file, cwd, seen = new Set()) {
  const path = isAbsolute(file) ? file : resolve(cwd, file);
  if (seen.has(path)) return [];
  seen.add(path);
  const found = [];
  for (const raw of (readText(path) ?? "").replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    const nested = /^(?:-r|--requirement)[\s=]+(.+)$/.exec(line)?.[1];
    if (nested) found.push(...fromRequirements(nested, dirname(path), seen));
    else if (/^(-i|--index-url|--extra-index-url)\b/.test(line)) found.push({ registry: "pypi", otherRegistry: true, name: line.split(/[\s=]+/)[1] ?? "" });
    else if (line && !line.startsWith("-")) {
      const name = pipName(line);
      if (name) found.push({ registry: "pypi", name, from: file });
    }
  }
  return found;
}

function npmPackages(tool, args, cwd) {
  const direct = tool === "npx" || tool === "bunx" || tool === "pnpx";
  // -w takes a name in npm but not in pnpm. -p names a package only for tools that run one.
  const takesValue = new Set(NPM_VALUES);
  if (tool === "npm") takesValue.add("-w");
  let { plain, values, has } = readArgs(args, takesValue);
  const runs = direct || plain[0] === "dlx" || (plain[0] === "exec" && tool === "npm") || (plain[0] === "x" && ["npm", "bun"].includes(tool));
  if (runs) {
    const rest = direct ? args : args.slice(args.indexOf(plain[0]) + 1);
    const word = plain[0];
    ({ plain, values, has } = readArgs(rest, takesValue.add("-p").add("-c"), true));
    if (!direct) plain.unshift(word);
  }
  const where = resolve(cwd, values("--prefix", "-C", "--dir", "--cwd").at(-1) ?? "");
  const action = direct ? "run" : plain.shift();
  const other = values("--registry").filter((r) => !/^https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/.test(r));
  const flag = other.map((name) => ({ registry: "npm", otherRegistry: true, name }));
  const named = (specs) => [
    ...flag,
    ...specs.map((s) => (isUnknown(s) ? { registry: "npm", unknown: true, name: s } : { registry: "npm", name: npmName(s) })).filter((p) => p.name),
  ];

  if (runs) {
    if (has("--no-install", "--no", "--help", "--version", "-v", "-h")) return [];
    const packages = values("--package", "-p").filter(Boolean);
    if (packages.length) return named(packages);
    // An installed tool runs from this project, so nothing is downloaded. dlx always downloads.
    const spec = plain[0];
    if (!spec || (action !== "dlx" && findUp(where, "node_modules", ".bin", npmName(spec) ?? spec))) return [];
    return named([spec]);
  }
  if ((action === "create" || action === "init" || action === "innit") && plain[0]) {
    // "npm create vite" runs the package create-vite. "@scope" runs @scope/create.
    const name = npmName(plain[0]) ?? (/^@[^/@]+(@|$)/.test(plain[0]) ? plain[0].replace(/(.)@.*$/, "$1") : null);
    if (isUnknown(plain[0])) return named([plain[0]]);
    if (!name) return [];
    if (!name.startsWith("@")) return named([name.startsWith("create-") ? name : `create-${name}`]);
    const [scope, rest] = name.split("/");
    return named([rest ? `${scope}/${rest.startsWith("create-") ? rest : `create-${rest}`}` : `${scope}/create`]);
  }
  if (tool === "yarn" && action === "global") plain.shift();
  else if (!NPM_ADD.has(action) && !(tool === "yarn" && action === undefined && !has("--version", "-v", "--help", "-h"))) return [];
  if (has("--help", "-h")) return [];
  return plain.length ? named(plain) : [...flag, ...fromPackageJson(where)];
}

function pipPackages(args, cwd, { run = false } = {}) {
  const { plain, values, has } = readArgs(args, PIP_VALUES, run);
  if (has("--help", "-h") || (has("--version", "-V") && !plain.length)) return [];
  const other = values("-i", "--index-url", "--extra-index-url", "--index", "--default-index").filter((r) => !/^https:\/\/pypi\.org\/simple\/?$/.test(r));
  const specs = [...(run ? (values("--from", "--spec").length ? [] : plain.slice(0, 1)) : plain), ...values("--from", "--spec"), ...values("--with").flatMap((v) => v.split(","))];
  return [
    ...other.map((name) => ({ registry: "pypi", otherRegistry: true, name })),
    ...specs
      .filter(Boolean)
      .map((s) => (isUnknown(s) ? { registry: "pypi", unknown: true, name: s } : { registry: "pypi", name: pipName(s) }))
      .filter((p) => p.name),
    ...values("-r", "--requirement", "--requirements", "--with-requirements").flatMap((f) => fromRequirements(f, cwd)),
  ];
}

const TOOL = /^(npm|pnpm|yarn|bun|npx|bunx|pnpx|pip[\d.]*|uvx?|pipx|poetry|pdm|rye|pipenv|python[\d.]*|py|bash|sh|zsh)$/;

/** Every package the command would fetch: { registry, name, from?, unknown?, otherRegistry? }. */
export function findPackages(line, cwd, powershell = false, depth = 0) {
  const found = [];
  let here = cwd;
  for (const all of splitCommands(line, powershell)) {
    let words = all;
    while (words.length && (WRAPPERS.has(words[0]) || /^\w+=/.test(words[0]) || words[0] === "timeout")) {
      if (words[0] === "timeout") words = words.slice(words.findIndex((w, i) => i > 0 && !w.startsWith("-")) + 1 || words.length);
      else {
        words = words.slice(1);
        // Options of sudo, env or xargs.
        if (words[0]?.startsWith("-")) {
          const at = words.findIndex((w) => TOOL.test(program(w)));
          words = at < 0 ? [] : words.slice(at);
        }
      }
    }
    if (!words.length) continue;
    let tool = program(words[0]);
    let args = words.slice(1);

    if (["cd", "set-location", "pushd", "sl", "chdir"].includes(tool)) {
      const to = args.filter((a) => !/^-|^\/d$/i.test(a))[0];
      // Git Bash writes C:\x as /c/x.
      if (to) here = resolve(here, process.platform === "win32" ? to.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : to);
      continue;
    }
    if (depth < 3) {
      const isPs = tool === "powershell" || tool === "pwsh";
      const at = args.findIndex((a) => (isPs ? /^-c(o.*)?$/i : tool === "cmd" ? /^\/[ck]$/i : /^-[a-z]*c$/).test(a));
      if (at >= 0 && (isPs || ["bash", "sh", "zsh", "dash", "cmd"].includes(tool))) {
        const inner = isPs || tool === "cmd" ? args.slice(at + 1).join(" ") : (args[at + 1] ?? "");
        found.push(...findPackages(inner, here, isPs, depth + 1));
        continue;
      }
    }
    if (/^(python[\d.]*|py)$/.test(tool)) {
      const at = args.indexOf("-m");
      if (at < 0 || !/^(pip|pipx|uv)$/.test(args[at + 1] ?? "")) continue;
      tool = args[at + 1];
      args = args.slice(at + 2);
    }

    if (["npm", "pnpm", "yarn", "bun", "npx", "bunx", "pnpx"].includes(tool)) found.push(...npmPackages(tool, args, here));
    else if (/^pip[\d.]*$/.test(tool)) {
      const at = args.findIndex((a) => a === "install" || a === "download" || a === "wheel");
      if (at >= 0) found.push(...pipPackages(args.slice(at + 1), here));
    } else if (tool === "uvx") found.push(...pipPackages(args, here, { run: true }));
    else if (tool === "uv") {
      const plain = readArgs(args, PIP_VALUES).plain;
      const [first, second] = plain;
      const rest = (word) => args.slice(args.indexOf(word) + 1);
      if (first === "add") found.push(...pipPackages(rest("add"), here));
      else if (first === "pip" && second === "install") found.push(...pipPackages(rest("install"), here));
      else if (first === "tool" && second === "install") found.push(...pipPackages(rest("install"), here));
      else if (first === "tool" && second === "run") found.push(...pipPackages(rest("run"), here, { run: true }));
      else if (first === "run") found.push(...readArgs(rest("run"), PIP_VALUES, true).values("--with").flatMap((v) => pipPackages(v.split(","), here)));
    } else if (tool === "pipx") {
      const at = args.findIndex((a) => a === "install" || a === "run");
      if (at >= 0) found.push(...pipPackages(args.slice(at + 1), here, { run: args[at] === "run" }));
    } else if (tool === "poetry" || tool === "pdm" || tool === "rye") {
      const at = args.indexOf("add");
      if (at >= 0) found.push(...pipPackages(args.slice(at + 1), here));
    } else if (tool === "pipenv") {
      const at = args.indexOf("install");
      if (at >= 0) found.push(...pipPackages(args.slice(at + 1), here));
    }
  }
  const seen = new Set();
  return found.filter((p) => {
    const key = `${p.registry} ${p.name}`;
    return !seen.has(key) && seen.add(key);
  });
}
