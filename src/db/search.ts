import { performance } from "node:perf_hooks";
import type { Locale, Surface } from "../core/schemas.js";
import { embedQuery } from "./embed.js";
import { openCorpusDb, type CorpusDbHandle } from "./sqlite.js";
import { resolveCorpusDbPath } from "../shared/paths.js";

export type CorpusLayer = "A" | "B" | "C_empirical" | "C_slop" | "C_open_dataset" | "D";

export interface HybridSearchParams {
  query: string;
  surface: Surface;
  locale: Locale;
  slot?: string;
  domain?: string;
  label?: string;
  layers?: CorpusLayer[];
  limit?: number;
  maxTokens?: number;
  dbPath?: string;
}

export interface HybridSearchHit {
  id: string;
  layer: string;
  record_type: string;
  label: string;
  surface: Surface;
  locale: Locale;
  slot: string;
  domain: string;
  rrf_score: number;
  bm25_rank: number | null;
  vec_rank: number | null;
  payload: Record<string, unknown>;
  estimated_tokens: number;
}

export interface HybridSearchResult {
  hits: HybridSearchHit[];
  retrieval_mode: "fts5_vec_rrf" | "fts5_bm25_only";
  filter_level_used: "strict" | "relaxed_domain" | "relaxed_slot";
  total_estimated_tokens: number;
  truncated: boolean;
  latency_ms: number;
}

interface DocRow {
  doc_rowid: number;
  id: string;
  layer: string;
  record_type: string;
  label: string;
  surface: Surface;
  locale: Locale;
  domain: string;
  slot: string;
  payload_compact_json: string;
  estimated_tokens: number;
}

const RRF_K = 60;
const MAX_RETRIEVAL_TOKENS = 1500;

const cachedHandles = new Map<string, Promise<CorpusDbHandle>>();

async function getReadHandle(dbPath: string): Promise<CorpusDbHandle> {
  let existing = cachedHandles.get(dbPath);
  if (!existing) {
    existing = openCorpusDb(dbPath, { readonly: true });
    cachedHandles.set(dbPath, existing);
  }
  return existing;
}

export async function closeAllCorpusHandles(): Promise<void> {
  for (const [, p] of cachedHandles.entries()) {
    try {
      const h = await p;
      h.db.close();
    } catch {
      // ignore close errors
    }
  }
  cachedHandles.clear();
}

function sanitizeFtsQuery(raw: string): string {
  const cleaned = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim();

  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^(AND|OR|NOT|NEAR)$/i.test(t))
    .slice(0, 12);

  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" OR ");
}

function buildWhere(
  params: {
    surface: Surface;
    locale: Locale;
    slot?: string;
    domain?: string;
    label?: string;
    layers?: CorpusLayer[];
  },
): { sql: string; values: unknown[] } {
  const clauses: string[] = ["d.surface = ?", "d.locale = ?"];
  const values: unknown[] = [params.surface, params.locale];

  if (params.slot) {
    clauses.push("d.slot = ?");
    values.push(params.slot);
  }
  if (params.domain) {
    clauses.push("d.domain = ?");
    values.push(params.domain);
  }
  if (params.label) {
    clauses.push("d.label = ?");
    values.push(params.label);
  }
  if (params.layers && params.layers.length > 0) {
    const placeholders = params.layers.map(() => "?").join(", ");
    clauses.push(`d.layer IN (${placeholders})`);
    values.push(...params.layers);
  }

  return { sql: clauses.join(" AND "), values };
}

