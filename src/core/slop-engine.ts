import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { Locale, Surface, Violation } from "./schemas.js";
import { resolveRulesDir } from "../shared/paths.js";
import { truncateString } from "../shared/token-budget.js";

export interface CompiledRule {
  ruleId: string;
  category: string;
  extendsType: "existence" | "substitution" | "repetition" | "metric";
  message: string;
  level: "error" | "warning" | "suggestion";
  confidence: "certain" | "contextual";
  locale: Locale;
  surfaces: Surface[];
  ignoreInCode: boolean;
  errorSlots: Set<string>;
  onlySlots: Set<string>;
  fixHint: string;
  patterns: Array<{ regex: RegExp; replacement?: string }>;
}

export interface SlopRuleset {
  locale: Locale;
  rules: CompiledRule[];
  hash: string;
}

const MAX_SLOT_INPUT_CHARS = 4000;
const NESTED_QUANTIFIER_PATTERN = /(\([^)]*[+*][^)]*\)[+*]|\([^)]*\|[^)]*\)[+*]{2,})/;

const rulesetCache = new Map<string, SlopRuleset>();

function assertSafeRegex(source: string, ruleId: string): void {
  if (NESTED_QUANTIFIER_PATTERN.test(source)) {
    throw new Error(`Unsafe regex pattern rejected in rule ${ruleId}: ${source}`);
  }
}

