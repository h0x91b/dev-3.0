import { createRequire } from "node:module";

export type SqliteValue = string | number | null;

export interface SqliteStatement {
	get(...params: SqliteValue[]): Record<string, unknown> | null | undefined;
	run(...params: SqliteValue[]): { changes: number | bigint };
	iterate(...params: SqliteValue[]): Iterable<Record<string, unknown>>;
}

export interface SqliteDatabase {
	exec(sql: string): unknown;
	prepare(sql: string): SqliteStatement;
	close(): void;
}

const requireBuiltin = createRequire(import.meta.url);

/** bun:sqlite in the app; node:sqlite where tests run under Node. Creates the file when it is missing. */
export function openSqlite(path: string): SqliteDatabase {
	if (process.versions.bun) {
		const { Database } = requireBuiltin("bun:sqlite") as { Database: new (path: string, options: object) => SqliteDatabase };
		return new Database(path, { create: true, readwrite: true });
	}
	const { DatabaseSync } = requireBuiltin("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabase };
	return new DatabaseSync(path);
}

/** A failure of the database itself (locked, corrupt, disk full), as opposed to the data given to it. */
export function isSqliteError(error: unknown): boolean {
	const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
	return name === "SQLiteError" || code === "ERR_SQLITE_ERROR";
}
