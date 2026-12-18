/**
 * Money is integer minor units (bigint) everywhere it is computed. This check
 * fails on float arithmetic primitives in the money paths: Number/parseFloat
 * on amounts, toFixed, Math.round on money, and floating literals in arithmetic.
 * Incident statistics (counts, z-scores) legitimately use floats and are out of scope.
 */
import { Glob } from "bun";

const DIRS = ["src/domain", "src/engine/spine", "src/engine/reconciliation", "src/engine/exposure"];
const BANNED: Array<[RegExp, string]> = [
  [/\bparseFloat\s*\(/, "parseFloat"],
  [/\.toFixed\s*\(/, "toFixed"],
  [/\bMath\.(round|floor|ceil)\s*\(/, "Math rounding"],
  [/\bNumber\s*\(\s*[^)]*(amount|fee|rate|minor|value)/i, "Number() on a money value"],
  [/[^\w.]\d+\.\d+\s*[*/+-]|[*/+-]\s*\d+\.\d+(?![\w.])/, "floating literal in arithmetic"],
];
const ALLOW = /money-check:\s*allow/;
const problems: string[] = [];
for (const dir of DIRS) {
  for await (const file of new Glob("**/*.ts").scan(dir)) {
    const path = `${dir}/${file}`;
    const lines = (await Bun.file(path).text()).split("\n");
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
      if (ALLOW.test(line) || /^\s*\*/.test(line)) return;
      for (const [re, name] of BANNED) if (re.test(code)) problems.push(`${path}:${i + 1}: ${name}: ${line.trim()}`);
    });
  }
}
if (problems.length) {
  console.error(`check-money: ${problems.length} float operation(s) in money paths\n${problems.join("\n")}`);
  process.exit(1);
}
console.log(`check-money: no float arithmetic in ${DIRS.join(", ")}`);
