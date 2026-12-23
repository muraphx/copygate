import Database from "better-sqlite3";
import type { Database as BetterSqliteDatabase } from "better-sqlite3";
import { EMBEDDING_DIM } from "./embed.js";
import { logStderr } from "../shared/logger.js";

export interface CorpusDbHandle {
  db: BetterSqliteDatabase;
  vecAvailable: boolean;
}

export async function loadSqliteVecExtension(db: BetterSqliteDatabase): Promise<boolean> {
  try {
    const sqliteVec = await import("sqlite-vec");
    if (typeof sqliteVec.load === "function") {
      sqliteVec.load(db);
      return true;
    }
    if (sqliteVec.default && typeof sqliteVec.default.load === "function") {
      sqliteVec.default.load(db);
      return true;
    }
    return false;
  } catch (err) {
    logStderr("warn", "sqlite", "sqlite_vec_unavailable_falling_back_to_bm25", {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export async function openCorpusDb(
  dbPath: string,
  options: { readonly?: boolean } = {},
): Promise<CorpusDbHandle> {
  const readonly = options.readonly ?? true;
  const db = new Database(dbPath, {
    readonly,
    fileMustExist: readonly,
  });

  if (!readonly) {
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
  }
  db.pragma("foreign_keys = ON");

  const vecAvailable = await loadSqliteVecExtension(db);
  return { db, vecAvailable };
}

export function initializeCorpusSchema(db: BetterSqliteDatabase, vecAvailable: boolean): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS corpus_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      doc_rowid INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      layer TEXT NOT NULL CHECK (layer IN ('A', 'B', 'C_empirical', 'C_slop', 'C_open_dataset', 'D')),
      record_type TEXT NOT NULL,
      label TEXT NOT NULL,
      surface TEXT NOT NULL CHECK (surface IN ('app_ui', 'website_landing', 'visual_piece')),
      locale TEXT NOT NULL CHECK (locale IN ('en-US', 'pt-BR')),
      domain TEXT NOT NULL,
      slot TEXT NOT NULL,
      title TEXT NOT NULL,
      search_text TEXT NOT NULL,
      tags_text TEXT NOT NULL,
      payload_compact_json TEXT NOT NULL,
      estimated_tokens INTEGER NOT NULL,
      license_type TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_filter
      ON documents (surface, locale, slot, layer);

    CREATE INDEX IF NOT EXISTS idx_documents_label
      ON documents (label, surface, locale);

    CREATE INDEX IF NOT EXISTS idx_documents_record_type
      ON documents (record_type, surface, locale);

    CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
      title,
      search_text,
      slot,
      domain,
      tags_text,
      content='documents',
      content_rowid='doc_rowid',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TRIGGER IF NOT EXISTS documents_ai AFTER INSERT ON documents BEGIN
      INSERT INTO documents_fts(rowid, title, search_text, slot, domain, tags_text)
      VALUES (new.doc_rowid, new.title, new.search_text, new.slot, new.domain, new.tags_text);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_ad AFTER DELETE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, search_text, slot, domain, tags_text)
      VALUES ('delete', old.doc_rowid, old.title, old.search_text, old.slot, old.domain, old.tags_text);
    END;

    CREATE TRIGGER IF NOT EXISTS documents_au AFTER UPDATE ON documents BEGIN
      INSERT INTO documents_fts(documents_fts, rowid, title, search_text, slot, domain, tags_text)
      VALUES ('delete', old.doc_rowid, old.title, old.search_text, old.slot, old.domain, old.tags_text);
      INSERT INTO documents_fts(rowid, title, search_text, slot, domain, tags_text)
      VALUES (new.doc_rowid, new.title, new.search_text, new.slot, new.domain, new.tags_text);
    END;
  `);

  if (vecAvailable) {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS documents_vec USING vec0(
        doc_rowid INTEGER PRIMARY KEY,
        embedding float[${EMBEDDING_DIM}] distance_metric=cosine
      );
    `);
  }
}
