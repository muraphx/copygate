import type { ContentSpec, FactItem, FactLedger, IncompleteReason, Locale, Violation } from "./schemas.js";
import { maskCodeSpans } from "./slop-engine.js";
import { truncateString } from "../shared/token-budget.js";

const NEED_TAG_REGEX = /\[NEED:\s*([^\]]+)\]/g;
const STEP_PREFIX_REGEX = /^(?:step|passo)\s+\d+\b|\b\d+\.\s/i;

export type UnitClass = "multiplier" | "percent" | "currency" | "size" | "time" | "count";

export interface NumericClaim {
  raw: string;
  value: number;
  unit_class: UnitClass;
}

const NUMBER_TOKEN =
  "(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d+(?:[.,]\\d+)?)";

const NUMERIC_CLAIM_REGEX = new RegExp(
  `(?:R\\$\\s*${NUMBER_TOKEN}|\\$\\s*${NUMBER_TOKEN}|€\\s*${NUMBER_TOKEN}|\\b${NUMBER_TOKEN}(?:\\s*(?:%|x\\b|usd\\b|brl\\b|eur\\b|kb\\b|mb\\b|gb\\b|tb\\b|k\\b|m\\b|mil\\b|million\\b|billion\\b|milh(?:ao|oes|[aã]o|[oõ]es)\\b|bilh(?:ao|oes|[aã]o|[oõ]es)\\b)|(?:\\s|-)(?:ms\\b|sec(?:onds?)?\\b|segundos?\\b|s\\b|min(?:utes?)?\\b|minutos?\\b|hr?\\b|hours?\\b|horas?\\b|days?\\b|dias?\\b|weeks?\\b|semanas?\\b|months?\\b|meses?\\b|years?\\b|anos?\\b))?)`,
  "giu",
);

const SUPERLATIVES_EN =
  /\b(the\s+best|best|fastest|largest|only\s+platform|market\s+leader|number\s+one|zero\s+downtime|100%\s+guaranteed|never\s+fails)\b|#1\b/gi;
const SUPERLATIVES_PTBR =
  /\b(o\s+melhor|a\s+melhor|o\s+maior|mais\s+r[aá]pid[oa]|l[ií]der\s+de\s+mercado|n[uú]mero\s+1|primeiro\s+do\s+brasil|zero\s+erros|100%\s+garantido|nunca\s+falha|sempre\s+dispon[ií]vel)\b|#1\b/giu;

const SOCIAL_PROOF_EN =
  /\b(thousands\s+of|hundreds\s+of|trusted[\s-]+by|used[\s-]+by|loved[\s-]+by|award[- ]winning|certified|rated\s+\d|SOC\s*2|ISO\s*27001|HIPAA|PCI[- ]DSS)\b/gi;
const SOCIAL_PROOF_PTBR =
  /\b(milhares\s+de|centenas\s+de|usado\s+por|empresas\s+confiam|clientes\s+satisfeitos|aprovado\s+por|premiad[oa]|certificad[oa]|SOC\s*2|ISO\s*27001|HIPAA|PCI[- ]DSS)\b/giu;

const GUARANTEE_EN =
  /\b(in\s+minutes|in\s+seconds|instant\s+setup|free\s+forever|no\s+credit\s+card|money[- ]back\s+guarantee|24\/7\s+support|uptime)\b/gi;
const GUARANTEE_PTBR =
  /\b(em\s+minutos|em\s+segundos|instant[aâ]ne[oa]|gr[aá]tis\s+para\s+sempre|sem\s+cart[aã]o\s+de\s+cr[eé]dito|reembolso\s+garantido|suporte\s+24\/7|uptime)\b/giu;

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "are", "was", "were",
  "have", "has", "not", "but", "you", "your", "our", "all", "any", "can",
  "com", "para", "por", "uma", "dos", "das", "que", "sem", "mais", "como", "sua", "seu",
]);

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function classifyUnit(raw: string): UnitClass {
  const lower = raw.trim().toLowerCase();
  if (/^(?:r\$|\$|€)/.test(lower) || /\b(?:usd|brl|eur)\b/.test(lower)) {
    return "currency";
  }
  if (/%/.test(lower)) {
    return "percent";
  }
  if (/\d\s*x\b/.test(lower)) {
    return "multiplier";
  }
  if (/\b(?:kb|mb|gb|tb)\b/.test(lower)) {
    return "size";
  }
  if (
    /(?:\s|-)(?:ms|sec(?:onds?)?|segundos?|s|min(?:utes?)?|minutos?|hr?|hours?|horas?|days?|dias?|weeks?|semanas?|months?|meses?|years?|anos?)\b/.test(
      lower,
    )
  ) {
    return "time";
  }
  return "count";
}

