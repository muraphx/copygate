import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { openCorpusDb } from "../src/db/sqlite.js";
import { closeAllCorpusHandles, hybridSearch } from "../src/db/search.js";
import { handleRetrieveExamples } from "../src/tools/index.js";
import { resolveCorpusDbPath } from "../src/shared/paths.js";

describe("Corpus Index and Hybrid SQLite RRF Search", () => {
  after(async () => {
    await closeAllCorpusHandles();
  });

  it("indexes all 645 verified corpus records across all 5 layers", async () => {
    const dbPath = resolveCorpusDbPath();
    const { db } = await openCorpusDb(dbPath, { readonly: true });
    try {
      const total = db.prepare("SELECT COUNT(*) as cnt FROM documents").get() as { cnt: number };
      assert.equal(total.cnt, 645);

      const metaRows = db.prepare("SELECT key, value FROM corpus_meta").all() as Array<{
        key: string;
        value: string;
      }>;
      const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
      assert.equal(meta.total_rows, "645");
      assert.equal(meta.vec_enabled, "true");
    } finally {
      db.close();
    }
  });

  it("retrieves relevant en-US contrastive pairs via FTS5 + sqlite-vec RRF within 1,500 tokens", async () => {
    const res = await hybridSearch({
      query: "PostgreSQL schema migrations CI table locking",
      surface: "website_landing",
      locale: "en-US",
      slot: "hero_h1",
      layers: ["D"],
      limit: 4,
    });
    assert.equal(res.retrieval_mode, "fts5_vec_rrf");
    assert.ok(res.hits.length >= 1);
    assert.equal(res.hits[0]?.id, "pair-001");
    assert.ok(res.total_estimated_tokens <= 1500);
  });

  it("retrieves pt-BR contrastive records when locale=pt-BR is requested", async () => {
    const res = await handleRetrieveExamples({
      surface: "website_landing",
      slot: "hero_h1",
      locale: "pt-BR",
      query: "diesel frota veiculo desvio",
      limit: 3,
      include_guidelines: true,
    });
    const examples = res.examples as Array<{ id: string; clean_after?: string }>;
    assert.ok(examples.length >= 1);
    assert.ok(examples.some((e) => e.id === "pair-010"));
    const meta = res.meta as { estimated_tokens: number };
    assert.ok(meta.estimated_tokens <= 1500, `Token budget exceeded: ${meta.estimated_tokens}`);
  });
});
