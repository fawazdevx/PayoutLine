/** Every doc the README links exists, and every repo path a doc cites in backticks exists. */
import { existsSync } from "node:fs";
import { Glob } from "bun";

const problems: string[] = [];
const files = ["README.md", ...(await Array.fromAsync(new Glob("docs/**/*.md").scan(".")))];
for (const f of files) {
  const text = await Bun.file(f).text();
  const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ".";
  for (const m of text.matchAll(/\]\(([^)#\s]+\.md)\)/g)) {
    const target = m[1] ?? "";
    if (/^https?:/.test(target)) continue;
    const path = `${dir}/${target}`;
    if (!existsSync(path)) problems.push(`${f}: broken link ${target}`);
  }
  for (const m of text.matchAll(/`((?:src|scripts|tests|static|docs)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|md|json))`/g)) {
    if (!existsSync(m[1] ?? "")) problems.push(`${f}: cites missing path ${m[1]}`);
  }
}
if (problems.length) {
  console.error(`check-docs: ${problems.length} problem(s)\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`check-docs: ${files.length} documents, all links and cited paths exist`);
