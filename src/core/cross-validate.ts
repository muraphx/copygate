import { createHash } from "node:crypto";
import type { ContentSpec, FactLedger, IASpec, Violation } from "./schemas.js";

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

export function computeContentHash(spec: ContentSpec): string {
  const orderedSlots = [...spec.slots]
    .sort((a, b) => a.slot_id.localeCompare(b.slot_id))
    .map((s) => ({
      slot_id: s.slot_id,
      content: s.content,
      a11y_semantics: s.a11y_semantics,
    }));

  const payload = JSON.stringify(canonicalize(orderedSlots));
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function freezeContentSpec(spec: ContentSpec): Readonly<ContentSpec> {
  const hash = computeContentHash(spec);
  const locked: ContentSpec = {
    ...spec,
    locked: true,
    content_hash: hash,
  };
  return deepFreeze(locked);
}

function deepFreeze<T>(obj: T): Readonly<T> {
  if (obj && typeof obj === "object") {
    Object.freeze(obj);
    for (const val of Object.values(obj as Record<string, unknown>)) {
      if (val && typeof val === "object" && !Object.isFrozen(val)) {
        deepFreeze(val);
      }
    }
  }
  return obj;
}

export interface CrossValidationInput {
  factLedger: FactLedger;
  iaSpec: IASpec;
  contentSpec: ContentSpec;
}

export function crossValidateSpecs(input: CrossValidationInput): Violation[] {
  const { factLedger, iaSpec, contentSpec } = input;
  const violations: Violation[] = [];
  const surface = contentSpec.surface;
  const locale = contentSpec.locale;

  if (iaSpec.ledger_id !== factLedger.ledger_id) {
    violations.push({
      rule_id: "SCHEMA.CROSS.LEDGER_ID_MISMATCH",
      severity: "error",
      confidence: "certain",
      gate: "schema",
      surface,
      locale,
      slot: "ia_spec.ledger_id",
      measured: iaSpec.ledger_id,
      limit: factLedger.ledger_id,
      evidence: `IASpec.ledger_id (${iaSpec.ledger_id}) != FactLedger.ledger_id (${factLedger.ledger_id})`,
      fix_hint: `Set IASpec.ledger_id to '${factLedger.ledger_id}'.`,
    });
  }

  if (contentSpec.ledger_id !== factLedger.ledger_id) {
    violations.push({
      rule_id: "SCHEMA.CROSS.LEDGER_ID_MISMATCH",
      severity: "error",
      confidence: "certain",
      gate: "schema",
      surface,
      locale,
      slot: "content_spec.ledger_id",
      measured: contentSpec.ledger_id,
      limit: factLedger.ledger_id,
      evidence: `ContentSpec.ledger_id (${contentSpec.ledger_id}) != FactLedger.ledger_id (${factLedger.ledger_id})`,
      fix_hint: `Set ContentSpec.ledger_id to '${factLedger.ledger_id}'.`,
    });
  }

  if (contentSpec.ia_id !== iaSpec.ia_id) {
    violations.push({
      rule_id: "SCHEMA.CROSS.IA_ID_MISMATCH",
      severity: "error",
      confidence: "certain",
      gate: "schema",
      surface,
      locale,
      slot: "content_spec.ia_id",
      measured: contentSpec.ia_id,
      limit: iaSpec.ia_id,
      evidence: `ContentSpec.ia_id (${contentSpec.ia_id}) != IASpec.ia_id (${iaSpec.ia_id})`,
      fix_hint: `Set ContentSpec.ia_id to '${iaSpec.ia_id}'.`,
    });
  }

  if (iaSpec.surface !== factLedger.surface || contentSpec.surface !== factLedger.surface) {
    violations.push({
      rule_id: "SCHEMA.CROSS.SURFACE_MISMATCH",
      severity: "error",
      confidence: "certain",
      gate: "schema",
      surface,
      locale,
      slot: "surface",
      measured: `${factLedger.surface}/${iaSpec.surface}/${contentSpec.surface}`,
      limit: factLedger.surface,
      evidence: "surface differs across FactLedger, IASpec, and ContentSpec",
      fix_hint: `Align all three artifacts to surface '${factLedger.surface}'.`,
    });
  }

  if (iaSpec.locale !== factLedger.locale || contentSpec.locale !== factLedger.locale) {
    violations.push({
      rule_id: "SCHEMA.CROSS.LOCALE_MISMATCH",
      severity: "error",
      confidence: "certain",
      gate: "schema",
      surface,
      locale,
      slot: "locale",
      measured: `${factLedger.locale}/${iaSpec.locale}/${contentSpec.locale}`,
      limit: factLedger.locale,
      evidence: "locale differs across FactLedger, IASpec, and ContentSpec",
      fix_hint: `Align all three artifacts to locale '${factLedger.locale}'.`,
    });
  }

  const factIds = new Set(factLedger.facts.map((f) => f.id));
  for (const block of iaSpec.priority_guide) {
    for (const ref of block.required_fact_refs) {
      if (!factIds.has(ref)) {
        violations.push({
          rule_id: "FACT.INVALID_REF",
          severity: "error",
          confidence: "certain",
          gate: "fact_grounding",
          surface,
          locale,
          slot: block.block_id,
          measured: ref,
          limit: [...factIds].join(", "),
          evidence: `IASpec block '${block.block_id}' references unknown fact '${ref}'`,
          fix_hint: `Reference an existing FactLedger ID (${[...factIds].join(", ")}) or record a [NEED: ...] gap.`,
        });
      }
    }
  }

  const blockMap = new Map(iaSpec.priority_guide.map((b) => [b.block_id, b]));
  for (const slot of contentSpec.slots) {
    const block = blockMap.get(slot.block_id);
    if (!block) {
      violations.push({
        rule_id: "SCHEMA.CROSS.UNKNOWN_BLOCK_ID",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface,
        locale,
        slot: slot.slot_id,
        measured: slot.block_id,
        limit: iaSpec.priority_guide.map((b) => b.block_id).join(", "),
        evidence: `Slot '${slot.slot_id}' references undeclared block_id '${slot.block_id}'`,
        fix_hint: `Assign block_id to an active block in IASpec.priority_guide.`,
      });
    } else if (block.medium === "remove") {
      violations.push({
        rule_id: "SCHEMA.CROSS.REMOVED_BLOCK_USED",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface,
        locale,
        slot: slot.slot_id,
        measured: block.block_id,
        limit: "medium !== 'remove'",
        evidence: `Slot '${slot.slot_id}' belongs to block '${block.block_id}' marked medium='remove'`,
        fix_hint: `Delete slot '${slot.slot_id}' or change block medium in IASpec.`,
      });
    }
  }

  // Situation C: locked_scope_slots must remain present in ContentSpec
  if (factLedger.locked_scope_slots.length > 0) {
    const presentSlots = new Set(contentSpec.slots.map((s) => s.slot_id));
    for (const lockedSlot of factLedger.locked_scope_slots) {
      if (!presentSlots.has(lockedSlot)) {
        violations.push({
          rule_id: "SCOPE.LOCKED_SLOT_MUTATED",
          severity: "error",
          confidence: "certain",
          gate: "schema",
          surface,
          locale,
          slot: lockedSlot,
          measured: "missing",
          limit: "present and unchanged",
          evidence: `Locked scope slot '${lockedSlot}' was removed during point edit`,
          fix_hint: `Restore '${lockedSlot}' unchanged inside ContentSpec.slots.`,
        });
      }
    }
  }

  return violations;
}