function normalizeNumericToken(raw: string): number | null {
  const cleaned = raw.trim().toLowerCase();
  const numAndSuffix = cleaned.match(
    /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)\s*(k|mil|m|million|milh[aã]o|milh[oõ]es|billion|bilh[aã]o|bilh[oõ]es)?(?![a-z])/i,
  );
  if (!numAndSuffix) return null;
  let numStr = numAndSuffix[1]!;
  // Handle thousands separators vs decimal comma/dot
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(numStr)) {
    numStr = numStr.replace(/\./g, "").replace(",", ".");
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numStr)) {
    numStr = numStr.replace(/,/g, "");
  } else if (/^\d+,\d+$/.test(numStr)) {
    numStr = numStr.replace(",", ".");
  }
  const base = Number.parseFloat(numStr);
  if (Number.isNaN(base)) return null;
  const suffix = (numAndSuffix[2] ?? "").toLowerCase();
  if (suffix === "k" || suffix === "mil") return base * 1_000;
  if (suffix === "m" || suffix.startsWith("mill") || suffix.startsWith("milh")) return base * 1_000_000;
  if (suffix.startsWith("bill") || suffix.startsWith("bilh")) return base * 1_000_000_000;
  return base;
}

export function extractNumericClaims(text: string): NumericClaim[] {
  const results: NumericClaim[] = [];
  // Only mask genuinely code-like backtick spans; keep prose backtick content scannable
  const sanitized = maskCodeSpans(text).replace(NEED_TAG_REGEX, " ");
  NUMERIC_CLAIM_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMERIC_CLAIM_REGEX.exec(sanitized)) !== null) {
    const raw = match[0].trim();
    if (!raw) {
      if (NUMERIC_CLAIM_REGEX.lastIndex === match.index) NUMERIC_CLAIM_REGEX.lastIndex += 1;
      continue;
    }
    // Skip ordinal step numbers like "Step 1" or "Passo 2"
    const before = sanitized.slice(Math.max(0, match.index - 8), match.index + raw.length + 2);
    if (STEP_PREFIX_REGEX.test(before)) continue;
    const val = normalizeNumericToken(raw);
    if (val !== null) {
      results.push({ raw, value: val, unit_class: classifyUnit(raw) });
    }
  }
  return results;
}

function stemToken(tok: string): string {
  const s = stripDiacritics(tok.toLowerCase());
  if (s.length > 5) {
    return s.replace(/(?:ing|ed|es|est|er|ly|s|oes|ado|ada|idos|idas|ando|endo|indo)$/, "");
  }
  return s;
}

function extractStems(text: string): Set<string> {
  const normalized = stripDiacritics(text.toLowerCase());
  const rawTokens = normalized.match(/#[0-9]+|[a-z0-9]+/g) ?? [];
  const stems = new Set<string>();
  for (const tok of rawTokens) {
    if (tok.startsWith("#")) {
      stems.add(tok);
      continue;
    }
    if (tok.length < 3 && !/^\d+$/.test(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    stems.add(stemToken(tok));
  }
  return stems;
}

function hasLexicalOverlapWithFacts(evidence: string, facts: FactItem[]): boolean {
  const combinedFactText = facts.map((f) => f.statement).join(" ");
  const factNorm = stripDiacritics(combinedFactText.toLowerCase());
  const evidenceNorm = stripDiacritics(evidence.toLowerCase()).trim();

  // Direct special-case for "#1"
  if (evidenceNorm === "#1") {
    return factNorm.includes("#1") || factNorm.includes("number one") || factNorm.includes("numero 1");
  }

  const claimStems = extractStems(evidence);
  if (claimStems.size === 0) return false;
  const factStems = extractStems(combinedFactText);

  for (const st of claimStems) {
    if (!factStems.has(st)) {
      return false;
    }
  }
  return true;
}

export interface DetectedClaim {
  kind: "metric" | "superlative" | "social_proof" | "guarantee";
  evidence: string;
}

function detectClaims(text: string, locale: Locale): DetectedClaim[] {
  const sanitized = maskCodeSpans(text).replace(NEED_TAG_REGEX, " ");
  const claims: DetectedClaim[] = [];

  for (const num of extractNumericClaims(text)) {
    claims.push({ kind: "metric", evidence: num.raw });
  }

  const collectAll = (re: RegExp, kind: "superlative" | "social_proof" | "guarantee") => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(sanitized)) !== null) {
      const hit = m[0].trim();
      if (hit) claims.push({ kind, evidence: hit });
      if (re.lastIndex === m.index) re.lastIndex += 1;
    }
  };

  if (locale === "pt-BR") {
    collectAll(SUPERLATIVES_PTBR, "superlative");
    collectAll(SOCIAL_PROOF_PTBR, "social_proof");
    collectAll(GUARANTEE_PTBR, "guarantee");
  } else {
    collectAll(SUPERLATIVES_EN, "superlative");
    collectAll(SOCIAL_PROOF_EN, "social_proof");
    collectAll(GUARANTEE_EN, "guarantee");
  }

  return claims;
}

