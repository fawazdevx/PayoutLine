import { expect, test } from "bun:test";
import { MAIN_STAGES, PROBLEM_STATES } from "../src/domain/types";
import { seedDemo } from "../src/services/demo";
import { lifecycleRail, stoppedStage } from "../src/services/lifecycle";
import { makeCtx } from "./ctx";

test("ISC-83: the lifecycle rail places every problem payment at exactly one stage, per currency", async () => {
  const ctx = makeCtx({ isSiteAdmin: true });
  await seedDemo(ctx, { skipRoleCheck: true });
  const payments = await ctx.repo.listAllPayments(ctx.workspaceId);
  const rail = lifecycleRail(payments);

  expect(rail.map((s) => s.stage)).toEqual([...MAIN_STAGES]);
  const problems = payments.filter((p) => PROBLEM_STATES.has(p.state));
  expect(problems.length).toBeGreaterThan(0);
  expect(rail.reduce((n, s) => n + s.stopped, 0)).toBe(problems.length);

  for (const s of rail) {
    // Per-currency counts add up to the stopped payments that carry an amount.
    const withAmount = problems.filter((p) => stoppedStage(p) === s.stage && p.originalAmount).length;
    expect(s.stoppedAmounts.reduce((n, a) => n + a.count, 0)).toBe(withAmount);
    expect(new Set(s.stoppedAmounts.map((a) => a.currency)).size).toBe(s.stoppedAmounts.length);
    expect(s.sample.length).toBeLessThanOrEqual(25);
    expect(s.reached).toBeLessThanOrEqual(payments.length);
  }
  // Funding is reached by more payments than the final credit.
  expect(rail[0]?.reached ?? 0).toBeGreaterThanOrEqual(rail.at(-1)?.reached ?? 0);
});
