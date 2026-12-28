# Package Check

A Claude Code plugin that stops an AI agent from installing npm or PyPI packages that do not exist or are only days old, and says why.

Goal: a working first version people can install from GitHub.

## Features

1. Read every shell command Claude is about to run, in Bash and PowerShell, and find the packages it would install or run.
2. Block names that do not exist, and names npm has removed for security.
3. Ask the person before installing a package that is less than 30 days old.
4. Check new entries in `package.json` and `requirements.txt` when the command installs from them.
5. Explain every decision in plain words. Say nothing when all is well.

## Stack

Node.js 20.3 or newer, no dependencies, one PreToolUse hook. Node's own test runner.

## Checklist

- [x] 1. Project and plugin files
- [x] 2. Reading commands, with tests
- [x] 3. Checking the registries, with tests
- [x] 4. Tested with the real registries and with Claude Code itself
- [x] 5. README
- [x] 6. On GitHub (private for now), installed from there and working

## Facts used (checked 28 December 2026)

- Five AI models invented the same 127 package names, and 53 were still free to register in April 2026. [InfoWorld](https://www.infoworld.com/article/4200884/top-ais-invent-same-fake-pypl-and-npm-package-names.html)
- Hook output format, and matching both `Bash` and `PowerShell`: [Claude Code hooks](https://code.claude.com/docs/en/hooks)
- Other tools do this job. SlopSquatShield and pkgsniff run more checks and cover more languages. This one aims to be the smallest to install and to work the same on Windows.

## Decisions

- Block only what is certain (the name is not in the registry). Ask about what is only suspicious (the package is new). A person decides, not the plugin.
- The hook never answers "allow", because that would skip Claude Code's own permission prompt.
- If a registry cannot be reached, ask, instead of letting it through silently.
- npm packages with 100,000 downloads a week skip the age check. The full record of a popular package can be over 10 MB.
- Names from a private registry in the person's own `~/.npmrc` are skipped, because the public registry cannot answer for them. A project's `.npmrc` leads to a question, because it may have come from someone else.

## Needs Temi

- Decide whether to make the repository public. Nobody else can install the plugin while it is private.
- GitHub Actions does not start on the mb1720827-ui account. Other repositories there have failing runs too. Check Settings, then Billing and licensing, on GitHub.