function claimKey(value: number, unitClass: UnitClass): string {
  return `${unitClass}:${value}`;
}

function collectFactClaims(fact: FactItem): NumericClaim[] {
  const nums: NumericClaim[] = [];
  for (const nv of fact.numeric_values) {
    const val = normalizeNumericToken(nv);
    if (val !== null) {
      nums.push({ raw: nv, value: val, unit_class: classifyUnit(nv) });
    }
  }
  for (const n of extractNumericClaims(fact.statement)) {
    nums.push(n);
  }
  return nums;
}

export interface FactGroundingResult {
  violations: Violation[];
  incompleteReasons: IncompleteReason[];
  totalClaims: number;
  groundedClaims: number;
}

export function evaluateFactGrounding(
  factLedger: FactLedger,
  contentSpec: ContentSpec,
): FactGroundingResult {
  const violations: Violation[] = [];
  const incompleteReasons: IncompleteReason[] = [];
  const factMap = new Map(factLedger.facts.map((f) => [f.id, f]));

  let totalClaims = 0;
  let groundedClaims = 0;

  // Check blocking missing_facts declared in FactLedger
  for (const missing of factLedger.missing_facts) {
    if (missing.blocking) {
      incompleteReasons.push({
        rule_id: "FACT.NEEDS_EVIDENCE",
        gate: "fact_grounding",
        slot: missing.affected_slots[0],
        reason: truncateString(`Blocking missing fact: ${missing.need_tag}`, 240),
        unlock_path: truncateString(missing.unlock_path, 240),
      });
    }
  }

  for (const slot of contentSpec.slots) {
    // Detect explicit [NEED: ...] markers inside slot content
    NEED_TAG_REGEX.lastIndex = 0;
    let needMatch: RegExpExecArray | null;
    while ((needMatch = NEED_TAG_REGEX.exec(slot.content)) !== null) {
      const desc = needMatch[1]?.trim() ?? "missing evidence";
      const matchingLedgerGap = factLedger.missing_facts.find(
        (mf) => mf.need_tag === needMatch![0] || mf.affected_slots.includes(slot.slot_id),
      );
      incompleteReasons.push({
        rule_id: "FACT.NEEDS_EVIDENCE",
        gate: "fact_grounding",
        slot: slot.slot_id,
        reason: truncateString(`Slot contains unresolved evidence marker: [NEED: ${desc}]`, 240),
        unlock_path: truncateString(
          matchingLedgerGap?.unlock_path ??
            `Provide verifiable source data for '${desc}' in FactLedger or remove slot '${slot.slot_id}'.`,
          240,
        ),
      });
    }

    // Step 2: Validate every declared fact_ref exists in FactLedger
    const referencedFacts: FactItem[] = [];
    for (const ref of slot.fact_refs) {
      const fact = factMap.get(ref);
      if (!fact) {
        violations.push({
          rule_id: "FACT.INVALID_REF",
          severity: "error",
          confidence: "certain",
          gate: "fact_grounding",
          surface: contentSpec.surface,
          locale: contentSpec.locale,
          slot: slot.slot_id,
          measured: ref,
          limit: [...factMap.keys()].join(", "),
          evidence: truncateString(`Slot '${slot.slot_id}' references unknown fact '${ref}'`, 220),
          fix_hint: `Use an existing FactLedger ID (${[...factMap.keys()].join(", ")}) or record a [NEED: ...] gap.`,
        });
      } else {
        referencedFacts.push(fact);
      }
    }

    // Step 1: Detect ALL factual claims in slot content (metrics, superlatives, social proof, guarantees)
    const claims = detectClaims(slot.content, contentSpec.locale);
    if (claims.length === 0) continue;

    totalClaims += claims.length;

    if (slot.fact_refs.length === 0) {
      const firstClaim = claims[0]!;
      const ruleId =
        firstClaim.kind === "metric"
          ? "FACT.UNGROUNDED_METRIC"
          : firstClaim.kind === "superlative"
            ? "FACT.UNGROUNDED_SUPERLATIVE"
            : firstClaim.kind === "social_proof"
              ? "FACT.UNGROUNDED_SOCIAL_PROOF"
              : "FACT.UNGROUNDED_GUARANTEE";
      violations.push({
        rule_id: ruleId,
        severity: "error",
        confidence: "certain",
        gate: "fact_grounding",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: slot.slot_id,
        measured: firstClaim.evidence,
        limit: "valid fact_ref in FactLedger",
        evidence: truncateString(slot.content, 220),
        fix_hint: `Link a verified FactLedger ID in fact_refs for '${firstClaim.evidence}', or replace with [NEED: verifiable source].`,
        fact_refs_expected: [...factMap.keys()],
      });
      continue;
    }

    // Step 3: Unit-typed literal numeric anchoring (prevents unit laundering like "14x faster" citing "14 MB")
    const refClaimKeys = new Set<string>();
    for (const fact of referencedFacts) {
      for (const c of collectFactClaims(fact)) {
        refClaimKeys.add(claimKey(c.value, c.unit_class));
      }
    }

    let slotClaimMismatches = 0;
    const slotNumbers = extractNumericClaims(slot.content);
    for (const num of slotNumbers) {
      const key = claimKey(num.value, num.unit_class);
      if (referencedFacts.length > 0 && !refClaimKeys.has(key)) {
        slotClaimMismatches += 1;
        violations.push({
          rule_id: "FACT.MISMATCH_VALUE",
          severity: "error",
          confidence: "certain",
          gate: "fact_grounding",
          surface: contentSpec.surface,
          locale: contentSpec.locale,
          slot: slot.slot_id,
          measured: num.raw,
          limit: [...refClaimKeys].join(", ") || "no matching numeric value/unit in referenced facts",
          evidence: truncateString(
            `Numeric claim '${num.raw}' (${key}) does not match value/unit in referenced facts [${slot.fact_refs.join(", ")}]`,
            220,
          ),
          fix_hint: `Align '${num.raw}' and its unit with FactLedger [${slot.fact_refs.join(", ")}] or cite the matching fact ID.`,
        });
      }
    }

    // Step 4: Non-numeric superlative / social-proof / guarantee laundering guard
    for (const claim of claims) {
      if (claim.kind === "metric") continue;
      if (referencedFacts.length > 0 && !hasLexicalOverlapWithFacts(claim.evidence, referencedFacts)) {
        slotClaimMismatches += 1;
        const ruleId =
          claim.kind === "superlative"
            ? "FACT.UNGROUNDED_SUPERLATIVE"
            : claim.kind === "social_proof"
              ? "FACT.UNGROUNDED_SOCIAL_PROOF"
              : "FACT.UNGROUNDED_GUARANTEE";
        violations.push({
          rule_id: ruleId,
          severity: "error",
          confidence: "certain",
          gate: "fact_grounding",
          surface: contentSpec.surface,
          locale: contentSpec.locale,
          slot: slot.slot_id,
          measured: claim.evidence,
          limit: "supporting wording in referenced facts",
          evidence: truncateString(
            `Claim '${claim.evidence}' is not supported by referenced facts [${slot.fact_refs.join(", ")}]`,
            220,
          ),
          fix_hint: `Provide verifiable wording supporting '${claim.evidence}' in FactLedger or remove the unsupported claim.`,
        });
      }
    }

    groundedClaims += Math.max(0, claims.length - slotClaimMismatches);
  }

  return {
    violations,
    incompleteReasons,
    totalClaims,
    groundedClaims,
  };
}
