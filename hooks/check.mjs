// PreToolUse hook. Prints a decision only when something is wrong, so normal permission rules still apply.
import { findPackages } from "./commands.mjs";
import { decide, npmRegistry } from "./registry.mjs";

const answer = (decision, reason) =>
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));

try {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { tool_name, tool_input, cwd = process.cwd() } = JSON.parse(input);
  const packages = findPackages(tool_input?.command ?? "", cwd, tool_name === "PowerShell");
  if (packages.length) {
    const skip = (process.env.PACKAGE_CHECK_SKIP ?? "").split(/[\s,]+/).filter(Boolean);
    // A command can install into other folders, each with its own .npmrc.
    const lookups = new Map();
    const registryOf = (name, dir = cwd) => {
      if (!lookups.has(dir)) lookups.set(dir, npmRegistry(dir));
      return lookups.get(dir)(name);
    };
    const result = await decide(packages, { skip, registryOf });
    if (result) answer(result.decision, result.reason);
  }
} catch (error) {
  answer("ask", `Package Check hit a problem and could not check this command: ${error.message}`);
}
