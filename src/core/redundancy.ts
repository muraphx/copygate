import type { ContentSlot, ContentSpec, Locale, Violation } from "./schemas.js";
import { truncateString } from "../shared/token-budget.js";

const STOPWORDS_EN = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
  "can", "could", "did", "do", "does", "doing", "for", "from", "had", "has",
  "have", "having", "he", "her", "here", "hers", "him", "his", "how", "i",
  "if", "in", "into", "is", "it", "its", "just", "me", "more", "most", "my",
  "no", "not", "now", "of", "on", "only", "or", "other", "our", "ours", "out",
  "over", "own", "same", "she", "should", "so", "some", "such", "than", "that",
  "the", "their", "theirs", "them", "then", "there", "these", "they", "this",
  "those", "through", "to", "too", "under", "until", "up", "very", "was", "we",
  "were", "what", "when", "where", "which", "while", "who", "why", "will",
  "with", "would", "you", "your", "yours",
]);

const STOPWORDS_PTBR = new Set([
  "a", "ao", "aos", "aquela", "aquelas", "aquele", "aqueles", "aquilo", "as",
  "ate", "com", "como", "da", "das", "de", "dela", "delas", "dele", "deles",
  "depois", "do", "dos", "e", "ela", "elas", "ele", "eles", "em", "entre",
  "era", "eram", "essa", "essas", "esse", "esses", "esta", "estao", "estas",
  "este", "estes", "eu", "foi", "fomos", "for", "foram", "ha", "isso", "isto",
  "ja", "lhe", "lhes", "mais", "mas", "me", "mesmo", "meu", "meus", "minha",
  "minhas", "muito", "na", "nao", "nas", "nem", "no", "nos", "nossa", "nossas",
  "nosso", "nossos", "num", "numa", "o", "os", "ou", "para", "pela", "pelas",
  "pelo", "pelos", "por", "qual", "quando", "que", "quem", "sao", "se", "seja",
  "sem", "sera", "serao", "seu", "seus", "so", "sobre", "somos", "sou", "sua",
  "suas", "tambem", "te", "tem", "ter", "teu", "teus", "toda", "todas", "todo",
  "todos", "tu", "tua", "tuas", "um", "uma", "umas", "uns", "voce", "voces",
]);

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function lightStem(word: string, locale: Locale): string {
  if (word.length <= 3) return word;
  if (locale === "pt-BR") {
    return word
      .replace(/(mente|coes|cao|ando|endo|indo|adores|ador|avel|ivel)$/, "")
      .replace(/(ar|er|ir)$/, "")
      .replace(/s$/, "");
  }
  return word
    .replace(/(ation|tion|sion|ment|ness|able|ible|ing|ed|ly|es)$/, "")
    .replace(/s$/, "");
}

function extractStems(text: string, locale: Locale): string[] {
  const stopwords = locale === "pt-BR" ? STOPWORDS_PTBR : STOPWORDS_EN;
  const cleaned = stripDiacritics(text.toLowerCase()).replace(/[^a-z0-9\s]/g, " ");
  const rawTokens = cleaned.split(/\s+/).filter((t) => t.length > 0);
  const stems: string[] = [];
  for (const tok of rawTokens) {
    if (stopwords.has(tok)) continue;
    const stemmed = lightStem(tok, locale);
    if (stemmed.length >= 2) {
      stems.push(stemmed);
    }
  }
  return stems;
}

function charTrigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  const s = text.replace(/\s+/g, " ").trim();
  if (s.length < 3) {
    if (s.length > 0) map.set(s, 1);
    return map;
  }
  for (let i = 0; i <= s.length - 3; i++) {
    const tri = s.slice(i, i + 3);
    map.set(tri, (map.get(tri) ?? 0) + 1);
  }
  return map;
}

