import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  ContentSpecSchema,
  FactLedgerSchema,
  IASpecSchema,
  SCHEMA_VERSION,
  VerificationReportSchema,
  type ContentSpec,
  type FactLedger,
  type IASpec,
  type IncompleteReason,
  type Locale,
  type Surface,
  type VerificationReport,
  type Violation,
} from "./schemas.js";
import { computeContentHash, crossValidateSpecs } from "./cross-validate.js";
import { evaluateSlopText, loadSlopRuleset } from "./slop-engine.js";
import { evaluateBudgets } from "./budget-gate.js";
import { evaluateRedundancy } from "./redundancy.js";
import { evaluateFactGrounding } from "./fact-grounding.js";
import { statusToExitCode } from "../shared/exit-codes.js";
import { enforceTokenBudget, MAX_TOOL_TOKENS, truncateString } from "../shared/token-budget.js";

const GENERIC_A11Y_NAMES_EN = new Set([
  "learn more", "click here", "read more", "see more", "continue", "submit", "here", "more", "go", "ok",
]);
const GENERIC_A11Y_NAMES_PTBR = new Set([
  "saiba mais", "clique aqui", "ver mais", "leia mais", "continuar", "enviar", "acessar", "aqui", "ok",
]);

export interface FastVerifyInput {
  factLedger: unknown;
  iaSpec: unknown;
  contentSpec: unknown;
  options?: {
    strictPassive?: boolean;
    customRulesDir?: string;
    maxViolations?: number;
    maxTokens?: number;
    toolName?: string;
  };
}

