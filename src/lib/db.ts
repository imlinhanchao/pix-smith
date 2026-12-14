import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { ENV, absPath } from "./env";

export type RunKind = "generate" | "analyze";
export type RunStatus = "ok" | "error";
/** 记录来源：web=工作台页面 / REST 接口，mcp=其他 agent 通过 MCP 令牌调用 */
export type RunSource = "web" | "mcp";

export interface RunRecord {
  id: string;
  kind: RunKind;
  status: RunStatus;
  source: RunSource;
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

/** 生图供应商（API Key 存 SQLite，仅服务端读取） */
export interface ProviderRecord {
  id: string;
  label: string;
  mode: "responses" | "images" | "gemini" | "grok" | "openrouter";
  base: string;
  api_key: string;
  /** JSON 数组字符串，图像模型 id 列表（空数组表示自动探测） */
  models: string;
  sort_order: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  prefix: string;
  token_hash: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** JSON 数组字符串：允许使用的供应商 id；NULL = 全部供应商 */
  provider_ids?: string | null;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS runs (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  status        TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'web',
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
  revoked_at   TEXT,
  provider_ids TEXT
);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON api_tokens(token_hash);
CREATE TABLE IF NOT EXISTS providers (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  mode       TEXT NOT NULL DEFAULT 'responses',
  base       TEXT NOT NULL,
  api_key    TEXT NOT NULL DEFAULT '',
  models     TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_providers_sort ON providers(sort_order, created_at);
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const g = globalThis as unknown as { __studioDb?: DatabaseSync };

/** 旧库迁移：给已有表补新列（node:sqlite 没有 IF NOT EXISTS 的 ALTER，先查 table_info） */
function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>;
  if (rows.some((r) => r.name === column)) return;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  } catch {
    /* 并发启动时另一个进程已经加过了 */
  }
}

/**
 * 补列 + 建索引。dev 下 db.ts 热更新后 globalThis 里的连接还在，
 * 所以不能只在「首次建连接」时跑迁移，模块重新加载后要再检查一次。
 */
function migrate(db: DatabaseSync): void {
  // 令牌的供应商授权（NULL = 全部供应商）
  ensureColumn(db, "api_tokens", "provider_ids", "provider_ids TEXT");
  // 历史来源（web / mcp）：旧库补列，已经存在的记录一律按 web 处理
  ensureColumn(db, "runs", "source", "source TEXT NOT NULL DEFAULT 'web'");
  // 索引必须在补列之后建，否则旧库会因列不存在而报错
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_source ON runs(source, created_at DESC);`);
}

let migrated = false;

export function getDb(): DatabaseSync {
  if (g.__studioDb) {
    if (!migrated) {
      migrate(g.__studioDb);
      migrated = true;
    }
    return g.__studioDb;
  }
  const dbFile = absPath(ENV.dbPath);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  fs.mkdirSync(absPath(ENV.imageDir), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec(SCHEMA);
  migrate(db);
  migrated = true;
  g.__studioDb = db;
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
  source?: RunSource;
}): RunRecord {
  const db = getDb();
  db.prepare(
    `INSERT INTO runs (id, kind, status, source, model, image_model, prompt, request_json, created_at)
     VALUES (?, ?, 'ok', ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.kind,
    input.source ?? "web",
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

/** 请求体入库：先建 run 才能保存内联图片资产（assets.run_id 外键），所以请求 JSON 在 run 建好后补写 */
export function updateRunRequest(id: string, request: unknown): void {
  getDb().prepare(`UPDATE runs SET request_json = ? WHERE id = ?`).run(JSON.stringify(request ?? {}), id);
}

export function getRun(id: string): RunRecord | null {
  const row = getDb().prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as unknown as RunRecord | undefined;
  return row ?? null;
}

export interface RunFilter {
  kind?: RunKind;
  status?: RunStatus;
  source?: RunSource;
  query?: string;
}

/** 把筛选条件拼成 WHERE 子句（listRuns / countRuns 共用，避免两边条件写歪） */
function buildRunWhere(opts: RunFilter): { sql: string; params: string[] } {
  const where: string[] = [];
  const params: string[] = [];
  if (opts.kind) {
    where.push("kind = ?");
    params.push(opts.kind);
  }
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.source) {
    where.push("source = ?");
    params.push(opts.source);
  }
  if (opts.query) {
    const like = `%${opts.query}%`;
    where.push("(prompt LIKE ? OR model LIKE ? OR image_model LIKE ? OR error_code LIKE ?)");
    params.push(like, like, like, like);
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

export function listRuns(opts: RunFilter & { limit?: number; offset?: number } = {}): RunRecord[] {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const { sql, params } = buildRunWhere(opts);
  return getDb()
    .prepare(`SELECT * FROM runs ${sql} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as RunRecord[];
}

export function countRuns(opts: RunFilter = {}): number {
  const { sql, params } = buildRunWhere(opts);
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM runs ${sql}`)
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
  // rowid 兜底：一次请求多张图（图层分解）可能同一毫秒写库，靠插入顺序保证 z 序
  return getDb()
    .prepare(`SELECT * FROM assets WHERE run_id = ? ORDER BY created_at ASC, rowid ASC`)
    .all(runId) as unknown as AssetRecord[];
}

export function getAsset(id: string): AssetRecord | null {
  const row = getDb().prepare(`SELECT * FROM assets WHERE id = ?`).get(id) as unknown as AssetRecord | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------- API tokens

export function insertApiToken(rec: ApiTokenRecord): ApiTokenRecord {
  getDb()
    .prepare(
      `INSERT INTO api_tokens (id, name, prefix, token_hash, created_at, last_used_at, revoked_at, provider_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      rec.id,
      rec.name,
      rec.prefix,
      rec.token_hash,
      rec.created_at,
      rec.last_used_at,
      rec.revoked_at,
      rec.provider_ids ?? null,
    );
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

/** 更新令牌的供应商授权（null = 全部） */
export function updateApiTokenProviders(id: string, providerIds: string[] | null): boolean {
  const res = getDb()
    .prepare(`UPDATE api_tokens SET provider_ids = ? WHERE id = ? AND revoked_at IS NULL`)
    .run(providerIds === null ? null : JSON.stringify(providerIds), id);
  return Number(res.changes) > 0;
}

/** 更新令牌名称（空则不改） */
export function updateApiTokenName(id: string, name: string): boolean {
  const res = getDb()
    .prepare(`UPDATE api_tokens SET name = ? WHERE id = ? AND revoked_at IS NULL`)
    .run(name, id);
  return Number(res.changes) > 0;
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

// ---------------------------------------------------------------- app meta

export function getMeta(key: string): string | null {
  const row = getDb().prepare(`SELECT value FROM app_meta WHERE key = ?`).get(key) as unknown as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  getDb()
    .prepare(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
    .run(key, value);
}

// ---------------------------------------------------------------- providers

export function listProviderRecords(): ProviderRecord[] {
  return getDb()
    .prepare(`SELECT * FROM providers ORDER BY sort_order ASC, created_at ASC`)
    .all() as unknown as ProviderRecord[];
}

export function getProviderRecord(id: string): ProviderRecord | null {
  const row = getDb().prepare(`SELECT * FROM providers WHERE id = ?`).get(id) as unknown as
    | ProviderRecord
    | undefined;
  return row ?? null;
}

export function countProviderRecords(): number {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM providers`).get() as unknown as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

export function insertProviderRecord(rec: {
  id: string;
  label: string;
  mode: "responses" | "images" | "gemini" | "grok" | "openrouter";
  base: string;
  apiKey: string;
  models: string[];
  sortOrder: number;
  enabled: boolean;
}): ProviderRecord {
  const at = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO providers (id, label, mode, base, api_key, models, sort_order, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      rec.id,
      rec.label,
      rec.mode,
      rec.base,
      rec.apiKey,
      JSON.stringify(rec.models),
      rec.sortOrder,
      rec.enabled ? 1 : 0,
      at,
      at,
    );
  return getProviderRecord(rec.id)!;
}

export function updateProviderRecord(
  id: string,
  patch: {
    label?: string;
    mode?: "responses" | "images" | "gemini" | "grok" | "openrouter";
    base?: string;
    apiKey?: string;
    models?: string[];
    sortOrder?: number;
    enabled?: boolean;
  },
): ProviderRecord | null {
  const current = getProviderRecord(id);
  if (!current) return null;
  getDb()
    .prepare(
      `UPDATE providers SET label = ?, mode = ?, base = ?, api_key = ?, models = ?, sort_order = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.label ?? current.label,
      patch.mode ?? current.mode,
      patch.base ?? current.base,
      patch.apiKey !== undefined ? patch.apiKey : current.api_key,
      patch.models !== undefined ? JSON.stringify(patch.models) : current.models,
      patch.sortOrder ?? current.sort_order,
      patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : current.enabled,
      new Date().toISOString(),
      id,
    );
  return getProviderRecord(id);
}

export function deleteProviderRecord(id: string): boolean {
  const res = getDb().prepare(`DELETE FROM providers WHERE id = ?`).run(id);
  return Number(res.changes ?? 0) > 0;
}

/** 按给定 id 顺序重写 sort_order（未列出的保持原值） */
export function reorderProviderRecords(order: string[]): void {
  const db = getDb();
  const stmt = db.prepare(`UPDATE providers SET sort_order = ?, updated_at = ? WHERE id = ?`);
  const at = new Date().toISOString();
  order.forEach((id, index) => stmt.run(index, at, id));
}

export function nextProviderSortOrder(): number {
  const row = getDb().prepare(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM providers`).get() as unknown as
    | { n: number }
    | undefined;
  return Number(row?.n ?? 0);
}

/** 按 request_json 里的 packId 找同一包的所有记录（表情包按 pack 分组） */
export function listRunsByPackId(packId: string): RunRecord[] {
  return getDb()
    .prepare(`SELECT * FROM runs WHERE request_json LIKE ? ORDER BY created_at ASC`)
    .all(`%"packId":"${packId}"%`) as unknown as RunRecord[];
}
