/**
 * Architecture boundaries:
 *  - domain and engine are pure: no @forge, storage, services or node I/O imports
 *  - nothing writes to Teamwork Graph (no connector SDK, no setObjects)
 *  - the bun:sqlite adapter is never imported by Forge code
 */
import { Glob } from "bun";

const rules: Array<{ dirs: string[]; banned: RegExp; why: string }> = [
  { dirs: ["src/domain", "src/engine"], banned: /from\s+["'](@forge\/|\.\.\/(\.\.\/)?(storage|services|api|actions|forge)\b|node:fs|bun:)/, why: "domain/engine must stay pure" },
  { dirs: ["src"], banned: /@forge\/teamwork-graph|setObjects|graph:connector/, why: "PayoutLine never writes to Teamwork Graph" },
  { dirs: ["src/forge", "src/api", "src/actions", "src/services", "src/index.ts"], banned: /storage\/sqlite|bun:sqlite/, why: "the SQLite adapter is for tests and the local harness only" },
];
const problems: string[] = [];
for (const r of rules) {
  for (const d of r.dirs) {
    const files = d.endsWith(".ts") ? [d] : await Array.fromAsync(new Glob("**/*.ts").scan(d), (f) => `${d}/${f}`);
    for (const f of files) {
      const text = await Bun.file(f).text();
      text.split("\n").forEach((line, i) => {
        if (r.banned.test(line) && !/^\s*(\*|\/\/)/.test(line)) problems.push(`${f}:${i + 1}: ${r.why}: ${line.trim()}`);
      });
    }
  }
}
const manifest = await Bun.file("manifest.yml").text();
if (/graph:connector|write:graph/.test(manifest)) problems.push("manifest.yml: requests a Teamwork Graph write capability");
if (problems.length) {
  console.error(`check-boundaries: ${problems.length} violation(s)\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("check-boundaries: domain/engine pure, no Teamwork Graph writes, no SQLite in Forge paths");