export function loadSlopRuleset(locale: Locale, customRulesDir?: string): SlopRuleset {
  const dir = resolveRulesDir(customRulesDir);
  const filename = locale === "pt-BR" ? "slop-ptbr.yaml" : "slop-en.yaml";
  const filePath = path.join(dir, filename);
  const cacheKey = `${filePath}`;

  const cached = rulesetCache.get(cacheKey);
  if (cached) return cached;

  if (!fs.existsSync(filePath)) {
    throw new Error(`Ruleset file not found: ${filePath}`);
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const hash = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
  const docs = YAML.parseAllDocuments(raw);
  const rules: CompiledRule[] = [];

  for (const doc of docs) {
    if (doc.errors.length > 0) {
      throw new Error(`YAML syntax error in ${filePath}: ${doc.errors[0]?.message ?? "invalid YAML"}`);
    }
    const obj = doc.toJSON() as Record<string, unknown> | null;
    if (!obj || typeof obj !== "object") continue;

    const extendsType = String(obj.extends ?? "existence") as CompiledRule["extendsType"];
    const ruleId = String(obj.x_rule_id ?? "SLOP.CUSTOM");
    const ignorecase = obj.ignorecase !== false;
    const flags = ignorecase ? "giu" : "gu";
    const patterns: CompiledRule["patterns"] = [];

    if (extendsType === "existence") {
      const tokens = Array.isArray(obj.tokens) ? (obj.tokens as string[]) : [];
      const rawPatterns = Array.isArray(obj.raw) ? (obj.raw as string[]) : [];
      for (const pat of [...tokens, ...rawPatterns]) {
        assertSafeRegex(pat, ruleId);
        patterns.push({ regex: new RegExp(pat, flags) });
      }
    } else if (extendsType === "substitution" && obj.swap && typeof obj.swap === "object") {
      for (const [pat, replacement] of Object.entries(obj.swap as Record<string, string>)) {
        assertSafeRegex(pat, ruleId);
        patterns.push({ regex: new RegExp(pat, flags), replacement });
      }
    } else if (extendsType === "repetition") {
      patterns.push({ regex: /\b(\p{L}{2,})\s+\1\b/giu });
    }

    const surfaces = Array.isArray(obj.x_surfaces)
      ? (obj.x_surfaces as Surface[])
      : (["app_ui", "website_landing", "visual_piece"] as Surface[]);

    rules.push({
      ruleId,
      category: String(obj.x_category ?? "slop"),
      extendsType,
      message: String(obj.message ?? "Slop pattern detected: '%s'."),
      level: (obj.level === "warning" || obj.level === "suggestion" ? obj.level : "error"),
      confidence: obj.x_confidence === "contextual" ? "contextual" : "certain",
      locale,
      surfaces,
      ignoreInCode: obj.x_ignore_in_code !== false,
      errorSlots: new Set(Array.isArray(obj.x_error_slots) ? (obj.x_error_slots as string[]) : []),
      onlySlots: new Set(Array.isArray(obj.x_only_slots) ? (obj.x_only_slots as string[]) : []),
      fixHint: String(obj.x_fix_hint ?? "Replace '%s' with concrete, verifiable language."),
      patterns,
    });
  }

  const ruleset: SlopRuleset = { locale, rules, hash };
  rulesetCache.set(cacheKey, ruleset);
  return ruleset;
}

export function clearSlopRulesetCache(): void {
  rulesetCache.clear();
}

export interface SlopExemptions {
  domainTerms?: string[];
  entities?: string[];
  preserveVerbatimPhrases?: string[];
}

const CLI_BINARIES_RE =
  /^(?:npm|npx|pnpm|yarn|node|git|docker|curl|copygate|python3?|pip|cargo|go|brew|apt|ssh|psql|kubectl|terraform)\s+[a-z0-9_./:-]+(?:\s+[a-z0-9_./:=+-]+)*$/i;

const STRICT_FLAG_RE = /^--?[a-z][a-z0-9]*(?:-[a-z0-9]+){0,2}(?:=[a-z0-9._:/-]+)?$/i;

const SMUGGLED_CLAIM_RE =
  /(?:^|[-_\s])(?:trusted|loved|used[-_]?by|award|leader|fastest|best|largest|guaranteed|guarantee|uptime|downtime|seamless|revolutionary|unlock|unleash|supercharg\w*|effortless\w*|frictionless|game[-_]?chang\w*|next[-_]?gen\w*|holistic|synerg\w*|world[-_]?class|cutting[-_]?edge|transformative|paradigm|free[-_]?forever|money[-_]?back|thousands|hundreds|millions|number[-_]?one|only[-_]?platform|100%|#1|milhares|centenas|milhoes|melhor|maior|lider|premiad\w*|garantid\w*|revolucion\w*)(?:$|[-_\s\d])|(?:^|[-_\s])\d+(?:x|%|ms|k|m)(?:$|[-_\s])|(?:^|[-_])\d{3,}(?:$|[-_])/i;

function isSafeFlagToken(token: string): boolean {
  if (!STRICT_FLAG_RE.test(token)) return false;
  const flagName = token.split("=")[0] ?? token;
  if (SMUGGLED_CLAIM_RE.test(flagName)) return false;
  return true;
}

/**
 * Returns true only when backtick contents look like real code, safe CLI flags,
 * commands, file paths, or identifier tokens (not prose or smuggled marketing claims).
 */
export function isCodeLikeSpan(inner: string): boolean {
  const trimmed = inner.trim();
  if (!trimmed) return false;

  // Multi-word spans: only mask if they clearly look like a CLI command, safe flag sequence, path, or code expression
  if (/\s/.test(trimmed)) {
    if (CLI_BINARIES_RE.test(trimmed)) {
      const tokens = trimmed.split(/\s+/);
      const flagsOk = tokens
        .filter((t) => t.startsWith("-"))
        .every((t) => isSafeFlagToken(t));
      return flagsOk;
    }
    if (trimmed.startsWith("-")) {
      return trimmed.split(/\s+/).every((t) => isSafeFlagToken(t));
    }
    if (/[()[\]{};=><|\\]|::|->|=>/.test(trimmed)) return true;
    if (/(?:^|\s)(?:\.\/|\/[\w.-]+\/|[\w.-]+\/[\w.-]+)/.test(trimmed)) return true;
    return false;
  }

  // Single-token spans: mask safe flags, paths, identifiers with code punctuation/digits, dotted names
  if (trimmed.startsWith("-")) return isSafeFlagToken(trimmed);
  if (/[/\\_():;=<>[\]{}$@#*&|~`]/.test(trimmed)) return true;
  if (/^[a-z0-9_-]+\.[a-z0-9._-]+$/i.test(trimmed)) return true;
  if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(trimmed)) return true; // camelCase identifier
  if (/^[A-Z][A-Z0-9_]+$/.test(trimmed)) return true; // CONSTANT / SQL keyword
  if (/^[a-z][a-z0-9]*\d[a-z0-9]*$/i.test(trimmed)) return true; // e.g. node22, v2, sha256, es2022
  // Plain single prose words like `seamless`, `robust`, `unlock` and numeric tokens like `10x` remain scannable!
  return false;
}

/**
 * Masks only code-like backtick spans with equal-length spaces.
 * For non-code prose inside backticks, replaces only the backtick delimiters
 * with spaces so both slop and fact-grounding checks still scan the prose.
 */
export function maskCodeSpans(text: string): string {
  return text.replace(/`([^`]+)`/g, (full, inner: string) => {
    if (isCodeLikeSpan(inner)) {
      return " ".repeat(full.length);
    }
    return ` ${inner} `;
  });
}

/**
 * Masks inline code, code tags, URLs, file paths, and declared domain/entity exemptions
 * using spaces of equal length so character offsets remain valid.
 */
export function maskProtectedZones(text: string, exemptions?: SlopExemptions): string {
  let masked = maskCodeSpans(text)
    // HTML code tags
    .replace(/<code\b[^>]*>[\s\S]*?<\/code>/gi, (m) => " ".repeat(m.length))
    // URLs
    .replace(/https?:\/\/[^\s]+/gi, (m) => " ".repeat(m.length))
    // Unix/Windows file paths with at least two segments
    .replace(/(?:^|\s)(?:\/[\w.-]+){2,}/g, (m) => " ".repeat(m.length));

  const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const terms = [
    ...(exemptions?.domainTerms ?? []),
    ...(exemptions?.entities ?? []),
    ...(exemptions?.preserveVerbatimPhrases ?? []),
  ].filter((t) => t.trim().length > 0);

  for (const term of terms) {
    const escaped = escapeRegex(term.trim());
    const re = new RegExp(`\\b${escaped}\\b`, "giu");
    masked = masked.replace(re, (m) => " ".repeat(m.length));
  }

  return masked;
}

export interface EvaluateSlopInput {
  text: string;
  slotId: string;
  slotType: string;
  surface: Surface;
  locale: Locale;
  exemptions?: SlopExemptions;
  strictPassive?: boolean;
  customRulesDir?: string;
  isDirectQuote?: boolean;
}

export function evaluateSlopText(input: EvaluateSlopInput): Violation[] {
  if (input.isDirectQuote) {
    return [];
  }

  const ruleset = loadSlopRuleset(input.locale, input.customRulesDir);
  const clipped =
    input.text.length > MAX_SLOT_INPUT_CHARS
      ? input.text.slice(0, MAX_SLOT_INPUT_CHARS)
      : input.text;

  const masked = maskProtectedZones(clipped, input.exemptions);
  const trimmedMasked = masked.trim();
  const violations: Violation[] = [];
  const seenKeys = new Set<string>();

  for (const rule of ruleset.rules) {
    if (!rule.surfaces.includes(input.surface)) continue;
    if (rule.onlySlots.size > 0 && !rule.onlySlots.has(input.slotType)) continue;

    const targetText = rule.extendsType === "substitution" ? trimmedMasked : masked;

    for (const pat of rule.patterns) {
      pat.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pat.regex.exec(targetText)) !== null) {
        const hit = match[0].trim();
        if (!hit) {
          if (pat.regex.lastIndex === match.index) pat.regex.lastIndex += 1;
          continue;
        }
        const dedupeKey = `${rule.ruleId}::${hit.toLowerCase()}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        let severity: "error" | "warning" = rule.level === "error" ? "error" : "warning";
        let confidence = rule.confidence;
        if (
          rule.errorSlots.has(input.slotType) ||
          (input.strictPassive && rule.category === "actorless_passive")
        ) {
          severity = "error";
          confidence = "certain";
        }

        const hint = pat.replacement
          ? `${rule.fixHint.replace("%s", hit)} Example: '${pat.replacement}'.`
          : rule.fixHint.replace("%s", hit);

        violations.push({
          rule_id: rule.ruleId,
          severity,
          confidence,
          gate: "slop",
          surface: input.surface,
          locale: input.locale,
          slot: input.slotId,
          measured: hit,
          limit: 0,
          evidence: truncateString(input.text, 220),
          fix_hint: truncateString(hint, 240),
        });

        if (!pat.regex.global) break;
      }
    }
  }

  return violations;
}
