import sql, { migrationRunner } from "@forge/sql";
import { migrations } from "./schema";
import type { SqlExecutor, SqlParam } from "./sql";

/** Forge SQL executor. Forge provides one database per installation, so tenancy is enforced twice: by the platform and by workspace_id. */
export const forgeSqlExecutor: SqlExecutor = {
  async query<T>(query: string, params: SqlParam[] = []): Promise<T[]> {
    const res = await sql.prepare<T>(query).bindParams(...params).execute();
    return (res.rows ?? []) as T[];
  },
  async execute(query: string, params: SqlParam[] = []) {
    const res = await sql.prepare<{ affectedRows?: number }>(query).bindParams(...params).execute();
    const rows = res.rows as unknown as { affectedRows?: number };
    return { affectedRows: Number(rows?.affectedRows ?? 0) };
  },
};

let migrated: Promise<string[]> | undefined;

/** Applies pending migrations once per warm runtime. Forge records which migrations ran per installation. */
export function ensureMigrated(): Promise<string[]> {
  if (!migrated) {
    let runner = migrationRunner;
    for (const m of migrations("mysql")) runner = runner.enqueue(m.name, m.sql);
    migrated = runner.run().catch((e) => {
      migrated = undefined;
      throw e;
    });
  }
  return migrated;
}