function cosineMaps(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a.entries()) {
    normA += v * v;
    const bv = b.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of b.values()) {
    normB += v * v;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function computeRedundancyScore(a: string, b: string, locale: Locale): number {
  const normA = stripDiacritics(a.toLowerCase()).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const normB = stripDiacritics(b.toLowerCase()).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1.0;

  const stemsA = extractStems(a, locale);
  const stemsB = extractStems(b, locale);

  // Guard for very short strings (< 2 content stems) to avoid false positives on 1-word labels
  if (Math.min(stemsA.length, stemsB.length) < 2) {
    return normA === normB ? 1.0 : 0.0;
  }

  const setA = new Set(stemsA);
  const setB = new Set(stemsB);
  let overlap = 0;
  for (const s of setA) {
    if (setB.has(s)) overlap += 1;
  }
  const sLex = overlap / Math.min(setA.size, setB.size);

  const triA = charTrigrams(stemsA.join(" "));
  const triB = charTrigrams(stemsB.join(" "));
  const sNgram = cosineMaps(triA, triB);

  return Number((0.6 * sLex + 0.4 * sNgram).toFixed(3));
}

interface PairCheck {
  ruleId: string;
  slotA: ContentSlot;
  slotB: ContentSlot;
  warnThreshold: number;
  errorThreshold: number;
  hint: string;
}

export function evaluateRedundancy(contentSpec: ContentSpec): Violation[] {
  const violations: Violation[] = [];
  const pairs: PairCheck[] = [];
  const seenPairs = new Set<string>();

  const slotMap = new Map(contentSpec.slots.map((s) => [s.slot_id, s]));

  const addPair = (
    ruleId: string,
    slotA: ContentSlot,
    slotB: ContentSlot,
    warnThreshold: number,
    errorThreshold: number,
    hint: string,
  ): void => {
    const key = [slotA.slot_id, slotB.slot_id].sort().join("::") + "::" + ruleId;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    pairs.push({ ruleId, slotA, slotB, warnThreshold, errorThreshold, hint });
  };

  // Explicit pair_redundancy_target links
  for (const slot of contentSpec.slots) {
    if (slot.pair_redundancy_target) {
      const target = slotMap.get(slot.pair_redundancy_target);
      if (target) {
        const ruleId =
          slot.slot_type === "hero_subhead" || target.slot_type === "hero_h1"
            ? "REDUNDANCY.HERO_SUBHEAD"
            : slot.slot_type === "card_body" || target.slot_type === "card_title"
              ? "REDUNDANCY.CARD_BODY"
              : "REDUNDANCY.SECTION_LEAD";
        addPair(
          ruleId,
          target,
          slot,
          0.58,
          0.72,
          `Differentiate '${slot.slot_id}' from '${target.slot_id}' by adding concrete mechanism or evidence instead of paraphrasing.`,
        );
      }
    }
  }

  // Structural hero_h1 vs hero_subhead
  const h1Slots = contentSpec.slots.filter((s) => s.slot_type === "hero_h1");
  const subSlots = contentSpec.slots.filter((s) => s.slot_type === "hero_subhead");
  for (const h1 of h1Slots) {
    for (const sub of subSlots) {
      addPair(
        "REDUNDANCY.HERO_SUBHEAD",
        h1,
        sub,
        0.58,
        0.72,
        `Rewrite '${sub.slot_id}' to add mechanism, proof, or scope rather than repeating '${h1.slot_id}'.`,
      );
    }
  }

  // Structural card_title vs card_body (same block_id or matching prefix)
  const cardTitles = contentSpec.slots.filter((s) => s.slot_type === "card_title");
  const cardBodies = contentSpec.slots.filter((s) => s.slot_type === "card_body");
  for (const title of cardTitles) {
    const titlePrefix = title.slot_id.replace(/[._-]?title$/, "");
    for (const body of cardBodies) {
      const bodyPrefix = body.slot_id.replace(/[._-]?body$/, "");
      if (title.block_id === body.block_id && (titlePrefix === bodyPrefix || cardTitles.length === 1)) {
        addPair(
          "REDUNDANCY.CARD_BODY",
          title,
          body,
          0.60,
          0.72,
          `Make '${body.slot_id}' add proof or concrete mechanism instead of echoing '${title.slot_id}'.`,
        );
      }
    }
  }

  // Sibling card titles
  for (let i = 0; i < cardTitles.length; i++) {
    for (let j = i + 1; j < cardTitles.length; j++) {
      addPair(
        "REDUNDANCY.CARD_SIBLINGS",
        cardTitles[i]!,
        cardTitles[j]!,
        0.65,
        0.80,
        `Differentiate sibling cards '${cardTitles[i]!.slot_id}' and '${cardTitles[j]!.slot_id}' so each conveys a distinct job.`,
      );
    }
  }

  // Nav item collisions
  const navItems = contentSpec.slots.filter((s) => s.slot_type === "nav_item");
  for (let i = 0; i < navItems.length; i++) {
    for (let j = i + 1; j < navItems.length; j++) {
      addPair(
        "REDUNDANCY.NAV_DUPLICATE",
        navItems[i]!,
        navItems[j]!,
        0.70,
        0.85,
        `Remove or rename overlapping navigation labels '${navItems[i]!.slot_id}' and '${navItems[j]!.slot_id}'.`,
      );
    }
  }

  // Section heading vs lead in same block
  const secH2s = contentSpec.slots.filter((s) => s.slot_type === "section_h2");
  const secLeads = contentSpec.slots.filter((s) => s.slot_type === "section_lead");
  for (const h2 of secH2s) {
    for (const lead of secLeads) {
      if (h2.block_id === lead.block_id) {
        addPair(
          "REDUNDANCY.SECTION_LEAD",
          h2,
          lead,
          0.62,
          0.75,
          `Have '${lead.slot_id}' supply evidence or specifics instead of repeating '${h2.slot_id}'.`,
        );
      }
    }
  }

  for (const pair of pairs) {
    const score = computeRedundancyScore(
      pair.slotA.content,
      pair.slotB.content,
      contentSpec.locale,
    );
    const isError =
      pair.ruleId === "REDUNDANCY.NAV_DUPLICATE"
        ? score >= pair.errorThreshold
        : score > pair.errorThreshold;
    const isWarn = !isError && score > pair.warnThreshold;

    if (isError || isWarn) {
      violations.push({
        rule_id: pair.ruleId,
        severity: isError ? "error" : "warning",
        confidence: isError ? "certain" : "contextual",
        gate: "redundancy",
        surface: contentSpec.surface,
        locale: contentSpec.locale,
        slot: pair.slotB.slot_id,
        measured: score,
        limit: pair.errorThreshold,
        evidence: truncateString(
          `'${pair.slotA.content}' <-> '${pair.slotB.content}' (score=${score})`,
          220,
        ),
        fix_hint: truncateString(pair.hint, 240),
      });
    }
  }

  return violations;
}
