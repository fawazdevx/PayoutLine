import { Database } from "bun:sqlite";
import { migrations } from "./schema";
import { SqlRepository, type SqlExecutor, type SqlParam } from "./sql";

/** SQLite executor used to run the SQL repository's real queries in tests and the local harness. */
export function sqliteExecutor(db: Database): SqlExecutor {
  return {
    async query<T>(query: string, params: SqlParam[] = []) {
      return db.query(query).all(...params) as T[];
    },
    async execute(query: string, params: SqlParam[] = []) {
      const r = db.query(query).run(...params);
      return { affectedRows: r.changes };
    },
  };
}

export function createSqliteRepository(path = ":memory:"): SqlRepository {
  const db = new Database(path);
  if (path !== ":memory:") {
    // Local harness only: WAL with normal sync keeps a seed from fsyncing every row.
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = NORMAL");
  }
  for (const m of migrations("sqlite")) db.run(m.sql);
  return new SqlRepository(sqliteExecutor(db), "sqlite");
}
