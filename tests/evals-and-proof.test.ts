import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { getPackageRoot } from "../src/shared/paths.js";

const REPO_ROOT = getPackageRoot();

describe("Eval Dataset and Verified Visual Proof Pack", () => {
  it("validates evals/briefs-v1.jsonl integrity, stratification, and manifest SHA-256", () => {
    const manifestPath = path.join(REPO_ROOT, "evals", "manifest.json");
    const jsonlPath = path.join(REPO_ROOT, "evals", "briefs-v1.jsonl");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      total_briefs: number;
      sha256: string;
      stratification: {
        surface: Record<string, number>;
        locale: Record<string, number>;
      };
    };

    const rawBytes = fs.readFileSync(jsonlPath);
    const normalized = rawBytes.toString("utf8").replace(/\r\n/g, "\n");
    const sha256 = crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
    assert.equal(sha256, manifest.sha256, "briefs-v1.jsonl SHA-256 must match manifest.json");
    assert.equal(normalized.includes("\u2014"), false, "briefs-v1.jsonl must contain zero em-dashes");

    const lines = normalized.trim().split("\n");
    assert.equal(lines.length, manifest.total_briefs);
    assert.equal(lines.length, 60);

    const ids = new Set<string>();
    const surfaces: Record<string, number> = {};
    const locales: Record<string, number> = {};
    for (const line of lines) {
      const item = JSON.parse(line) as { id: string; surface: string; locale: string };
      assert.equal(ids.has(item.id), false, `Duplicate eval ID: ${item.id}`);
      ids.add(item.id);
      surfaces[item.surface] = (surfaces[item.surface] ?? 0) + 1;
      locales[item.locale] = (locales[item.locale] ?? 0) + 1;
    }

    assert.deepEqual(surfaces, { app_ui: 20, website_landing: 20, visual_piece: 20 });
    assert.deepEqual(locales, { "en-US": 30, "pt-BR": 30 });
  });

  it("verifies docs/proof/metrics.json and generated comparison PNGs exist and show fail->pass", () => {
    const metricsPath = path.join(REPO_ROOT, "docs", "proof", "metrics.json");
    assert.equal(fs.existsSync(metricsPath), true, "docs/proof/metrics.json must exist");
    const metrics = JSON.parse(fs.readFileSync(metricsPath, "utf8")) as {
      surfaces: Array<{
        key: string;
        comparison_image: string;
        word_reduction_pct: number;
        before: {
          status_fast: string;
          status_render: string;
          slop_certain_hits: number;
          screenshot_path: string;
        };
        after: {
          status_fast: string;
          status_render: string;
          slop_certain_hits: number;
          fact_grounding_pct: number;
          a11y_agent_score: number | null;
          screenshot_path: string;
        };
      }>;
    };

    assert.deepEqual(
      metrics.surfaces.map((s) => s.key).sort(),
      ["app", "landing", "visual"],
    );

    for (const entry of metrics.surfaces) {
      assert.equal(entry.before.status_fast, "fail", `${entry.key} before fast gate must fail`);
      assert.equal(entry.before.status_render, "fail", `${entry.key} before render gate must fail`);
      assert.ok(entry.before.slop_certain_hits > 0, `${entry.key} before must trigger slop hits`);

      assert.equal(entry.after.status_fast, "pass", `${entry.key} after fast gate must pass`);
      assert.equal(entry.after.status_render, "pass", `${entry.key} after render gate must pass`);
      assert.equal(entry.after.slop_certain_hits, 0, `${entry.key} after must have zero certain slop hits`);
      assert.equal(entry.after.fact_grounding_pct, 100, `${entry.key} after must have 100% fact grounding`);
      assert.equal(entry.after.a11y_agent_score, 1, `${entry.key} after must have 1.0 A11y agent score`);
      assert.ok(entry.word_reduction_pct > 0, `${entry.key} must reduce word count`);

      for (const relPath of [entry.before.screenshot_path, entry.after.screenshot_path, entry.comparison_image]) {
        const fullPath = path.join(REPO_ROOT, relPath);
        assert.equal(fs.existsSync(fullPath), true, `Missing PNG: ${relPath}`);
        assert.ok(fs.statSync(fullPath).size > 1024, `PNG unexpectedly small: ${relPath}`);
      }
    }
  });
});