function sortViolations(violations: Violation[]): Violation[] {
  const sevWeight = (s: "error" | "warning"): number => (s === "error" ? 0 : 1);
  return [...violations].sort((a, b) => {
    const sw = sevWeight(a.severity) - sevWeight(b.severity);
    if (sw !== 0) return sw;
    const g = a.gate.localeCompare(b.gate);
    if (g !== 0) return g;
    const sl = (a.slot ?? "").localeCompare(b.slot ?? "");
    if (sl !== 0) return sl;
    return a.rule_id.localeCompare(b.rule_id);
  });
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function inferSurface(raw: unknown): Surface {
  if (raw && typeof raw === "object" && "surface" in raw) {
    const s = (raw as { surface?: unknown }).surface;
    if (s === "app_ui" || s === "website_landing" || s === "visual_piece") return s;
  }
  return "website_landing";
}

function inferLocale(raw: unknown): Locale {
  if (raw && typeof raw === "object" && "locale" in raw) {
    const l = (raw as { locale?: unknown }).locale;
    if (l === "en-US" || l === "pt-BR") return l;
  }
  return "en-US";
}

export function runFastGate(input: FastVerifyInput): VerificationReport {
  const start = performance.now();
  const surface = inferSurface(input.contentSpec ?? input.iaSpec ?? input.factLedger);
  const locale = inferLocale(input.contentSpec ?? input.iaSpec ?? input.factLedger);
  const toolName = input.options?.toolName ?? "lint_content_spec";
  const maxViolations = input.options?.maxViolations ?? 15;
  const maxTokens = input.options?.maxTokens ?? MAX_TOOL_TOKENS;

  const violations: Violation[] = [];
  const incompleteReasons: IncompleteReason[] = [];

  // 1a. Schema Gate (fail-fast on corrupted payloads)
  const ledgerRes = FactLedgerSchema.safeParse(input.factLedger);
  if (!ledgerRes.success) {
    for (const issue of ledgerRes.error.issues) {
      violations.push({
        rule_id: "SCHEMA.INVALID_LEDGER",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface,
        locale,
        slot: `fact_ledger.${issue.path.join(".") || "root"}`,
        measured: issue.code,
        evidence: truncateString(issue.message, 220),
        fix_hint: `Fix FactLedger field '${issue.path.join(".") || "root"}': ${truncateString(issue.message, 140)}`,
      });
    }
  }

  const iaRes = IASpecSchema.safeParse(input.iaSpec);
  if (!iaRes.success) {
    for (const issue of iaRes.error.issues) {
      violations.push({
        rule_id: "SCHEMA.INVALID_IA_SPEC",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface,
        locale,
        slot: `ia_spec.${issue.path.join(".") || "root"}`,
        measured: issue.code,
        evidence: truncateString(issue.message, 220),
        fix_hint: `Fix IASpec field '${issue.path.join(".") || "root"}': ${truncateString(issue.message, 140)}`,
      });
    }
  }

  const contentRes = ContentSpecSchema.safeParse(input.contentSpec);
  if (!contentRes.success) {
    for (const issue of contentRes.error.issues) {
      violations.push({
        rule_id: "SCHEMA.INVALID_CONTENT_SPEC",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface,
        locale,
        slot: `content_spec.${issue.path.join(".") || "root"}`,
        measured: issue.code,
        evidence: truncateString(issue.message, 220),
        fix_hint: `Fix ContentSpec field '${issue.path.join(".") || "root"}': ${truncateString(issue.message, 140)}`,
      });
    }
  }

  if (!ledgerRes.success || !iaRes.success || !contentRes.success) {
    return finalizeReport({
      start,
      surface,
      locale,
      toolName,
      maxViolations,
      maxTokens,
      violations,
      incompleteReasons,
      blockingNeeds: [],
      slotsChecked: 0,
      totalWords: 0,
      slopErrors: 0,
      slopWarnings: 0,
      slotsWithinBudget: 0,
      totalClaims: 0,
      groundedClaims: 0,
      a11yPassed: 0,
      a11yTotal: 0,
      iaPassed: 0,
      iaTotal: 1,
    });
  }

  const factLedger: FactLedger = ledgerRes.data;
  const iaSpec: IASpec = iaRes.data;
  const contentSpec: ContentSpec = contentRes.data;

  // Cross-document referential integrity
  const crossViolations = crossValidateSpecs({ factLedger, iaSpec, contentSpec });
  violations.push(...crossViolations);

  // 1b. Slop & Prose Engine
  let rulesetHash: string | undefined;
  try {
    rulesetHash = loadSlopRuleset(contentSpec.locale, input.options?.customRulesDir).hash;
  } catch (err) {
    violations.push({
      rule_id: "ENGINE.RULESET_LOAD_ERROR",
      severity: "error",
      confidence: "certain",
      gate: "slop",
      surface: contentSpec.surface,
      locale: contentSpec.locale,
      slot: "rules",
      measured: "load_error",
      evidence: truncateString(err instanceof Error ? err.message : String(err), 220),
      fix_hint: "Ensure rules/slop-en.yaml and rules/slop-ptbr.yaml exist and contain valid YAML.",
    });
  }

  const verbatimPhrases = factLedger.facts
    .filter((f) => f.preserve_verbatim)
    .map((f) => f.statement);

  const factMap = new Map(factLedger.facts.map((f) => [f.id, f]));
  let slopErrors = 0;
  let slopWarnings = 0;

  if (rulesetHash) {
    for (const slot of contentSpec.slots) {
      const isDirectQuote =
        slot.fact_refs.length > 0 &&
        slot.fact_refs.every((ref) => factMap.get(ref)?.category === "voice_quote");

      const slopHits = evaluateSlopText({
        text: slot.content,
        slotId: slot.slot_id,
        slotType: slot.slot_type,
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        exemptions: {
          domainTerms: factLedger.domain_terms,
          entities: factLedger.entities,
          preserveVerbatimPhrases: verbatimPhrases,
        },
        strictPassive: input.options?.strictPassive,
        customRulesDir: input.options?.customRulesDir,
        isDirectQuote,
      });

      for (const hit of slopHits) {
        if (hit.severity === "error") slopErrors += 1;
        else slopWarnings += 1;
        violations.push(hit);
      }
    }
  }

  // 1c. Slot Budget Gate
  const budgetRes = evaluateBudgets(contentSpec, iaSpec, input.options?.customRulesDir);
  violations.push(...budgetRes.violations);

  // 1d. Redundancy Gate
  const redundancyViolations = evaluateRedundancy(contentSpec);
  violations.push(...redundancyViolations);

  // 1e. Fact Grounding Gate
  const groundingRes = evaluateFactGrounding(factLedger, contentSpec);
  violations.push(...groundingRes.violations);
  incompleteReasons.push(...groundingRes.incompleteReasons);

  // 1f. A11y Semantics Pre-Check on interactive slots
  let a11yTotal = 0;
  let a11yPassed = 0;
  const genericSet =
    contentSpec.locale === "pt-BR" ? GENERIC_A11Y_NAMES_PTBR : GENERIC_A11Y_NAMES_EN;

  for (const slot of contentSpec.slots) {
    if (slot.a11y_semantics.role === "button" || slot.a11y_semantics.role === "link") {
      a11yTotal += 1;
      const normName = slot.a11y_semantics.accessible_name.trim().toLowerCase();
      if (genericSet.has(normName)) {
        violations.push({
          rule_id: "IA.A11Y.AMBIGUOUS_CTA",
          severity: "error",
          confidence: "certain",
          gate: "a11y_agent",
          surface: contentSpec.surface,
          locale: contentSpec.locale,
          slot: slot.slot_id,
          measured: slot.a11y_semantics.accessible_name,
          limit: "verb + concrete object",
          evidence: truncateString(slot.a11y_semantics.accessible_name, 180),
          fix_hint: `Replace generic accessible_name '${slot.a11y_semantics.accessible_name}' with a verb + concrete object.`,
        });
      } else {
        a11yPassed += 1;
      }
    }
  }

  const blockingNeeds = factLedger.missing_facts.filter((mf) => mf.blocking);
  const hasErrors = violations.some((v) => v.severity === "error");
  const contentHash =
    !hasErrors && incompleteReasons.length === 0 && blockingNeeds.length === 0
      ? computeContentHash(contentSpec)
      : undefined;

  return finalizeReport({
    start,
    surface: contentSpec.surface,
    locale: contentSpec.locale,
    toolName,
    maxViolations,
    maxTokens,
    violations,
    incompleteReasons,
    blockingNeeds,
    contentSpecHash: contentHash,
    slotsChecked: contentSpec.slots.length,
    totalWords: budgetRes.totalWords,
    slopErrors,
    slopWarnings,
    slotsWithinBudget: budgetRes.slotsWithinBudget,
    totalClaims: groundingRes.totalClaims,
    groundedClaims: groundingRes.groundedClaims,
    a11yPassed,
    a11yTotal,
    iaPassed: crossViolations.length === 0 ? 1 : 0,
    iaTotal: 1,
    rulesetHash,
    budgetsHash: budgetRes.budgetsHash,
  });
}

interface FinalizeParams {
  start: number;
  surface: Surface;
  locale: Locale;
  toolName: string;
  maxViolations: number;
  maxTokens: number;
  violations: Violation[];
  incompleteReasons: IncompleteReason[];
  blockingNeeds: FactLedger["missing_facts"];
  contentSpecHash?: string;
  slotsChecked: number;
  totalWords: number;
  slopErrors: number;
  slopWarnings: number;
  slotsWithinBudget: number;
  totalClaims: number;
  groundedClaims: number;
  a11yPassed: number;
  a11yTotal: number;
  iaPassed: number;
  iaTotal: number;
  rulesetHash?: string;
  budgetsHash?: string;
}

function deduplicateIncompleteCount(
  incompleteReasons: IncompleteReason[],
  blockingNeeds: FactLedger["missing_facts"],
): number {
  const keys = new Set<string>();
  const normNeed = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");
  for (const ir of incompleteReasons) {
    const needMatch = ir.reason.match(/\[NEED:\s*[^\]]+\]/i);
    if (needMatch) {
      keys.add(`need:${normNeed(needMatch[0])}`);
    } else {
      keys.add(`reason:${ir.rule_id}|${ir.slot ?? ""}|${ir.selector ?? ""}|${ir.reason}`);
    }
  }
  for (const bn of blockingNeeds) {
    keys.add(`need:${normNeed(bn.need_tag)}`);
  }
  return keys.size;
}

