import sql, { migrationRunner } from "@forge/sql";
import { migrations } from "./schema";
import type { SqlExecutor, SqlParam } from "./sql";

/** Forge SQL executor. Forge provides one database per installation, so tenancy is enforced twice: by the platform and by workspace_id. */
export const forgeSqlExecutor: SqlExecutor = {
  async query<T>(query: string, params: SqlParam[] = []): Promise<T[]> {
    const res = await sql
      .prepare<T>(query)
      .bindParams(...params)
      .execute();
    return (res.rows ?? []) as T[];
  },
  async execute(query: string, params: SqlParam[] = []) {
    const res = await sql
      .prepare<{ affectedRows?: number }>(query)
      .bindParams(...params)
      .execute();
    const rows = res.rows as unknown as { affectedRows?: number };
    return { affectedRows: Number(rows?.affectedRows ?? 0) };
  },
};

/** Runs every pending migration now. Forge records which migrations ran in each installation's database. */
export function runMigrations(): Promise<string[]> {
  let runner = migrationRunner;
  for (const m of migrations("mysql")) runner = runner.enqueue(m.name, m.sql);
  return runner.run();
}

const migrated = new Map<string, Promise<string[]>>();

/**
 * Applies pending migrations once per installation per warm runtime. Keyed by
 * installation, because a warm runtime may serve more than one.
 */
export function ensureMigrated(installation: string): Promise<string[]> {
  let p = migrated.get(installation);
  if (!p) {
    p = runMigrations().catch((e) => {
      migrated.delete(installation);
      throw e;
    });
    migrated.set(installation, p);
  }
  return p;
}
