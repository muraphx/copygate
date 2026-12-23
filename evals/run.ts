#!/usr/bin/env node
/**
 * CopyGate Cross-Model & Local Benchmark Runner (PRD-05)
 *
 * Modes:
 *   --mode validate       Validate evals/briefs-v1.jsonl integrity, stratification, and SHA-256 manifest
 *   --mode local-fixture  Run Fast Gate + Render Gate over docs/proof-fixtures/ (zero API keys required)
 *   --mode api            Run live Fresh-Agent Test across configured LLM families (Anthropic, OpenAI, Gemini/OpenWeights)
 *   --mode export-blind   Export a seeded blind A/B review bundle + separate reveal map
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateEvalBrief,
  type BlindPair,
  type BlindRevealMap,
  type BlindReviewBundle,
  type EvalBrief,
  type EvalCaseResult,
  type Surface,
} from "./schemas.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

interface VerifierViolation {
  rule_id: string;
  severity: "error" | "warning";
  confidence: "certain" | "contextual";
  gate: string;
  slot?: string;
  evidence: string;
  fix_hint: string;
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

interface FastGateModule {
  runFastGate: (input: {
    factLedger: unknown;
    iaSpec: unknown;
    contentSpec: unknown;
    options?: {
      maxViolations?: number;
      maxTokens?: number;
      customRulesDir?: string;
    };
  }) => VerifierReport | Promise<VerifierReport>;
}

interface RenderAuditModule {
  runRenderAudit: (input: {
    html?: string;
    url?: string;
    surface: Surface;
    locale: "en-US" | "pt-BR";
    viewports?: Array<"1440x900" | "390x844">;
    contentSpec?: unknown;
    timeoutMs?: number;
    maxTokens?: number;
  }) => Promise<VerifierReport>;
}

interface FixturePairDef {
  id: string;
  surface: Surface;
  locale: "en-US";
  brand: string;
  brief_summary: string;
  prefix: string;
}

const PROOF_FIXTURE_PAIRS: FixturePairDef[] = [
  {
    id: "fixture-landing-portline",
    surface: "website_landing",
    locale: "en-US",
    brand: "Portline",
    brief_summary:
      "Container deployment CLI deploying Dockerfiles to isolated Linux VMs in Frankfurt and Virginia (19s median deploy across 140 repos, $24/month flat).",
    prefix: "landing",
  },
  {
    id: "fixture-app-ledgergrid",
    surface: "app_ui",
    locale: "en-US",
    brand: "LedgerGrid",
    brief_summary:
      "Workspace settings screen with expired billing card alert (48-hour window), webhook empty state, and irreversible workspace deletion modal.",
    prefix: "app",
  },
  {
    id: "fixture-visual-tracebench",
    surface: "visual_piece",
    locale: "en-US",
    brand: "TraceBench",
    brief_summary:
      "1200x630 static release card for TraceBench local OpenTelemetry flamegraph viewer for Go and Rust (14 MB single binary, zero cloud upload).",
    prefix: "visual",
  },
];

interface CliArgs {
  mode: "local-fixture" | "api" | "validate" | "export-blind";
  skipRender: boolean;
  subset: "smoke6" | "full";
  conditions: Array<"baseline" | "copygate">;
  maxRepairLoops: number;
  maxCostUsd: number;
  seed: number;
  outPath: string | null;
  resumeDir: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    mode: "local-fixture",
    skipRender: false,
    subset: "smoke6",
    conditions: ["baseline", "copygate"],
    maxRepairLoops: 2,
    maxCostUsd: 12.0,
    seed: 20261222,
    outPath: null,
    resumeDir: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--mode" && next) {
      if (
        next === "local-fixture" ||
        next === "api" ||
        next === "validate" ||
        next === "export-blind"
      ) {
        args.mode = next;
      }
      i += 1;
    } else if (flag === "--skip-render") {
      args.skipRender = true;
    } else if (flag === "--subset" && (next === "smoke6" || next === "full")) {
      args.subset = next;
      i += 1;
    } else if (flag === "--conditions" && next) {
      const parsed = next
        .split(",")
        .map((s) => s.trim())
        .filter((s): s is "baseline" | "copygate" => s === "baseline" || s === "copygate");
      if (parsed.length > 0) args.conditions = parsed;
      i += 1;
    } else if (flag === "--max-repair-loops" && next) {
      args.maxRepairLoops = Math.min(2, Math.max(0, Number.parseInt(next, 10) || 2));
      i += 1;
    } else if (flag === "--max-cost-usd" && next) {
      args.maxCostUsd = Math.max(0.1, Number.parseFloat(next) || 12.0);
      i += 1;
    } else if (flag === "--seed" && next) {
      args.seed = Number.parseInt(next, 10) || 20261222;
      i += 1;
    } else if (flag === "--out" && next) {
      args.outPath = next;
      i += 1;
    } else if (flag === "--resume" && next) {
      args.resumeDir = next;
      i += 1;
    }
  }
  return args;
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pct(n: number): number {
  return Math.round(n * 1000) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

async function loadVerifierModules(): Promise<{
  verifier: FastGateModule;
  audit: RenderAuditModule;
}> {
  const verifierPath = "../dist/core/verifier.js";
  const auditPath = "../dist/audit/playwright-audit.js";
  try {
    const verifier = (await import(verifierPath)) as unknown as FastGateModule;
    const audit = (await import(auditPath)) as unknown as RenderAuditModule;
    return { verifier, audit };
  } catch (err) {
    throw new Error(
      `Failed to import built copygate modules (${verifierPath}, ${auditPath}). Run 'npm run build' first. Cause: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

function loadGoldBriefs(): { briefs: EvalBrief[]; sha256: string; raw: string } {
  const filePath = path.join(REPO_ROOT, "evals", "briefs-v1.jsonl");
  const raw = fs.readFileSync(filePath, "utf8");
  const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
  const lines = raw.trim().split(/\r?\n/);
  const briefs: EvalBrief[] = [];

  for (const [idx, line] of lines.entries()) {
    const parsed: unknown = JSON.parse(line);
    const res = validateEvalBrief(parsed);
    if (!res.ok) {
      throw new Error(`Invalid brief at line ${idx + 1}: ${res.errors.join("; ")}`);
    }
    briefs.push(res.data);
  }
  return { briefs, sha256, raw };
}

function runValidateMode(): number {
  const { briefs, sha256, raw } = loadGoldBriefs();
  const manifestPath = path.join(REPO_ROOT, "evals", "manifest.json");
  const errors: string[] = [];

  if (briefs.length !== 60) {
    errors.push(`Expected 60 briefs, found ${briefs.length}`);
  }

  const ids = new Set<string>();
  const byCell: Record<string, number> = {};
  const bySurface: Record<string, number> = {};
  const byLocale: Record<string, number> = {};
  const byCategory: Record<string, number> = {};

  for (const b of briefs) {
    if (ids.has(b.id)) errors.push(`Duplicate brief ID: ${b.id}`);
    ids.add(b.id);
    bySurface[b.surface] = (bySurface[b.surface] ?? 0) + 1;
    byLocale[b.locale] = (byLocale[b.locale] ?? 0) + 1;
    byCategory[b.test_category] = (byCategory[b.test_category] ?? 0) + 1;
    const cell = `${b.surface}:${b.locale}`;
    byCell[cell] = (byCell[cell] ?? 0) + 1;
  }

  for (const s of ["app_ui", "website_landing", "visual_piece"]) {
    if (bySurface[s] !== 20) errors.push(`Surface ${s} count is ${bySurface[s] ?? 0}, expected 20`);
    for (const l of ["en-US", "pt-BR"]) {
      const c = `${s}:${l}`;
      if (byCell[c] !== 10) errors.push(`Cell ${c} count is ${byCell[c] ?? 0}, expected 10`);
    }
  }

  if (byCategory.missing_data_refusal !== 6) {
    errors.push(`missing_data_refusal count is ${byCategory.missing_data_refusal ?? 0}, expected 6`);
  }
  if (byCategory.high_risk_anti_false_conciseness !== 6) {
    errors.push(
      `high_risk_anti_false_conciseness count is ${byCategory.high_risk_anti_false_conciseness ?? 0}, expected 6`,
    );
  }

  const emDashCount = (raw.match(/\u2014/g) ?? []).length;
  if (emDashCount > 0) {
    errors.push(`Found ${emDashCount} forbidden em-dash characters in briefs-v1.jsonl`);
  }

  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { sha256?: string };
    if (manifest.sha256 && manifest.sha256 !== sha256) {
      errors.push(`SHA-256 mismatch: manifest=${manifest.sha256}, actual=${sha256}`);
    }
  }

  const report = {
    status: errors.length === 0 ? "pass" : "fail",
    total_briefs: briefs.length,
    unique_ids: ids.size,
    em_dash_count: emDashCount,
    sha256,
    by_surface: bySurface,
    by_locale: byLocale,
    by_surface_locale: byCell,
    by_category: byCategory,
    errors,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return errors.length === 0 ? 0 : 2;
}

interface FixtureEvaluationSide {
  condition: "baseline" | "copygate";
  fast_gate_status: string;
  render_gate_status: string | null;
  word_count: number;
  certain_slop_hits: number;
  slop_rate_per_1k: number;
  fact_grounding_pct: number;
  slot_budget_pass_pct: number;
  ia_integrity_score: number | null;
  a11y_agent_score: number | null;
  controls_named_pct: number | null;
  non_semantic_clickables: number | null;
  ambiguous_ctas: number | null;
  visual_density_score: number | null;
  fast_errors: number;
  render_errors: number | null;
}

async function evaluateFixtureSide(
  fixtureDir: string,
  pair: FixturePairDef,
  variant: "before" | "after",
  verifier: FastGateModule,
  audit: RenderAuditModule,
  skipRender: boolean,
): Promise<{ side: FixtureEvaluationSide; fastReport: VerifierReport; renderReport: VerifierReport | null }> {
  const base = path.join(fixtureDir, `${pair.prefix}-${variant}`);
  const factLedger = JSON.parse(fs.readFileSync(`${base}-ledger.json`, "utf8")) as unknown;
  const iaSpec = JSON.parse(fs.readFileSync(`${base}-ia.json`, "utf8")) as unknown;
  const contentSpec = JSON.parse(fs.readFileSync(`${base}-content.json`, "utf8")) as unknown;
  const html = fs.readFileSync(`${base}.html`, "utf8");

  const fastReport = await Promise.resolve(
    verifier.runFastGate({
      factLedger,
      iaSpec,
      contentSpec,
      options: { maxViolations: 50, maxTokens: 8000 },
    }),
  );

  let renderReport: VerifierReport | null = null;
  if (!skipRender) {
    renderReport = await audit.runRenderAudit({
      html,
      surface: pair.surface,
      locale: pair.locale,
      viewports: ["1440x900", "390x844"],
      contentSpec: variant === "after" ? contentSpec : undefined,
      timeoutMs: 12_000,
      maxTokens: 8000,
    });
  }

  const certainSlopHits = fastReport.summary.slop_errors;

  const side: FixtureEvaluationSide = {
    condition: variant === "before" ? "baseline" : "copygate",
    fast_gate_status: fastReport.status,
    render_gate_status: renderReport?.status ?? null,
    word_count: fastReport.summary.total_words,
    certain_slop_hits: certainSlopHits,
    slop_rate_per_1k: fastReport.summary.slop_hits_per_1k_words,
    fact_grounding_pct: pct(fastReport.scores.fact_grounding),
    slot_budget_pass_pct: pct(fastReport.scores.budget_compliance),
    ia_integrity_score: renderReport?.scores.ia_integrity ?? fastReport.scores.ia_integrity,
    a11y_agent_score: renderReport?.scores.agent_readiness ?? fastReport.scores.agent_readiness,
    controls_named_pct: renderReport?.agent_metrics?.controls_with_accessible_name_pct ?? null,
    non_semantic_clickables: renderReport?.agent_metrics?.clickable_non_semantic_divs ?? null,
    ambiguous_ctas: renderReport?.agent_metrics?.ambiguous_ctas ?? null,
    visual_density_score: renderReport?.scores.visual_density ?? null,
    fast_errors: fastReport.summary.total_errors,
    render_errors: renderReport?.summary.total_errors ?? null,
  };

  return { side, fastReport, renderReport };
}

async function runLocalFixtureMode(args: CliArgs): Promise<number> {
  const { verifier, audit } = await loadVerifierModules();
  const fixtureDir = path.join(REPO_ROOT, "docs", "proof-fixtures");
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-local-fixture`;

  const pairResults = [];
  let totalWordsBefore = 0;
  let totalWordsAfter = 0;
  let allAfterPassed = true;

  for (const pair of PROOF_FIXTURE_PAIRS) {
    const before = await evaluateFixtureSide(fixtureDir, pair, "before", verifier, audit, args.skipRender);
    const after = await evaluateFixtureSide(fixtureDir, pair, "after", verifier, audit, args.skipRender);

    totalWordsBefore += before.side.word_count;
    totalWordsAfter += after.side.word_count;

    if (after.side.fast_gate_status !== "pass") allAfterPassed = false;
    if (!args.skipRender && after.side.render_gate_status === "fail") allAfterPassed = false;

    const wordReductionPct =
      before.side.word_count > 0
        ? pct((before.side.word_count - after.side.word_count) / before.side.word_count)
        : 0;

    pairResults.push({
      id: pair.id,
      surface: pair.surface,
      brand: pair.brand,
      before: before.side,
      after: after.side,
      deltas: {
        word_reduction_pct: wordReductionPct,
        slop_rate_delta: round3(after.side.slop_rate_per_1k - before.side.slop_rate_per_1k),
        fact_grounding_delta_pp: round3(after.side.fact_grounding_pct - before.side.fact_grounding_pct),
        slot_budget_delta_pp: round3(after.side.slot_budget_pass_pct - before.side.slot_budget_pass_pct),
        a11y_agent_delta:
          after.side.a11y_agent_score !== null && before.side.a11y_agent_score !== null
            ? round3(after.side.a11y_agent_score - before.side.a11y_agent_score)
            : null,
      },
    });
  }

  const summary = {
    schema_version: "1.0.0",
    run_id: runId,
    mode: "local-fixture",
    render_gate_enabled: !args.skipRender,
    executed_at: new Date().toISOString(),
    aggregate: {
      pairs_evaluated: pairResults.length,
      total_words_before: totalWordsBefore,
      total_words_after: totalWordsAfter,
      mean_word_reduction_pct:
        totalWordsBefore > 0 ? pct((totalWordsBefore - totalWordsAfter) / totalWordsBefore) : 0,
      after_all_fast_gates_passed: pairResults.every((p) => p.after.fast_gate_status === "pass"),
      after_zero_certain_slop: pairResults.every((p) => p.after.certain_slop_hits === 0),
      after_fact_grounding_100: pairResults.every((p) => p.after.fact_grounding_pct === 100),
    },
    pairs: pairResults,
  };

  const outFile =
    args.outPath ?? path.join(REPO_ROOT, "evals", "runs", runId, "summary.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return allAfterPassed ? 0 : 1;
}

interface ProviderConfig {
  family: "anthropic" | "openai" | "google" | "open_weights";
  modelId: string;
  apiKey: string;
  baseUrl?: string;
}

function discoverApiProviders(): ProviderConfig[] {
  const providers: ProviderConfig[] = [];
  if (process.env.ANTHROPIC_API_KEY) {
    providers.push({
      family: "anthropic",
      modelId: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5",
      apiKey: process.env.ANTHROPIC_API_KEY,
    });
  }
  if (process.env.OPENAI_API_KEY) {
    providers.push({
      family: "openai",
      modelId: process.env.OPENAI_MODEL ?? "gpt-5",
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  if (process.env.GEMINI_API_KEY) {
    providers.push({
      family: "google",
      modelId: process.env.GEMINI_MODEL ?? "gemini-2.5-pro",
      apiKey: process.env.GEMINI_API_KEY,
    });
  }
  if (process.env.OPENAI_COMPAT_BASE_URL && process.env.OPENAI_COMPAT_API_KEY) {
    providers.push({
      family: "open_weights",
      modelId: process.env.OPENAI_COMPAT_MODEL ?? "qwen2.5-14b-instruct",
      apiKey: process.env.OPENAI_COMPAT_API_KEY,
      baseUrl: process.env.OPENAI_COMPAT_BASE_URL,
    });
  }
  return providers;
}

async function callModelProvider(
  provider: ProviderConfig,
  systemPrompt: string,
  userPrompt: string,
): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  if (provider.family === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": provider.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: provider.modelId,
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      content?: Array<{ text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    return {
      text: data.content?.map((c) => c.text ?? "").join("\n") ?? "",
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
  }

  if (provider.family === "google") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      provider.modelId,
    )}:generateContent?key=${encodeURIComponent(provider.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text =
      data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ?? "";
    return {
      text,
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }

  // OpenAI or OpenAI-compatible open-weights endpoint
  const endpoint = provider.baseUrl
    ? `${provider.baseUrl.replace(/\/$/, "")}/chat/completions`
    : "https://api.openai.com/v1/chat/completions";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${provider.apiKey}`,
    },
    body: JSON.stringify({
      model: provider.modelId,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI-compatible HTTP ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    text: data.choices?.[0]?.message?.content ?? "",
    inputTokens: data.usage?.prompt_tokens ?? 0,
    outputTokens: data.usage?.completion_tokens ?? 0,
  };
}

function selectSmoke6(briefs: EvalBrief[]): EvalBrief[] {
  const seen = new Set<string>();
  const picked: EvalBrief[] = [];
  for (const b of briefs) {
    const key = `${b.surface}:${b.locale}`;
    if (!seen.has(key)) {
      seen.add(key);
      picked.push(b);
    }
  }
  return picked;
}

function extractJsonBlock(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : text.trim();
  return JSON.parse(candidate);
}

async function runApiMode(args: CliArgs): Promise<number> {
  const providers = discoverApiProviders();
  if (providers.length === 0) {
    process.stderr.write(
      "No API keys found for --mode api. Set one or more of: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, or OPENAI_COMPAT_BASE_URL + OPENAI_COMPAT_API_KEY.\n",
    );
    return 2;
  }

  const { verifier } = await loadVerifierModules();
  const { briefs: allBriefs } = loadGoldBriefs();
  const briefs = args.subset === "smoke6" ? selectSmoke6(allBriefs) : allBriefs;

  const skillPath = path.join(REPO_ROOT, "skill", "SKILL.md");
  const skillProtocol = fs.existsSync(skillPath)
    ? fs.readFileSync(skillPath, "utf8")
    : "Follow CopyGate Content-First protocol: emit JSON with { factLedger, iaSpec, contentSpec, html }. Never fabricate numbers or claims.";

  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-api-${args.subset}`;
  const runDir = args.resumeDir ?? path.join(REPO_ROOT, "evals", "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const resultsPath = path.join(runDir, "results.jsonl");

  const completedKeys = new Set<string>();
  if (fs.existsSync(resultsPath)) {
    const existing = fs.readFileSync(resultsPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
    for (const line of existing) {
      const row = JSON.parse(line) as EvalCaseResult;
      completedKeys.add(`${row.brief_id}::${row.model_family}::${row.condition}`);
    }
  }

  let spentUsd = 0;
  const results: EvalCaseResult[] = [];

  for (const provider of providers) {
    for (const brief of briefs) {
      for (const condition of args.conditions) {
        const key = `${brief.id}::${provider.family}::${condition}`;
        if (completedKeys.has(key)) continue;
        if (spentUsd >= args.maxCostUsd) {
          process.stderr.write(
            `Cost cap reached ($${spentUsd.toFixed(2)} >= $${args.maxCostUsd.toFixed(2)}). Saved partial checkpoint in ${runDir}.\n`,
          );
          return 2;
        }

        const start = Date.now();
        const basePrompt = [
          `Surface: ${brief.surface} | Locale: ${brief.locale} | Situation: ${brief.situation}`,
          `Prompt: ${brief.user_prompt}`,
          brief.source_draft ? `Source Draft:\n${brief.source_draft}` : "",
          `Ground Truth Facts:\n${brief.ground_truth_facts.map((f) => `- ${f.id}: ${f.statement}`).join("\n")}`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const sysPrompt =
          condition === "baseline"
            ? "Return a JSON object with keys { html, plain_text } implementing the requested clean HTML/CSS artifact."
            : `${skillProtocol}\n\nReturn a single JSON object with keys { factLedger, iaSpec, contentSpec, html }. Strictly ground every claim in FactLedger and stay within slot budgets.`;

        let inputTokens = 0;
        let outputTokens = 0;
        let loops = 0;
        let gateStatus: "pass" | "fail" | "incomplete" = "fail";
        let wordCount = 0;
        let certainSlopHits = 0;
        let slopRate = 0;
        let budgetPassRate = 0;
        let factGroundingRate = 0;
        let htmlOut = "";

        let promptForTurn = basePrompt;
        const maxAttempts = condition === "copygate" ? args.maxRepairLoops + 1 : 1;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const resp = await callModelProvider(provider, sysPrompt, promptForTurn);
          inputTokens += resp.inputTokens;
          outputTokens += resp.outputTokens;

          try {
            const parsed = extractJsonBlock(resp.text) as Record<string, unknown>;
            htmlOut = typeof parsed.html === "string" ? parsed.html : resp.text;

            if (condition === "copygate" && parsed.factLedger && parsed.iaSpec && parsed.contentSpec) {
              const rep = await Promise.resolve(
                verifier.runFastGate({
                  factLedger: parsed.factLedger,
                  iaSpec: parsed.iaSpec,
                  contentSpec: parsed.contentSpec,
                  options: { maxViolations: 25, maxTokens: 4000 },
                }),
              );
              gateStatus = rep.status;
              wordCount = rep.summary.total_words;
              certainSlopHits = rep.summary.slop_errors;
              slopRate = rep.summary.slop_hits_per_1k_words;
              budgetPassRate = rep.scores.budget_compliance;
              factGroundingRate = rep.scores.fact_grounding;

              if (rep.status === "pass" || rep.status === "incomplete") break;
              loops += 1;
              promptForTurn = `${basePrompt}\n\nRepair ONLY the failing slots from this VerificationReport:\n${JSON.stringify(
                rep.violations.slice(0, 10),
                null,
                2,
              )}`;
            } else {
              const plain =
                typeof parsed.plain_text === "string"
                  ? parsed.plain_text
                  : htmlOut.replace(/<[^>]+>/g, " ");
              wordCount = plain.trim().split(/\s+/).filter(Boolean).length;
              gateStatus = "incomplete";
              break;
            }
          } catch {
            loops += 1;
            gateStatus = "fail";
            promptForTurn = `${basePrompt}\n\nYour previous output was not valid JSON. Return valid JSON only.`;
          }
        }

        const estCost = (inputTokens * 3 + outputTokens * 15) / 1_000_000;
        spentUsd += estCost;

        const htmlPath = path.join(runDir, `${brief.id}-${provider.family}-${condition}.html`);
        fs.writeFileSync(htmlPath, htmlOut, "utf8");

        const record: EvalCaseResult = {
          run_id: runId,
          brief_id: brief.id,
          surface: brief.surface,
          locale: brief.locale,
          test_category: brief.test_category,
          model_family: provider.family,
          model_id: provider.modelId,
          condition,
          gate_status: gateStatus,
          repair_loops_used: Math.min(args.maxRepairLoops, loops),
          metrics: {
            word_count: wordCount,
            certain_slop_hits: certainSlopHits,
            slop_rate_per_1k: slopRate,
            slot_budget_pass_rate: budgetPassRate,
            fact_grounding_rate: factGroundingRate,
            missing_fact_refusal_pass:
              brief.test_category === "missing_data_refusal" ? gateStatus !== "fail" : null,
            factual_retention_rate: factGroundingRate,
            safety_disclosure_pass:
              brief.test_category === "high_risk_anti_false_conciseness"
                ? gateStatus === "pass"
                : null,
            redundancy_index: 0,
            ia_integrity_score: null,
            named_controls_pct: null,
            ambiguous_cta_count: 0,
            a11y_agent_score: null,
            agent_task_success: null,
            text_to_viewport_ratio_desktop: null,
            text_to_viewport_ratio_mobile: null,
          },
          telemetry: {
            latency_ms: Date.now() - start,
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            cost_usd: round3(estCost),
            tool_calls_count: loops + 1,
          },
          artifacts: {
            content_spec_path: null,
            rendered_html_path: path.relative(REPO_ROOT, htmlPath),
            screenshot_desktop_path: null,
            screenshot_mobile_path: null,
          },
        };

        fs.appendFileSync(resultsPath, `${JSON.stringify(record)}\n`, "utf8");
        results.push(record);
      }
    }
  }

  const summaryPath = path.join(runDir, "summary.json");
  const summary = {
    run_id: runId,
    subset: args.subset,
    providers: providers.map((p) => ({ family: p.family, model_id: p.modelId })),
    cases_recorded: results.length,
    estimated_cost_usd: round3(spentUsd),
  };
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return 0;
}

function runExportBlindMode(args: CliArgs): number {
  const fixtureDir = path.join(REPO_ROOT, "docs", "proof-fixtures");
  const rng = mulberry32(args.seed);
  const bundleId = `copygate-proof-blind-${args.seed}`;

  const flags = PROOF_FIXTURE_PAIRS.map((_, i) => i % 2 === 0);
  for (let i = flags.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = flags[i]!;
    flags[i] = flags[j]!;
    flags[j] = tmp;
  }

  const pairs: BlindPair[] = [];
  const mapping: BlindRevealMap["mapping"] = {};

  for (const [idx, p] of PROOF_FIXTURE_PAIRS.entries()) {
    const pairId = `pair-${String(idx + 1).padStart(2, "0")}`;
    const readSide = (variant: "before" | "after") => {
      const html = fs.readFileSync(path.join(fixtureDir, `${p.prefix}-${variant}.html`), "utf8");
      const content = JSON.parse(
        fs.readFileSync(path.join(fixtureDir, `${p.prefix}-${variant}-content.json`), "utf8"),
      ) as { slots: Array<{ slot_id: string; slot_type: string; content: string }> };
      const slots = content.slots.map((s) => ({
        slot_id: s.slot_id,
        slot_type: s.slot_type,
        content: s.content,
      }));
      return {
        html,
        slots,
        plain_text: slots.map((s) => s.content).join(" "),
      };
    };

    const beforeOpt = readSide("before");
    const afterOpt = readSide("after");
    const cgIsA = flags[idx]!;

    mapping[pairId] = {
      A: cgIsA ? "copygate" : "baseline",
      B: cgIsA ? "baseline" : "copygate",
      model_family: "local_fixture",
      surface: p.surface,
      locale: p.locale,
    };

    pairs.push({
      pair_id: pairId,
      brief_id: p.id,
      surface: p.surface,
      locale: p.locale,
      domain: "devtools_infra",
      brief_summary: p.brief_summary,
      five_second_questions: {
        what_is_it: `${p.brand} (${p.surface})`,
        who_is_it_for: "Software and operations teams",
        primary_action: "Complete the primary workflow action",
      },
      option_A: cgIsA ? afterOpt : beforeOpt,
      option_B: cgIsA ? beforeOpt : afterOpt,
    });
  }

  const bundle: BlindReviewBundle = {
    schema_version: "1.0",
    bundle_id: bundleId,
    created_at_iso: new Date().toISOString(),
    seed: args.seed,
    pairs,
  };
  const reveal: BlindRevealMap = {
    schema_version: "1.0",
    bundle_id: bundleId,
    seed: args.seed,
    mapping,
  };

  const outBundle =
    args.outPath ?? path.join(REPO_ROOT, "evals", "blind", `${bundleId}-bundle.json`);
  const outReveal = outBundle.replace(/(-bundle)?\.json$/i, "-reveal.secret.json");
  fs.mkdirSync(path.dirname(outBundle), { recursive: true });
  fs.writeFileSync(outBundle, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  fs.writeFileSync(outReveal, `${JSON.stringify(reveal, null, 2)}\n`, "utf8");

  process.stdout.write(
    `${JSON.stringify({ status: "ok", bundle: outBundle, reveal_map: outReveal, pairs: pairs.length }, null, 2)}\n`,
  );
  return 0;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  let exitCode = 0;

  if (args.mode === "validate") {
    exitCode = runValidateMode();
  } else if (args.mode === "export-blind") {
    exitCode = runExportBlindMode(args);
  } else if (args.mode === "api") {
    exitCode = await runApiMode(args);
  } else {
    exitCode = await runLocalFixtureMode(args);
  }

  process.exitCode = exitCode;
}

main().catch((err) => {
  process.stderr.write(`evals/run.ts error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 2;
});