function finalizeReport(p: FinalizeParams): VerificationReport {
  const sorted = sortViolations(p.violations);
  const errorCount = sorted.filter((v) => v.severity === "error").length;
  const warningCount = sorted.filter((v) => v.severity === "warning").length;
  const incompleteCount = deduplicateIncompleteCount(p.incompleteReasons, p.blockingNeeds);

  const status: "pass" | "fail" | "incomplete" =
    errorCount > 0 ? "fail" : incompleteCount > 0 ? "incomplete" : "pass";
  const exitCode = statusToExitCode(status);

  const sliced = sorted.slice(0, p.maxViolations);
  const initialTruncated = Math.max(0, sorted.length - sliced.length);

  const hygiene = round3(Math.max(0, 1 - (p.slopErrors * 0.25 + p.slopWarnings * 0.08)));
  const budgetCompliance = round3(
    p.slotsChecked > 0 ? p.slotsWithinBudget / p.slotsChecked : errorCount > 0 ? 0 : 1,
  );
  const factGrounding = round3(
    p.totalClaims > 0 ? p.groundedClaims / p.totalClaims : 1,
  );
  const iaIntegrity = round3(p.iaTotal > 0 ? p.iaPassed / p.iaTotal : 1);
  const agentReadiness =
    p.a11yTotal > 0 ? round3(p.a11yPassed / p.a11yTotal) : null;
  const slopPer1k =
    p.totalWords > 0
      ? round3(((p.slopErrors + p.slopWarnings) / p.totalWords) * 1000)
      : 0;

  const rawReport: VerificationReport = {
    schema_version: SCHEMA_VERSION,
    report_id: `rep_${randomUUID().slice(0, 12)}`,
    checked_at: new Date().toISOString(),
    mode: "fast",
    surface: p.surface,
    locale: p.locale,
    status,
    exit_code: exitCode,
    ...(p.contentSpecHash ? { content_spec_hash: p.contentSpecHash } : {}),
    duration_ms: Math.max(0, Math.round((performance.now() - p.start) * 100) / 100),
    scores: {
      hygiene,
      budget_compliance: budgetCompliance,
      fact_grounding: factGrounding,
      ia_integrity: iaIntegrity,
      agent_readiness: agentReadiness,
      visual_density: null,
    },
    summary: {
      slots_checked: p.slotsChecked,
      errors: errorCount,
      warnings: warningCount,
      slop_errors: p.slopErrors,
      slop_warnings: p.slopWarnings,
      total_errors: errorCount,
      total_warnings: warningCount,
      incomplete_count: incompleteCount,
      total_words: p.totalWords,
      slop_hits_per_1k_words: slopPer1k,
    },
    violations: sliced,
    incomplete_reasons: p.incompleteReasons,
    blocking_needs: p.blockingNeeds,
    meta: {
      tool: p.toolName,
      estimated_tokens: 0,
      truncated_count: initialTruncated,
      ...(p.rulesetHash ? { ruleset_hash: p.rulesetHash } : {}),
      ...(p.budgetsHash ? { budgets_hash: p.budgetsHash } : {}),
      viewports_audited: [],
    },
  };

  const budgeted = enforceTokenBudget(
    rawReport as unknown as Record<string, unknown>,
    "violations",
    p.maxTokens,
  );

  return VerificationReportSchema.parse(budgeted);
}
