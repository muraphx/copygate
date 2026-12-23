import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { ContentSpec, IASpec, Locale, Surface, Violation } from "./schemas.js";
import { countChars, countWords } from "./word-count.js";
import { resolveRulesDir } from "../shared/paths.js";
import { truncateString } from "../shared/token-budget.js";

export interface SlotBudgetRule {
  min_words: number;
  max_words: number;
  max_chars: number;
  pattern?: string;
}

export interface SurfaceBudgetConfig {
  nav_constraints?: {
    min_items: number;
    max_items: number;
    max_depth: number;
  };
  max_typographic_levels?: number;
  totals?: Record<string, SlotBudgetRule>;
  slots: Record<string, SlotBudgetRule>;
}

export interface BudgetsFile {
  schema_version: string;
  locale_char_multiplier: Record<Locale, number>;
  surfaces: Record<Surface, SurfaceBudgetConfig>;
  slot_aliases?: Record<string, string>;
}

export interface LoadedBudgets {
  config: BudgetsFile;
  hash: string;
}

const budgetCache = new Map<string, LoadedBudgets>();

export function loadBudgets(customRulesDir?: string): LoadedBudgets {
  const dir = resolveRulesDir(customRulesDir);
  const filePath = path.join(dir, "budgets.yaml");
  const cached = budgetCache.get(filePath);
  if (cached) return cached;

  if (!fs.existsSync(filePath)) {
    throw new Error(`Budgets file not found: ${filePath}`);
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const hash = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
  const parsed = YAML.parse(raw) as BudgetsFile;

  if (!parsed || !parsed.surfaces || !parsed.locale_char_multiplier) {
    throw new Error(`Invalid budgets.yaml structure at ${filePath}`);
  }

  const loaded: LoadedBudgets = { config: parsed, hash };
  budgetCache.set(filePath, loaded);
  return loaded;
}

export function resolveSlotBudget(
  budgets: BudgetsFile,
  surface: Surface,
  slotType: string,
  locale: Locale,
): { rule: SlotBudgetRule; effectiveMaxChars: number; resolvedType: string } | null {
  const surfaceCfg = budgets.surfaces[surface];
  if (!surfaceCfg) return null;

  let resolvedType = slotType;
  if (!surfaceCfg.slots[resolvedType] && budgets.slot_aliases?.[slotType]) {
    resolvedType = budgets.slot_aliases[slotType]!;
  }

  const rule = surfaceCfg.slots[resolvedType];
  if (!rule) return null;

  const mult = budgets.locale_char_multiplier[locale] ?? 1.0;
  const effectiveMaxChars = Math.ceil(rule.max_chars * mult);
  return { rule, effectiveMaxChars, resolvedType };
}

export interface BudgetEvaluationResult {
  violations: Violation[];
  totalWords: number;
  slotsWithinBudget: number;
  budgetsHash: string;
}

export function evaluateBudgets(
  contentSpec: ContentSpec,
  iaSpec?: IASpec,
  customRulesDir?: string,
): BudgetEvaluationResult {
  const { config, hash } = loadBudgets(customRulesDir);
  const violations: Violation[] = [];
  let totalWords = 0;
  let slotsWithinBudget = 0;

  for (const slot of contentSpec.slots) {
    const words = countWords(slot.content);
    const chars = countChars(slot.content);
    totalWords += words;

    // Skip budget checks on pure [NEED: ...] refusal placeholders
    if (/^\[NEED:\s+.+\]$/.test(slot.content.trim())) {
      slotsWithinBudget += 1;
      continue;
    }

    const canonical = resolveSlotBudget(config, contentSpec.surface, slot.slot_type, contentSpec.locale);
    const minWords = canonical
      ? Math.max(canonical.rule.min_words, slot.budgets.min_words)
      : slot.budgets.min_words;
    const maxWords = canonical
      ? Math.min(canonical.rule.max_words, slot.budgets.max_words)
      : slot.budgets.max_words;
    const maxChars = canonical
      ? Math.min(canonical.effectiveMaxChars, Math.ceil(slot.budgets.max_chars * (config.locale_char_multiplier[contentSpec.locale] ?? 1.0)))
      : slot.budgets.max_chars;

    let slotOk = true;

    if (words < minWords) {
      slotOk = false;
      violations.push({
        rule_id: "BUDGET.SLOT.WORDS_UNDER",
        severity: "error",
        confidence: "certain",
        gate: "budget",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: slot.slot_id,
        measured: words,
        limit: minWords,
        evidence: truncateString(slot.content, 180),
        fix_hint: `Expand '${slot.slot_id}' to at least ${minWords} words to prevent false conciseness (include object, cause, or consequence).`,
      });
    }

    if (words > maxWords) {
      slotOk = false;
      violations.push({
        rule_id: "BUDGET.SLOT.WORDS_OVER",
        severity: "error",
        confidence: "certain",
        gate: "budget",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: slot.slot_id,
        measured: words,
        limit: maxWords,
        evidence: truncateString(slot.content, 180),
        fix_hint: `Cut '${slot.slot_id}' from ${words} words to <= ${maxWords} words keeping only concrete facts.`,
      });
    }

    if (chars > maxChars) {
      slotOk = false;
      violations.push({
        rule_id: "BUDGET.SLOT.CHARS_OVER",
        severity: "error",
        confidence: "certain",
        gate: "budget",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: slot.slot_id,
        measured: chars,
        limit: maxChars,
        evidence: truncateString(slot.content, 180),
        fix_hint: `Shorten '${slot.slot_id}' from ${chars} chars to <= ${maxChars} chars for locale ${contentSpec.locale}.`,
      });
    }

    if (slotOk) {
      slotsWithinBudget += 1;
    }
  }

  // Global word cap for visual_piece or explicit total_word_cap
  if (contentSpec.surface === "visual_piece") {
    const subformat = iaSpec?.visual_subformat ?? "ad_static";
    const totalRule = config.surfaces.visual_piece.totals?.[subformat] ?? {
      min_words: 4,
      max_words: 15,
      max_chars: 110,
    };
    const effectiveCap =
      contentSpec.total_word_cap !== undefined
        ? Math.min(contentSpec.total_word_cap, totalRule.max_words)
        : totalRule.max_words;

    if (totalWords > effectiveCap) {
      violations.push({
        rule_id: "BUDGET.SURFACE.TOTAL_OVER",
        severity: "error",
        confidence: "certain",
        gate: "budget",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: "visual_piece.total",
        measured: totalWords,
        limit: effectiveCap,
        evidence: `Total visual_piece words (${totalWords}) exceeds ${subformat} limit (${effectiveCap}).`,
        fix_hint: `Trim across visual_piece slots so total words <= ${effectiveCap} (3-second scan rule).`,
      });
    }
  } else if (contentSpec.total_word_cap !== undefined && totalWords > contentSpec.total_word_cap) {
    violations.push({
      rule_id: "BUDGET.SURFACE.TOTAL_OVER",
      severity: "error",
      confidence: "certain",
      gate: "budget",
      surface: contentSpec.surface,
      locale: contentSpec.locale,
      slot: `${contentSpec.surface}.total`,
      measured: totalWords,
      limit: contentSpec.total_word_cap,
      evidence: `Total words (${totalWords}) exceeds declared total_word_cap (${contentSpec.total_word_cap}).`,
      fix_hint: `Reduce combined slot copy to <= ${contentSpec.total_word_cap} words.`,
    });
  }

  return {
    violations,
    totalWords,
    slotsWithinBudget,
    budgetsHash: hash,
  };
}
