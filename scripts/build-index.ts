import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { embedPassage, getEmbedderName } from "../src/db/embed.js";
import { initializeCorpusSchema, openCorpusDb } from "../src/db/sqlite.js";
import { getPackageRoot } from "../src/shared/paths.js";
import { estimateTokens } from "../src/shared/token-budget.js";

const root = getPackageRoot();
const corpusDir = path.join(root, "corpus");
const outPath = path.join(root, "dist", "corpus.sqlite");
const tmpPath = `${outPath}.tmp`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);

const corpusFiles = [
  "guidelines.jsonl",
  "empirical.jsonl",
  "slop.jsonl",
  "open-datasets.jsonl",
  "counterfactuals.jsonl",
];

function buildCompactPayload(rec: Record<string, unknown>): Record<string, unknown> {
  const layer = String(rec.layer);
  if (layer === "A") {
    return {
      source_system: rec.source_system,
      rule: rec.rule,
      do_example: rec.do_example,
      dont_example: rec.dont_example,
      source_url: rec.source_url,
    };
  }
  if (layer === "C_empirical") {
    return {
      brand: rec.brand,
      slot: rec.slot,
      text: rec.text,
      word_count: rec.word_count,
      char_count: rec.char_count,
      context_note: rec.context_note,
    };
  }
  if (layer === "C_slop") {
    return {
      slot: rec.slot,
      text: rec.text,
      word_count: rec.word_count,
      slop_tags: rec.slop_tags,
      source_type: rec.source_type,
    };
  }
  if (layer === "C_open_dataset") {
    return {
      dataset: rec.dataset,
      input_or_before: rec.input_or_before,
      output_or_after: rec.output_or_after,
      license_type: rec.license_type,
    };
  }
  return {
    record_type: rec.record_type,
    fact_ledger: rec.fact_ledger,
    ia_note: rec.ia_note,
    slop_before: rec.slop_before,
    clean_after: rec.clean_after,
    slop_tags: rec.slop_tags,
    word_reduction_pct: rec.word_reduction_pct,
    fact_grounding_pct: rec.fact_grounding_pct,
  };
}

async function main(): Promise<void> {
  const { db, vecAvailable } = await openCorpusDb(tmpPath, { readonly: false });
  initializeCorpusSchema(db, vecAvailable);

  const insertDoc = db.prepare(`
    INSERT INTO documents (
      id, layer, record_type, label, surface, locale, domain, slot,
      title, search_text, tags_text, payload_compact_json, estimated_tokens,
      license_type, content_hash, created_at
    ) VALUES (
      @id, @layer, @record_type, @label, @surface, @locale, @domain, @slot,
      @title, @search_text, @tags_text, @payload_compact_json, @estimated_tokens,
      @license_type, @content_hash, @created_at
    )
  `);

  const insertVec = vecAvailable
    ? db.prepare(`INSERT INTO documents_vec (doc_rowid, embedding) VALUES (?, ?)`)
    : null;

  const combinedHash = createHash("sha256");
  const layerCounts: Record<string, number> = {};
  let totalRows = 0;

  const allRecords: Array<{
    row: Record<string, unknown>;
    payloadJson: string;
    estTokens: number;
    embedding: Float32Array;
  }> = [];

  for (const filename of corpusFiles) {
    const filePath = path.join(corpusDir, filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing required corpus file: ${filePath}`);
    }
    const raw = fs.readFileSync(filePath, "utf8");
    combinedHash.update(raw, "utf8");

    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    for (const [idx, line] of lines.entries()) {
      const rec = JSON.parse(line) as Record<string, unknown>;
      if (!rec.id || !rec.layer || !rec.surface || !rec.locale) {
        throw new Error(`Invalid corpus record at ${filename}:${idx + 1}`);
      }
      const compact = buildCompactPayload(rec);
      const payloadJson = JSON.stringify(compact);
      const estTokens = estimateTokens(compact);
      const searchText = String(rec.search_text ?? rec.title ?? "");
      const embedding = await embedPassage(
        `${String(rec.surface)} ${String(rec.slot)} ${String(rec.domain)} ${searchText}`,
      );
      allRecords.push({ row: rec, payloadJson, estTokens, embedding });
    }
  }

  const insertTx = db.transaction(() => {
    for (const item of allRecords) {
      const rec = item.row;
      const tags = Array.isArray(rec.tags) ? (rec.tags as string[]).join(" ") : "";
      const info = insertDoc.run({
        id: String(rec.id),
        layer: String(rec.layer),
        record_type: String(rec.record_type ?? rec.layer),
        label: String(rec.label ?? rec.record_type ?? "record"),
        surface: String(rec.surface),
        locale: String(rec.locale),
        domain: String(rec.domain ?? "general"),
        slot: String(rec.slot ?? "general"),
        title: String(rec.title ?? rec.id),
        search_text: String(rec.search_text ?? ""),
        tags_text: tags,
        payload_compact_json: item.payloadJson,
        estimated_tokens: item.estTokens,
        license_type: String(rec.license_type ?? "mit"),
        content_hash: String(rec.content_hash ?? ""),
        created_at: String(rec.created_at ?? new Date().toISOString()),
      });

      const rowid = BigInt(info.lastInsertRowid);
      if (insertVec) {
        const buf = Buffer.from(
          item.embedding.buffer,
          item.embedding.byteOffset,
          item.embedding.byteLength,
        );
        insertVec.run(rowid, buf);
      }

      const layer = String(rec.layer);
      layerCounts[layer] = (layerCounts[layer] ?? 0) + 1;
      totalRows += 1;
    }
  });

  insertTx();

  const insertMeta = db.prepare(`INSERT OR REPLACE INTO corpus_meta (key, value) VALUES (?, ?)`);
  insertMeta.run("schema_version", "1.0.0");
  insertMeta.run("embedder", getEmbedderName());
  insertMeta.run("vec_enabled", String(vecAvailable));
  insertMeta.run("total_rows", String(totalRows));
  insertMeta.run("layer_counts", JSON.stringify(layerCounts));
  insertMeta.run("corpus_sha256", combinedHash.digest("hex"));
  insertMeta.run("built_at", new Date().toISOString());

  const integrity = db.pragma("integrity_check") as Array<{ integrity_check?: string }>;
  if (integrity[0]?.integrity_check !== "ok") {
    throw new Error(`SQLite integrity check failed: ${JSON.stringify(integrity)}`);
  }
  db.pragma("optimize");
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.pragma("journal_mode = DELETE");
  db.exec("VACUUM;");
  db.close();

  for (const suffix of ["-wal", "-shm"]) {
    if (fs.existsSync(`${tmpPath}${suffix}`)) fs.unlinkSync(`${tmpPath}${suffix}`);
    if (fs.existsSync(`${outPath}${suffix}`)) fs.unlinkSync(`${outPath}${suffix}`);
  }
  if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
  fs.renameSync(tmpPath, outPath);

  process.stderr.write(
    `Built ${outPath}: ${totalRows} rows (vec=${vecAvailable}) layers=${JSON.stringify(layerCounts)}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`build-index failed: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