export async function hybridSearch(params: HybridSearchParams): Promise<HybridSearchResult> {
  const start = performance.now();
  const limit = Math.min(8, Math.max(1, params.limit ?? 4));
  const maxTokens = Math.min(MAX_RETRIEVAL_TOKENS, Math.max(250, params.maxTokens ?? MAX_RETRIEVAL_TOKENS));
  const dbPath = resolveCorpusDbPath(params.dbPath);

  const handle = await getReadHandle(dbPath);
  const { db, vecAvailable } = handle;

  // Check if documents_vec table exists
  let hasVecTable = false;
  if (vecAvailable) {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='documents_vec'")
      .get() as { name?: string } | undefined;
    hasVecTable = Boolean(row?.name);
  }

  // 3-level pre-filtering while keeping surface and locale strictly locked
  let filterLevel: HybridSearchResult["filter_level_used"] = "strict";
  let filter = buildWhere({
    surface: params.surface,
    locale: params.locale,
    slot: params.slot,
    domain: params.domain,
    label: params.label,
    layers: params.layers,
  });

  const countCandidates = (whereSql: string, vals: unknown[]): number => {
    const row = db
      .prepare(`SELECT COUNT(*) as cnt FROM documents d WHERE ${whereSql}`)
      .get(...vals) as { cnt: number };
    return row.cnt;
  };

  let candidateCount = countCandidates(filter.sql, filter.values);
  if (candidateCount < Math.min(2, limit) && params.domain) {
    filterLevel = "relaxed_domain";
    filter = buildWhere({
      surface: params.surface,
      locale: params.locale,
      slot: params.slot,
      label: params.label,
      layers: params.layers,
    });
    candidateCount = countCandidates(filter.sql, filter.values);
  }

  if (candidateCount < Math.min(2, limit) && params.slot) {
    filterLevel = "relaxed_slot";
    filter = buildWhere({
      surface: params.surface,
      locale: params.locale,
      label: params.label,
      layers: params.layers,
    });
    candidateCount = countCandidates(filter.sql, filter.values);
  }

  if (candidateCount === 0) {
    return {
      hits: [],
      retrieval_mode: hasVecTable ? "fts5_vec_rrf" : "fts5_bm25_only",
      filter_level_used: filterLevel,
      total_estimated_tokens: 0,
      truncated: false,
      latency_ms: Math.round((performance.now() - start) * 100) / 100,
    };
  }

  const candidateRows = db
    .prepare(
      `SELECT d.doc_rowid, d.id, d.layer, d.record_type, d.label, d.surface, d.locale, d.domain, d.slot, d.payload_compact_json, d.estimated_tokens
       FROM documents d
       WHERE ${filter.sql}`,
    )
    .all(...filter.values) as DocRow[];

  const candidateMap = new Map<number, DocRow>(candidateRows.map((r) => [r.doc_rowid, r]));

  // Branch 1: FTS5 BM25
  const bm25Ranks = new Map<number, number>();
  const ftsQueryText = sanitizeFtsQuery(
    [params.query, params.slot ?? "", params.domain ?? ""].join(" "),
  );

  if (ftsQueryText) {
    try {
      const ftsRows = db
        .prepare(
          `SELECT d.doc_rowid
           FROM documents_fts f
           JOIN documents d ON d.doc_rowid = f.rowid
           WHERE documents_fts MATCH ? AND ${filter.sql}
           ORDER BY bm25(documents_fts, 2.0, 1.0, 2.5, 1.2, 1.0)
           LIMIT 30`,
        )
        .all(ftsQueryText, ...filter.values) as Array<{ doc_rowid: number }>;

      ftsRows.forEach((r, idx) => {
        bm25Ranks.set(r.doc_rowid, idx + 1);
      });
    } catch {
      // Fallback safely if FTS query cannot be parsed
    }
  }

  // Branch 2: sqlite-vec Cosine KNN
  const vecRanks = new Map<number, number>();
  if (hasVecTable) {
    try {
      const composed = [params.surface, params.slot ?? "", params.domain ?? "", params.query]
        .filter(Boolean)
        .join(" ");
      const qVec = await embedQuery(composed);
      const qBuf = Buffer.from(qVec.buffer, qVec.byteOffset, qVec.byteLength);
      const candidateIds = candidateRows.map((r) => r.doc_rowid);
      const placeholders = candidateIds.map(() => "?").join(", ");
      const k = Math.min(30, candidateIds.length);

      const vecRows = db
        .prepare(
          `SELECT doc_rowid, distance
           FROM documents_vec
           WHERE embedding MATCH ? AND k = ? AND doc_rowid IN (${placeholders})
           ORDER BY distance ASC`,
        )
        .all(qBuf, k, ...candidateIds) as Array<{ doc_rowid: number; distance: number }>;

      vecRows.forEach((r, idx) => {
        vecRanks.set(r.doc_rowid, idx + 1);
      });
    } catch {
      // Graceful BM25-only fallback on vector query failure
    }
  }

  // Reciprocal Rank Fusion
  const scored: Array<{ row: DocRow; score: number; bm25: number | null; vec: number | null }> = [];
  for (const row of candidateRows) {
    const bm25 = bm25Ranks.get(row.doc_rowid) ?? null;
    const vec = vecRanks.get(row.doc_rowid) ?? null;
    let score = 0;
    if (bm25 !== null) score += 1 / (RRF_K + bm25);
    if (vec !== null) score += 1 / (RRF_K + vec);

    // Small deterministic tie-break boosts for exact slot match and contrastive pairs
    if (params.slot && row.slot === params.slot) score += 0.004;
    if (row.layer === "D") score += 0.002;
    if (score === 0) score = 0.0001;

    scored.push({ row, score, bm25, vec });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.row.id.localeCompare(b.row.id);
  });

  // Pack hits within strict token cap (<= 1,500 tokens)
  const hits: HybridSearchHit[] = [];
  let tokenSum = 0;
  let truncated = false;

  for (const item of scored) {
    if (hits.length >= limit) break;
    const est = Math.max(20, item.row.estimated_tokens);
    if (hits.length > 0 && tokenSum + est > maxTokens) {
      truncated = true;
      break;
    }
    tokenSum += est;
    hits.push({
      id: item.row.id,
      layer: item.row.layer,
      record_type: item.row.record_type,
      label: item.row.label,
      surface: item.row.surface,
      locale: item.row.locale,
      slot: item.row.slot,
      domain: item.row.domain,
      rrf_score: Number(item.score.toFixed(5)),
      bm25_rank: item.bm25,
      vec_rank: item.vec,
      payload: JSON.parse(item.row.payload_compact_json) as Record<string, unknown>,
      estimated_tokens: est,
    });
  }

  return {
    hits,
    retrieval_mode: hasVecTable && vecRanks.size > 0 ? "fts5_vec_rrf" : "fts5_bm25_only",
    filter_level_used: filterLevel,
    total_estimated_tokens: tokenSum,
    truncated,
    latency_ms: Math.round((performance.now() - start) * 100) / 100,
  };
}
