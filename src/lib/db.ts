import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { ENV, absPath } from "./env";

export type RunKind = "generate" | "analyze";
export type RunStatus = "ok" | "error";

export interface RunRecord {
  id: string;
  kind: RunKind;
  status: RunStatus;
  model: string;
  image_model: string | null;
  prompt: string;
  request_json: string;
  response_json: string | null;
  usage_json: string | null;
  est_tokens: number | null;
  est_cost_usd: number | null;
  error_code: string | null;
  error_type: string | null;
  error_json: string | null;
  request_id: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface AssetRecord {
  id: string;
  run_id: string;
  role: "input" | "output" | "mask";
  mime: string;
  file_path: string;
  bytes: number;
  width: number | null;
  height: number | null;
  created_at: string;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  prefix: string;
  token_hash: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  status        TEXT NOT NULL,
  model         TEXT NOT NULL DEFAULT '',
  image_model   TEXT,
  prompt        TEXT NOT NULL DEFAULT '',
  request_json  TEXT NOT NULL DEFAULT '{}',
  response_json TEXT,
  usage_json    TEXT,
  est_tokens    INTEGER,
  est_cost_usd  REAL,
  error_code    TEXT,
  error_type    TEXT,
  error_json    TEXT,
  request_id    TEXT,
  created_at    TEXT NOT NULL,
  finished_at   TEXT
);
CREATE TABLE IF NOT EXISTS assets (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  file_path  TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  width      INTEGER,
  height     INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_kind ON runs(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_run ON assets(run_id);
CREATE TABLE IF NOT EXISTS api_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON api_tokens(token_hash);
`;

const g = globalThis as unknown as { __studioDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  if (!g.__studioDb) {
    const dbFile = absPath(ENV.dbPath);
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    fs.mkdirSync(absPath(ENV.imageDir), { recursive: true });
    const db = new DatabaseSync(dbFile);
    db.exec(SCHEMA);
    g.__studioDb = db;
  }
  return g.__studioDb;
}

const now = () => new Date().toISOString();

export function createRun(input: {
  id: string;
  kind: RunKind;
  model: string;
  imageModel?: string | null;
  prompt: string;
  request: unknown;
}): RunRecord {
  const db = getDb();
  db.prepare(
    `INSERT INTO runs (id, kind, status, model, image_model, prompt, request_json, created_at)
     VALUES (?, ?, 'ok', ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.kind,
    input.model,
    input.imageModel ?? null,
    input.prompt ?? "",
    JSON.stringify(input.request ?? {}),
    now(),
  );
  return getRun(input.id)!;
}

export function completeRun(
  id: string,
  data: {
    status: RunStatus;
    model?: string;
    imageModel?: string | null;
    response?: unknown;
    usage?: unknown;
    estTokens?: number | null;
    estCostUsd?: number | null;
    error?: { message: string; code?: string | null; type?: string | null; json?: unknown } | null;
    requestId?: string | null;
  },
): void {
  const db = getDb();
  db.prepare(
    `UPDATE runs SET status = ?, model = COALESCE(?, model), image_model = COALESCE(?, image_model),
       response_json = ?, usage_json = ?, est_tokens = ?, est_cost_usd = ?,
       error_code = ?, error_type = ?, error_json = ?, request_id = ?, finished_at = ?
     WHERE id = ?`,
  ).run(
    data.status,
    data.model ?? null,
    data.imageModel ?? null,
    data.response === undefined ? null : JSON.stringify(data.response),
    data.usage === undefined ? null : JSON.stringify(data.usage),
    data.estTokens ?? null,
    data.estCostUsd ?? null,
    data.error?.code ?? null,
    data.error?.type ?? null,
    data.error?.json === undefined ? (data.error ? JSON.stringify({ message: data.error.message }) : null) : JSON.stringify(data.error.json),
    data.requestId ?? null,
    now(),
    id,
  );
}

export function getRun(id: string): RunRecord | null {
  const row = getDb().prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as unknown as RunRecord | undefined;
  return row ?? null;
}

export function listRuns(opts: { kind?: RunKind; query?: string; limit?: number; offset?: number } = {}): RunRecord[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.kind) {
    where.push("kind = ?");
    params.push(opts.kind);
  }
  if (opts.query) {
    where.push("(prompt LIKE ? OR model LIKE ?)");
    params.push(`%${opts.query}%`, `%${opts.query}%`);
  }
  const sql = `SELECT * FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  return getDb().prepare(sql).all(...params, limit, offset) as unknown as RunRecord[];
}

export function countRuns(opts: { kind?: RunKind; query?: string } = {}): number {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.kind) {
    where.push("kind = ?");
    params.push(opts.kind);
  }
  if (opts.query) {
    where.push("(prompt LIKE ? OR model LIKE ?)");
    params.push(`%${opts.query}%`, `%${opts.query}%`);
  }
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`)
    .get(...params) as unknown as { n: number };
  return Number(row?.n ?? 0);
}

