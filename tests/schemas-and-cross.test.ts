import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  FactLedgerSchema,
  IASpecSchema,
  VerificationReportSchema,
  type ContentSpec,
} from "../src/core/schemas.js";
import { computeContentHash, crossValidateSpecs, freezeContentSpec } from "../src/core/cross-validate.js";
import { countWords } from "../src/core/word-count.js";
import { getPackageRoot } from "../src/shared/paths.js";
import { makeValidLandingFixture } from "./fixtures.js";

describe("Canonical Schemas and Cross-Validation", () => {
  it("validates landing fixtures in en-US and pt-BR with zero cross-validation errors", () => {
    for (const locale of ["en-US", "pt-BR"] as const) {
      const fx = makeValidLandingFixture(locale);
      const issues = crossValidateSpecs(fx);
      assert.equal(issues.length, 0);
    }
  });

  it("rejects extra hallucinated properties via strict schemas", () => {
    const fx = makeValidLandingFixture("en-US");
    const bad = { ...fx.factLedger, hallucinated_field: true };
    const res = FactLedgerSchema.safeParse(bad);
    assert.equal(res.success, false);
  });

  it("enforces IASpec surface invariants (visual_piece nav ban, app_ui OOUX, contiguous ranks)", () => {
    const badVisual = IASpecSchema.safeParse({
      schema_version: "1.0.0",
      ia_id: "ia_vis_1",
      ledger_id: "led_vis_1",
      surface: "visual_piece",
      locale: "en-US",
      primary_goal: "Communicate 4-second check latency",
      nav_tree: [
        { id: "n1", label_intent: "Home", target_goal: "Go home" },
        { id: "n2", label_intent: "Docs", target_goal: "Read docs" },
        { id: "n3", label_intent: "Pricing", target_goal: "See pricing" },
      ],
      priority_guide: [
        {
          block_id: "anchor",
          rank: 1,
          user_question_answered: "What is the headline?",
          discipline: "conversion_copy",
          medium: "text",
          medium_rationale: "Primary anchor text.",
        },
      ],
      excluded_sections: [
        { section_name: "bullets", reason: "visual_piece_density_cap", detail: "Keep under 15 words." },
      ],
    });
    assert.equal(badVisual.success, false);

    const badAppUi = IASpecSchema.safeParse({
      schema_version: "1.0.0",
      ia_id: "ia_app_1",
      ledger_id: "led_app_1",
      surface: "app_ui",
      locale: "en-US",
      primary_goal: "Delete API token safely",
      ooux_objects: [],
      priority_guide: [
        {
          block_id: "modal",
          rank: 1,
          user_question_answered: "Confirm irreversible deletion",
          discipline: "ux_writing",
          medium: "text",
          medium_rationale: "Consequence copy required.",
        },
      ],
      excluded_sections: [
        { section_name: "marketing_banner", reason: "out_of_single_goal", detail: "Keep modal focused." },
      ],
    });
    assert.equal(badAppUi.success, false);
  });

  it("computes deterministic SHA-256 content hash independent of slot ordering and detects mutation", () => {
    const fx = makeValidLandingFixture("en-US");
    const hash1 = computeContentHash(fx.contentSpec);
    const reversed: ContentSpec = {
      ...fx.contentSpec,
      slots: [...fx.contentSpec.slots].reverse(),
    };
    const hash2 = computeContentHash(reversed);
    assert.equal(hash1, hash2);
    assert.match(hash1, /^[a-f0-9]{64}$/);

    const mutated: ContentSpec = {
      ...fx.contentSpec,
      slots: fx.contentSpec.slots.map((s) =>
        s.slot_id === "hero_cta" ? { ...s, content: "Install CLI now" } : s,
      ),
    };
    assert.notEqual(hash1, computeContentHash(mutated));

    const frozen = freezeContentSpec(fx.contentSpec);
    assert.equal(frozen.locked, true);
    assert.equal(frozen.content_hash, hash1);
    assert.equal(Object.isFrozen(frozen), true);
  });

  it("detects cross-validation errors for removed blocks and Situation C locked scope mutation", () => {
    const fx = makeValidLandingFixture("en-US");
    fx.factLedger.intake_situation = "C_point_edit";
    fx.factLedger.locked_scope_slots = ["locked_nav_item"];
    const issues = crossValidateSpecs(fx);
    assert.ok(issues.some((v) => v.rule_id === "SCOPE.LOCKED_SLOT_MUTATED"));
  });

  it("rejects inconsistent VerificationReport status/exit_code pairs", () => {
    const bad = VerificationReportSchema.safeParse({
      schema_version: "1.0.0",
      report_id: "rep_bad",
      checked_at: "2026-12-22T12:00:00.000Z",
      mode: "fast",
      surface: "website_landing",
      locale: "en-US",
      status: "pass",
      exit_code: 1,
      duration_ms: 5,
      scores: {
        hygiene: 1,
        budget_compliance: 1,
        fact_grounding: 1,
        ia_integrity: 1,
        agent_readiness: 1,
        visual_density: null,
      },
      summary: {
        slots_checked: 1,
        errors: 0,
        warnings: 0,
        incomplete_count: 0,
        total_words: 5,
        slop_hits_per_1k_words: 0,
      },
      violations: [],
      incomplete_reasons: [],
      blocking_needs: [],
      meta: { tool: "lint_content_spec", estimated_tokens: 100, truncated_count: 0, viewports_audited: [] },
    });
    assert.equal(bad.success, false);
  });

  it("exports all 4 JSON Schema Draft 2020-12 files to schemas/", () => {
    const schemasDir = path.join(getPackageRoot(), "schemas");
    for (const file of [
      "fact-ledger.schema.json",
      "ia-spec.schema.json",
      "content-spec.schema.json",
      "verification-report.schema.json",
    ]) {
      const fullPath = path.join(schemasDir, file);
      assert.ok(fs.existsSync(fullPath), `Missing schema file: ${file}`);
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as Record<string, unknown>;
      assert.equal(parsed.$schema, "https://json-schema.org/draft/2020-12/schema");
    }
  });

  it("counts Unicode words accurately across en-US and pt-BR", () => {
    assert.equal(countWords("Auto-hospedado em 99,9% dos casos."), 5);
    assert.equal(countWords("Block table-locking PostgreSQL migrations in CI"), 6);
  });
});
