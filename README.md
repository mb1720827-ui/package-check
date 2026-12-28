# Package Check

A Claude Code plugin that stops your AI agent from installing npm and PyPI packages that do not exist or are only days old, and tells you why.

AI tools sometimes make up package names. Attackers register those names and wait. A 2026 study found [127 made-up names shared by five AI models](https://www.infoworld.com/article/4200884/top-ais-invent-same-fake-pypl-and-npm-package-names.html).

## Install

You need Node.js 18 or newer. In Claude Code, run:

```
/plugin marketplace add mb1720827-ui/package-check
/plugin install package-check@package-check
```

Then restart Claude Code. There is nothing to set up.

## What it does

| Package | What happens |
| --- | --- |
| Does not exist on npm or PyPI | Blocked, and Claude is told to find the real name |
| Taken down by npm for security | Blocked |
| First published less than 30 days ago | You are asked first |
| Name comes from a variable, or from another registry | You are asked first |
| The registry does not answer | You are asked first |
| Everything else | Nothing. Your normal permission rules apply |

It reads Bash and PowerShell commands that use npm, npx, pnpm, yarn, bun, pip, uv, uvx, pipx, poetry, pdm, rye or pipenv. When a command installs from `package.json` or `requirements.txt`, it checks the names listed there.

## Private packages

Scopes with their own registry in `.npmrc` are skipped. For anything else, list the names in your Claude Code `settings.json`:

```json
{ "env": { "PACKAGE_CHECK_SKIP": "my-private-package, another-one" } }
```

## What it does not do

- It does not scan code for malware. A package older than 30 days passes, even if a recent version is harmful.
- It does not check the packages that your packages depend on.
- It does not check `pyproject.toml` or lockfiles, or installs started inside a script such as `./setup.sh`.
- It is a safety net for honest mistakes, not a wall against an agent that is trying to get past it.

[SlopSquatShield](https://github.com/agivanttechnologies/SlopSquatShield) and [pkgsniff](https://github.com/Djain912/pkgsniff) run more checks and cover more languages.

## Privacy

It sends package names to npm and PyPI, and nothing else. There is no account and no tracking.

## Tests

```
npm test
```
