#!/usr/bin/env node
/**
 * CopyGate Reproducible Before/After Visual Proof Generator (PRD-05)
 *
 * Runs the real Fast Gate (../dist/core/verifier.js) and Playwright Render Gate
 * (../dist/audit/playwright-audit.js) across all 3 paired HTML/CSS + JSON fixtures
 * in docs/proof-fixtures/, captures real Playwright screenshots (individual + side-by-side
 * comparisons), and writes docs/proof/metrics.json and docs/proof/proof-table.md.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Surface } from "./schemas.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(REPO_ROOT, "docs", "proof-fixtures");
const PROOF_OUT_DIR = path.join(REPO_ROOT, "docs", "proof");

interface VerifierViolation {
  rule_id: string;
  severity: "error" | "warning";
  confidence: "certain" | "contextual";
  gate: string;
  slot?: string;
  evidence: string;
}

interface VerifierReport {
  status: "pass" | "fail" | "incomplete";
  exit_code: 0 | 1 | 2;
  duration_ms: number;
  scores: {
    hygiene: number;
    budget_compliance: number;
    fact_grounding: number;
    ia_integrity: number | null;
    agent_readiness: number | null;
    visual_density: number | null;
  };
  summary: {
    slots_checked: number;
    errors: number;
    warnings: number;
    slop_errors: number;
    slop_warnings: number;
    total_errors: number;
    total_warnings: number;
    incomplete_count: number;
    total_words: number;
    slop_hits_per_1k_words: number;
  };
  violations: VerifierViolation[];
  render_metrics?: Record<
    string,
    {
      text_to_viewport_ratio: number;
      h1_count: number;
      heading_skips: number;
      primary_nav_items: number;
      primary_nav_depth: number;
      horizontal_overflow_px: number;
      contrast_failures: number;
      contrast_indeterminate: number;
    }
  >;
  agent_metrics?: {
    interactive_controls_total: number;
    controls_with_accessible_name_pct: number;
    clickable_non_semantic_divs: number;
    ambiguous_ctas: number;
    landmarks_present: string[];
    webmcp_readiness: "ready" | "partial" | "missing";
  };
}

interface ProofSurfaceConfig {
  key: "landing" | "app" | "visual";
  label: string;
  surface: Surface;
  brand: string;
  viewport: { width: number; height: number };
}

const SURFACES: ProofSurfaceConfig[] = [
  {
    key: "landing",
    label: "Website Landing (Portline)",
    surface: "website_landing",
    brand: "Portline",
    viewport: { width: 1440, height: 900 },
  },
  {
    key: "app",
    label: "App UI (LedgerGrid)",
    surface: "app_ui",
    brand: "LedgerGrid",
    viewport: { width: 1440, height: 900 },
  },
  {
    key: "visual",
    label: "Visual Piece (TraceBench 1200x630)",
    surface: "visual_piece",
    brand: "TraceBench",
    viewport: { width: 1280, height: 720 },
  },
];

interface MeasuredSide {
  status_fast: string;
  status_render: string;
  words: number;
  slop_certain_hits: number;
  slop_warnings: number;
  slop_total_hits: number;
  slop_rate_per_1k: number;
  fact_grounding_pct: number;
  slot_budget_pass_pct: number;
  ia_integrity_score: number | null;
  a11y_agent_score: number | null;
  named_controls_pct: number | null;
  clickable_divs: number | null;
  ambiguous_ctas: number | null;
  mobile_overflow_px: number | null;
  desktop_text_ratio: number | null;
  fast_errors: number;
  fast_warnings: number;
  render_errors: number;
  screenshot_path: string;
}

interface SurfaceProofMetrics {
  key: "landing" | "app" | "visual";
  label: string;
  surface: Surface;
  brand: string;
  before: MeasuredSide;
  after: MeasuredSide;
  word_reduction_pct: number;
  comparison_image: string;
}

function pct(val: number): number {
  return Math.round(val * 1000) / 10;
}

function findCachedChromiumExecutable(): string | undefined {
  const roots: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  } else {
    roots.push(path.join(os.homedir(), ".cache", "ms-playwright"));
  }

  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    const dirs = fs.readdirSync(base).sort().reverse();
    for (const dir of dirs) {
      if (!dir.startsWith("chromium")) continue;
      const candidates =
        process.platform === "win32"
          ? [
              path.join(base, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
              path.join(base, dir, "chrome-win64", "chrome.exe"),
              path.join(base, dir, "chrome-win", "chrome.exe"),
            ]
          : [
              path.join(base, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
              path.join(base, dir, "chrome-linux64", "chrome"),
              path.join(base, dir, "chrome-linux", "chrome"),
            ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildComparisonHtml(
  cfg: ProofSurfaceConfig,
  beforePngBase64: string,
  afterPngBase64: string,
  before: MeasuredSide,
  after: MeasuredSide,
  wordReductionPct: number,
): string {
  const fmtScore = (n: number | null) => (n === null ? "N/A" : `${Math.round(n * 100)}%`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 28px;
    background: #0b0d12;
    color: #f8fafc;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 18px;
    border-bottom: 1px solid #1e293b;
    padding-bottom: 12px;
  }
  .title { font-size: 20px; font-weight: 800; letter-spacing: -0.01em; }
  .delta-pill {
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 13px;
    font-weight: 700;
    background: #064e3b;
    color: #a7f3d0;
    border: 1px solid #059669;
    padding: 5px 12px;
    border-radius: 6px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
    align-items: start;
  }
  .col {
    background: #111827;
    border: 1px solid #1f2937;
    border-radius: 10px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .col-head {
    padding: 12px 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 12px;
    font-weight: 700;
    border-bottom: 1px solid #1f2937;
  }
  .col-head.before { background: #2a1215; color: #fecaca; }
  .col-head.after  { background: #072c23; color: #a7f3d0; }
  .metrics-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    padding: 10px 16px;
    background: #0f172a;
    border-bottom: 1px solid #1f2937;
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 11px;
    color: #cbd5e1;
  }
  .shot {
    width: 100%;
    display: block;
    background: #020617;
  }
</style>
</head>
<body>
  <div class="top">
    <div class="title">copygate Proof: ${escapeHtml(cfg.label)}</div>
    <div class="delta-pill">-${wordReductionPct}% words | Fact Grounding ${before.fact_grounding_pct}% -&gt; ${after.fact_grounding_pct}% | Slop ${before.slop_total_hits} -&gt; ${after.slop_total_hits}</div>
  </div>
  <div class="grid">
    <div class="col">
      <div class="col-head before">
        <span>BEFORE (Raw LLM Output)</span>
        <span>Fast: ${before.status_fast.toUpperCase()} (${before.fast_errors} err) | Render: ${before.status_render.toUpperCase()} (${before.render_errors} err)</span>
      </div>
      <div class="metrics-row">
        <span>Words: ${before.words}</span>
        <span>Slop/1k: ${before.slop_rate_per_1k}</span>
        <span>Grounding: ${before.fact_grounding_pct}%</span>
        <span>Budget: ${before.slot_budget_pass_pct}%</span>
        <span>A11y Agent: ${fmtScore(before.a11y_agent_score)}</span>
      </div>
      <img class="shot" src="data:image/png;base64,${beforePngBase64}" alt="Before screenshot" />
    </div>
    <div class="col">
      <div class="col-head after">
        <span>AFTER (copygate Content-First)</span>
        <span>Fast: ${after.status_fast.toUpperCase()} (${after.fast_errors} err) | Render: ${after.status_render.toUpperCase()} (${after.render_errors} err)</span>
      </div>
      <div class="metrics-row">
        <span>Words: ${after.words}</span>
        <span>Slop/1k: ${after.slop_rate_per_1k}</span>
        <span>Grounding: ${after.fact_grounding_pct}%</span>
        <span>Budget: ${after.slot_budget_pass_pct}%</span>
        <span>A11y Agent: ${fmtScore(after.a11y_agent_score)}</span>
      </div>
      <img class="shot" src="data:image/png;base64,${afterPngBase64}" alt="After screenshot" />
    </div>
  </div>
</body>
</html>`;
}

function buildProofMarkdownTable(items: SurfaceProofMetrics[]): string {
  const fmtPct = (v: number | null) => (v === null ? "N/A" : `${Math.round(v * 100)}%`);
  const lines = [
    "# copygate Verified Before vs After Proof Table",
    "",
    "All numbers below were measured deterministically by `runFastGate` (exact pre-slice counts) and `runRenderAudit` via `evals/generate-proof.ts`.",
    "",
    "| Surface | Condition | Words | Word Delta | Slop Errors / Warn / Total (per 1k) | Fact Grounding | Slot Budget Pass | A11y Agent Score | Fast / Render Gate |",
    "| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const item of items) {
    lines.push(
      `| **${item.label}** | Before (Raw LLM) | ${item.before.words} | baseline | ${item.before.slop_certain_hits} / ${item.before.slop_warnings} / ${item.before.slop_total_hits} (${item.before.slop_rate_per_1k}) | ${item.before.fact_grounding_pct}% | ${item.before.slot_budget_pass_pct}% | ${fmtPct(item.before.a11y_agent_score)} | \`${item.before.status_fast}\` (${item.before.fast_errors}) / \`${item.before.status_render}\` (${item.before.render_errors}) |`,
    );
    lines.push(
      `| **${item.label}** | After (copygate) | **${item.after.words}** | **-${item.word_reduction_pct}%** | **${item.after.slop_certain_hits} / ${item.after.slop_warnings} / ${item.after.slop_total_hits} (${item.after.slop_rate_per_1k})** | **${item.after.fact_grounding_pct}%** | **${item.after.slot_budget_pass_pct}%** | **${fmtPct(item.after.a11y_agent_score)}** | \`${item.after.status_fast}\` (${item.after.fast_errors}) / \`${item.after.status_render}\` (${item.after.render_errors}) |`,
    );
  }

  lines.push("", "## Side-by-Side Visual Comparisons", "");
  for (const item of items) {
    lines.push(`### ${item.label}`, "", `![${item.label} Before vs After](./${path.basename(item.comparison_image)})`, "");
  }

  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const verifierPath: string = "../dist/core/verifier.js";
  const auditPath: string = "../dist/audit/playwright-audit.js";
  const playwrightPkg: string = "playwright";

  const verifierMod = (await import(verifierPath)) as unknown as {
    runFastGate: (input: {
      factLedger: unknown;
      iaSpec: unknown;
      contentSpec: unknown;
      options?: { maxViolations?: number; maxTokens?: number };
    }) => VerifierReport | Promise<VerifierReport>;
  };
  const auditMod = (await import(auditPath)) as unknown as {
    runRenderAudit: (input: {
      html: string;
      surface: Surface;
      locale: "en-US";
      viewports: Array<"1440x900" | "390x844">;
      contentSpec?: unknown;
      timeoutMs?: number;
      maxTokens?: number;
    }) => Promise<VerifierReport>;
  };

  const pw = (await import(playwrightPkg)) as unknown as {
    chromium: {
      launch: (opts?: Record<string, unknown>) => Promise<{
        newPage: (opts?: Record<string, unknown>) => Promise<{
          setViewportSize: (size: { width: number; height: number }) => Promise<void>;
          setContent: (html: string, opts?: Record<string, unknown>) => Promise<void>;
          screenshot: (opts: { path: string; fullPage?: boolean }) => Promise<Buffer>;
          close: () => Promise<void>;
        }>;
        close: () => Promise<void>;
      }>;
    };
  };

  fs.mkdirSync(PROOF_OUT_DIR, { recursive: true });

  let browser;
  try {
    browser = await pw.chromium.launch({ headless: true });
  } catch {
    const exe = findCachedChromiumExecutable();
    if (!exe) {
      throw new Error("Chromium binary not found. Run 'npx playwright install chromium' first.");
    }
    browser = await pw.chromium.launch({ headless: true, executablePath: exe });
  }

  const allMetrics: SurfaceProofMetrics[] = [];

  try {
    for (const cfg of SURFACES) {
      const evaluateVariant = async (
        variant: "before" | "after",
      ): Promise<{ measured: MeasuredSide; pngBase64: string }> => {
        const base = path.join(FIXTURE_DIR, `${cfg.key}-${variant}`);
        const factLedger = JSON.parse(fs.readFileSync(`${base}-ledger.json`, "utf8")) as unknown;
        const iaSpec = JSON.parse(fs.readFileSync(`${base}-ia.json`, "utf8")) as unknown;
        const contentSpec = JSON.parse(fs.readFileSync(`${base}-content.json`, "utf8")) as unknown;
        const html = fs.readFileSync(`${base}.html`, "utf8");

        const fastReport = await Promise.resolve(
          verifierMod.runFastGate({
            factLedger,
            iaSpec,
            contentSpec,
            options: { maxViolations: 50, maxTokens: 8000 },
          }),
        );

        const renderReport = await auditMod.runRenderAudit({
          html,
          surface: cfg.surface,
          locale: "en-US",
          viewports: ["1440x900", "390x844"],
          contentSpec: variant === "after" ? contentSpec : undefined,
          timeoutMs: 12_000,
          maxTokens: 8000,
        });

        const pngPath = path.join(PROOF_OUT_DIR, `${cfg.key}-${variant}.png`);
        const page = await browser.newPage({
          viewport: cfg.viewport,
          deviceScaleFactor: 1,
        });
        try {
          await page.setContent(html, { waitUntil: "load" });
          const buf = await page.screenshot({ path: pngPath, fullPage: cfg.key !== "visual" });
          const slopErrors = fastReport.summary.slop_errors;
          const slopWarnings = fastReport.summary.slop_warnings;
          const measured: MeasuredSide = {
            status_fast: fastReport.status,
            status_render: renderReport.status,
            words: fastReport.summary.total_words,
            slop_certain_hits: slopErrors,
            slop_warnings: slopWarnings,
            slop_total_hits: slopErrors + slopWarnings,
            slop_rate_per_1k: fastReport.summary.slop_hits_per_1k_words,
            fact_grounding_pct: pct(fastReport.scores.fact_grounding),
            slot_budget_pass_pct: pct(fastReport.scores.budget_compliance),
            ia_integrity_score: renderReport.scores.ia_integrity ?? fastReport.scores.ia_integrity,
            a11y_agent_score: renderReport.scores.agent_readiness ?? fastReport.scores.agent_readiness,
            named_controls_pct: renderReport.agent_metrics?.controls_with_accessible_name_pct ?? null,
            clickable_divs: renderReport.agent_metrics?.clickable_non_semantic_divs ?? null,
            ambiguous_ctas: renderReport.agent_metrics?.ambiguous_ctas ?? null,
            mobile_overflow_px: renderReport.render_metrics?.["390x844"]?.horizontal_overflow_px ?? null,
            desktop_text_ratio: renderReport.render_metrics?.["1440x900"]?.text_to_viewport_ratio ?? null,
            fast_errors: fastReport.summary.total_errors,
            fast_warnings: fastReport.summary.total_warnings,
            render_errors: renderReport.summary.total_errors,
            screenshot_path: path.relative(REPO_ROOT, pngPath).replace(/\\/g, "/"),
          };

          return { measured, pngBase64: buf.toString("base64") };
        } finally {
          await page.close();
        }
      };

      const beforeRes = await evaluateVariant("before");
      const afterRes = await evaluateVariant("after");
      const wordReductionPct =
        beforeRes.measured.words > 0
          ? pct((beforeRes.measured.words - afterRes.measured.words) / beforeRes.measured.words)
          : 0;

      const compPath = path.join(PROOF_OUT_DIR, `${cfg.key}-comparison.png`);
      const compHtml = buildComparisonHtml(
        cfg,
        beforeRes.pngBase64,
        afterRes.pngBase64,
        beforeRes.measured,
        afterRes.measured,
        wordReductionPct,
      );

      const compPage = await browser.newPage({
        viewport: { width: 1600, height: 920 },
        deviceScaleFactor: 2,
      });
      try {
        await compPage.setContent(compHtml, { waitUntil: "load" });
        await compPage.screenshot({ path: compPath, fullPage: true });
      } finally {
        await compPage.close();
      }

      allMetrics.push({
        key: cfg.key,
        label: cfg.label,
        surface: cfg.surface,
        brand: cfg.brand,
        before: beforeRes.measured,
        after: afterRes.measured,
        word_reduction_pct: wordReductionPct,
        comparison_image: path.relative(REPO_ROOT, compPath).replace(/\\/g, "/"),
      });
    }
  } finally {
    await browser.close();
  }

  const metricsOut = {
    schema_version: "1.0.0",
    generated_at: new Date().toISOString(),
    generator: "evals/generate-proof.ts",
    surfaces: allMetrics,
  };

  const metricsPath = path.join(PROOF_OUT_DIR, "metrics.json");
  const tablePath = path.join(PROOF_OUT_DIR, "proof-table.md");
  fs.writeFileSync(metricsPath, `${JSON.stringify(metricsOut, null, 2)}\n`, "utf8");
  fs.writeFileSync(tablePath, buildProofMarkdownTable(allMetrics), "utf8");

  process.stdout.write(`${JSON.stringify(metricsOut, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(
    `evals/generate-proof.ts error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
