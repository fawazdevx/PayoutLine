/**
 * Validates manifest.yml against the JSON schema published in @forge/manifest
 * (the schema the Forge CLI uses), plus cross-references: every function
 * handler is exported by src/index.ts, every action key exists, and every
 * rovo:mcp tool is a GET action. `forge lint` (needs an Atlassian login) is
 * the authoritative check; this one runs offline in CI.
 */
import Ajv from "ajv";
import { parse } from "yaml";

const schema = await Bun.file("node_modules/@forge/manifest/out/schema/manifest-schema.json").json();

const manifest = parse(await Bun.file("manifest.yml").text());
const ajv = new Ajv({ allErrors: true, strict: false, allowUnionTypes: true });
const validate = ajv.compile(schema as object);
const problems: string[] = [];
if (!validate(manifest)) {
  for (const e of validate.errors ?? []) {
    // anyOf branches report every alternative; keep the informative ones.
    if (e.keyword === "anyOf" || e.keyword === "oneOf") continue;
    problems.push(`schema ${e.instancePath || "/"}: ${e.message}${e.params && "additionalProperty" in e.params ? ` (${e.params.additionalProperty})` : ""}`);
  }
}

const src = await Bun.file("src/index.ts").text();
const modules = manifest.modules ?? {};
for (const f of modules.function ?? []) {
  const exported = String(f.handler).replace(/^index\./, "");
  if (!new RegExp(`export (const|async function|function) ${exported}\\b`).test(src)) problems.push(`function ${f.key}: handler ${f.handler} is not exported by src/index.ts`);
}
const fnKeys = new Set((modules.function ?? []).map((f: { key: string }) => f.key));
const actions = new Map<string, { actionVerb: string; function: string }>((modules.action ?? []).map((a: { key: string; actionVerb: string; function: string }) => [a.key, a]));
for (const a of actions.values()) if (!fnKeys.has(a.function)) problems.push(`action uses unknown function ${a.function}`);
for (const agent of modules["rovo:agent"] ?? []) for (const k of agent.actions ?? []) if (!actions.has(k)) problems.push(`agent ${agent.key}: unknown action ${k}`);
for (const mcp of modules["rovo:mcp"] ?? []) {
  for (const k of mcp.tools ?? []) {
    const a = actions.get(k);
    if (!a) problems.push(`mcp ${mcp.key}: unknown action ${k}`);
    else if (a.actionVerb !== "GET") problems.push(`mcp ${mcp.key}: ${k} is ${a.actionVerb}; MCP tools must be read-only (GET)`);
  }
}
for (const m of [...(modules["jira:globalPage"] ?? []), ...(modules["jira:issuePanel"] ?? [])])
  if (m.resolver?.function && !fnKeys.has(m.resolver.function)) problems.push(`${m.key}: unknown resolver function`);

if (problems.length) {
  console.error(`manifest: ${problems.length} problem(s)\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`manifest: valid against @forge/manifest schema; ${fnKeys.size} functions, ${actions.size} actions, all cross-references resolve`);