export function deleteRun(id: string): boolean {
  const db = getDb();
  const assets = listAssets(id);
  for (const a of assets) {
    try {
      fs.rmSync(absPath(a.file_path), { force: true });
    } catch {
      /* ignore */
    }
  }
  const res = db.prepare(`DELETE FROM runs WHERE id = ?`).run(id);
  return Number(res.changes ?? 0) > 0;
}

export function saveAssetRecord(rec: AssetRecord): AssetRecord {
  getDb()
    .prepare(
      `INSERT INTO assets (id, run_id, role, mime, file_path, bytes, width, height, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      rec.id,
      rec.run_id,
      rec.role,
      rec.mime,
      rec.file_path,
      rec.bytes,
      rec.width ?? null,
      rec.height ?? null,
      rec.created_at,
    );
  return rec;
}

export function listAssets(runId: string): AssetRecord[] {
  return getDb().prepare(`SELECT * FROM assets WHERE run_id = ? ORDER BY created_at ASC`).all(runId) as unknown as AssetRecord[];
}

export function getAsset(id: string): AssetRecord | null {
  const row = getDb().prepare(`SELECT * FROM assets WHERE id = ?`).get(id) as unknown as AssetRecord | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------- API tokens

export function insertApiToken(rec: ApiTokenRecord): ApiTokenRecord {
  getDb()
    .prepare(
      `INSERT INTO api_tokens (id, name, prefix, token_hash, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(rec.id, rec.name, rec.prefix, rec.token_hash, rec.created_at, rec.last_used_at, rec.revoked_at);
  return rec;
}

export function listApiTokens(): ApiTokenRecord[] {
  return getDb()
    .prepare(`SELECT * FROM api_tokens ORDER BY created_at DESC`)
    .all() as unknown as ApiTokenRecord[];
}

export function findApiTokenByHash(hash: string): ApiTokenRecord | null {
  const row = getDb().prepare(`SELECT * FROM api_tokens WHERE token_hash = ?`).get(hash) as unknown as
    | ApiTokenRecord
    | undefined;
  return row ?? null;
}

export function touchApiToken(id: string): void {
  getDb().prepare(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}

export function revokeApiToken(id: string): boolean {
  const res = getDb().prepare(`UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`).run(
    new Date().toISOString(),
    id,
  );
  return Number(res.changes ?? 0) > 0;
}

export function getApiToken(id: string): ApiTokenRecord | null {
  const row = getDb().prepare(`SELECT * FROM api_tokens WHERE id = ?`).get(id) as unknown as
    | ApiTokenRecord
    | undefined;
  return row ?? null;
}

/** 按 request_json 里的 packId 找同一包的所有记录（表情包按 pack 分组） */
export function listRunsByPackId(packId: string): RunRecord[] {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE request_json LIKE ? ORDER BY created_at ASC`)
    .all(`%"packId":"${packId}"%`) as unknown as RunRecord[];
}
