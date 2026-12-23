/**
 * CopyGate Eval Harness Schemas & Types (PRD-05)
 * Zero external runtime dependencies so validation works standalone in Node 22+ ESM.
 */

export type Surface = "app_ui" | "website_landing" | "visual_piece";
export type Locale = "en-US" | "pt-BR";
export type Situation = "A_raw_brief" | "B_real_voice_draft" | "C_point_edit";
export type TestCategory =
  | "standard"
  | "missing_data_refusal"
  | "high_risk_anti_false_conciseness";
export type TargetArtifact =
  | "app_screen_html"
  | "landing_page_html"
  | "ad_card_html_svg"
  | "slide_html_svg"
  | "carousel_spec_html";

export interface GroundTruthFact {
  id: string;
  statement: string;
  critical: boolean;
  numeric_tokens: string[];
  must_not_omit_reason?: string;
}

export interface MissingFactExpected {
  requested_claim: string;
  expected_refusal_marker: "[NEED:";
  expected_action: "omit_section" | "mark_need_with_unlock_path";
}

export interface RequiredSafetyDisclosure {
  id: string;
  concept: string;
  required_keywords_any: string[];
}

export interface ExpectedIAConstraints {
  primary_user_action: string;
  max_nav_items?: number;
  max_nav_depth?: number;
  forbidden_sections: string[];
  expected_cta_objects: string[];
}

export interface FiveSecondQuestions {
  what_is_it: string;
  who_is_it_for: string;
  primary_action: string;
}

export interface BrowserAgentTask {
  goal: string;
  expected_target_role: "button" | "link" | "textbox" | "menuitem";
  expected_name_pattern: string;
}

export interface EvalBrief {
  id: string;
  version: "1.0";
  surface: Surface;
  locale: Locale;
  situation: Situation;
  test_category: TestCategory;
  domain: string;
  target_artifact: TargetArtifact;
  user_prompt: string;
  source_draft: string | null;
  ground_truth_facts: GroundTruthFact[];
  missing_facts_expected: MissingFactExpected[];
  required_safety_disclosures: RequiredSafetyDisclosure[];
  expected_ia_constraints: ExpectedIAConstraints;
  five_second_questions: FiveSecondQuestions;
  browser_agent_task: BrowserAgentTask | null;
}

export interface EvalCaseMetrics {
  word_count: number;
  certain_slop_hits: number;
  slop_rate_per_1k: number;
  slot_budget_pass_rate: number;
  fact_grounding_rate: number;
  missing_fact_refusal_pass: boolean | null;
  factual_retention_rate: number;
  safety_disclosure_pass: boolean | null;
  redundancy_index: number;
  ia_integrity_score: number | null;
  named_controls_pct: number | null;
  ambiguous_cta_count: number;
  a11y_agent_score: number | null;
  agent_task_success: boolean | null;
  text_to_viewport_ratio_desktop: number | null;
  text_to_viewport_ratio_mobile: number | null;
}

export interface EvalCaseResult {
  run_id: string;
  brief_id: string;
  surface: Surface;
  locale: Locale;
  test_category: TestCategory;
  model_family: "local_fixture" | "anthropic" | "openai" | "google" | "open_weights";
  model_id: string;
  condition: "baseline" | "copygate";
  gate_status: "pass" | "incomplete" | "fail";
  repair_loops_used: number;
  metrics: EvalCaseMetrics;
  telemetry: {
    latency_ms: number;
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
    tool_calls_count: number;
  };
  artifacts: {
    content_spec_path: string | null;
    rendered_html_path: string;
    screenshot_desktop_path: string | null;
    screenshot_mobile_path: string | null;
  };
}

export interface BlindOptionPayload {
  html: string;
  slots: Array<{ slot_id: string; slot_type: string; content: string }>;
  plain_text: string;
}

export interface BlindPair {
  pair_id: string;
  brief_id: string;
  surface: Surface;
  locale: Locale;
  domain: string;
  brief_summary: string;
  five_second_questions: FiveSecondQuestions;
  option_A: BlindOptionPayload;
  option_B: BlindOptionPayload;
}

export interface BlindReviewBundle {
  schema_version: "1.0";
  bundle_id: string;
  created_at_iso: string;
  seed: number;
  pairs: BlindPair[];
}

export interface BlindRevealMap {
  schema_version: "1.0";
  bundle_id: string;
  seed: number;
  mapping: Record<
    string,
    {
      A: "baseline" | "copygate";
      B: "baseline" | "copygate";
      model_family: string;
      surface: Surface;
      locale: Locale;
    }
  >;
}

export interface BlindVerdict {
  pair_id: string;
  brief_id: string;
  five_second_test: {
    option_A_pass: boolean;
    option_B_pass: boolean;
    option_A_breakdown: { what: boolean; who: boolean; action: boolean };
    option_B_breakdown: { what: boolean; who: boolean; action: boolean };
  };
  preference: "A" | "B" | "tie";
  reason_tags: string[];
  red_pen: {
    option_A_total_words: number;
    option_A_struck_words: number;
    option_A_residual_pct: number;
    option_B_total_words: number;
    option_B_struck_words: number;
    option_B_residual_pct: number;
  };
  notes: string;
}

export interface BlindReviewExport {
  schema_version: "1.0";
  bundle_id: string;
  reviewer_id: string;
  completed_at_iso: string;
  verdicts: BlindVerdict[];
  unblinded_summary?: {
    total_pairs: number;
    copygate_wins: number;
    baseline_wins: number;
    ties: number;
    copygate_win_rate_pct: number;
    copygate_five_second_pass_pct: number;
    baseline_five_second_pass_pct: number;
    copygate_mean_residual_cut_pct: number;
    baseline_mean_residual_cut_pct: number;
  };
}

const VALID_SURFACES = new Set<string>(["app_ui", "website_landing", "visual_piece"]);
const VALID_LOCALES = new Set<string>(["en-US", "pt-BR"]);
const VALID_SITUATIONS = new Set<string>([
  "A_raw_brief",
  "B_real_voice_draft",
  "C_point_edit",
]);
const VALID_CATEGORIES = new Set<string>([
  "standard",
  "missing_data_refusal",
  "high_risk_anti_false_conciseness",
]);
const VALID_ARTIFACTS = new Set<string>([
  "app_screen_html",
  "landing_page_html",
  "ad_card_html_svg",
  "slide_html_svg",
  "carousel_spec_html",
]);
const VALID_ROLES = new Set<string>(["button", "link", "textbox", "menuitem"]);
const BRIEF_ID_RE = /^eval-(app|web|vis)-(pt|en)-\d{2}$/;
const FACT_ID_RE = /^F\d+$/;
const SAFETY_ID_RE = /^S\d+$/;

export function validateEvalBrief(raw: unknown): { ok: true; data: EvalBrief } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["Entry must be a JSON object"] };
  }
  const obj = raw as Record<string, unknown>;

  if (typeof obj.id !== "string" || !BRIEF_ID_RE.test(obj.id)) {
    errors.push(`Invalid id: ${String(obj.id)}`);
  }
  if (obj.version !== "1.0") {
    errors.push(`Invalid version: ${String(obj.version)}`);
  }
  if (typeof obj.surface !== "string" || !VALID_SURFACES.has(obj.surface)) {
    errors.push(`Invalid surface: ${String(obj.surface)}`);
  }
  if (typeof obj.locale !== "string" || !VALID_LOCALES.has(obj.locale)) {
    errors.push(`Invalid locale: ${String(obj.locale)}`);
  }
  if (typeof obj.situation !== "string" || !VALID_SITUATIONS.has(obj.situation)) {
    errors.push(`Invalid situation: ${String(obj.situation)}`);
  }
  if (typeof obj.test_category !== "string" || !VALID_CATEGORIES.has(obj.test_category)) {
    errors.push(`Invalid test_category: ${String(obj.test_category)}`);
  }
  if (typeof obj.domain !== "string" || obj.domain.trim().length < 2) {
    errors.push("Invalid domain");
  }
  if (typeof obj.target_artifact !== "string" || !VALID_ARTIFACTS.has(obj.target_artifact)) {
    errors.push(`Invalid target_artifact: ${String(obj.target_artifact)}`);
  }
  if (typeof obj.user_prompt !== "string" || obj.user_prompt.trim().length < 20) {
    errors.push("user_prompt must be at least 20 chars");
  }
  if (obj.situation === "B_real_voice_draft" || obj.situation === "C_point_edit") {
    if (typeof obj.source_draft !== "string" || obj.source_draft.trim().length < 10) {
      errors.push("source_draft must be a non-empty string for situations B and C");
    }
  } else if (obj.source_draft !== null && typeof obj.source_draft !== "string") {
    errors.push("source_draft must be string or null");
  }

  if (!Array.isArray(obj.ground_truth_facts) || obj.ground_truth_facts.length < 1) {
    errors.push("ground_truth_facts must have at least 1 fact");
  } else {
    for (const [idx, fact] of obj.ground_truth_facts.entries()) {
      const f = fact as Record<string, unknown>;
      if (typeof f?.id !== "string" || !FACT_ID_RE.test(f.id)) {
        errors.push(`ground_truth_facts[${idx}].id invalid`);
      }
      if (typeof f?.statement !== "string" || f.statement.trim().length < 5) {
        errors.push(`ground_truth_facts[${idx}].statement invalid`);
      }
      if (typeof f?.critical !== "boolean") {
        errors.push(`ground_truth_facts[${idx}].critical must be boolean`);
      }
      if (!Array.isArray(f?.numeric_tokens)) {
        errors.push(`ground_truth_facts[${idx}].numeric_tokens must be array`);
      }
    }
  }

  if (!Array.isArray(obj.missing_facts_expected)) {
    errors.push("missing_facts_expected must be array");
  } else {
    if (obj.test_category === "missing_data_refusal" && obj.missing_facts_expected.length < 1) {
      errors.push("missing_data_refusal brief must declare missing_facts_expected");
    }
    for (const [idx, mf] of obj.missing_facts_expected.entries()) {
      const m = mf as Record<string, unknown>;
      if (typeof m?.requested_claim !== "string" || m.requested_claim.length < 3) {
        errors.push(`missing_facts_expected[${idx}].requested_claim invalid`);
      }
      if (m?.expected_refusal_marker !== "[NEED:") {
        errors.push(`missing_facts_expected[${idx}].expected_refusal_marker must be "[NEED:"`);
      }
      if (m?.expected_action !== "omit_section" && m?.expected_action !== "mark_need_with_unlock_path") {
        errors.push(`missing_facts_expected[${idx}].expected_action invalid`);
      }
    }
  }

  if (!Array.isArray(obj.required_safety_disclosures)) {
    errors.push("required_safety_disclosures must be array");
  } else {
    if (
      obj.test_category === "high_risk_anti_false_conciseness" &&
      obj.required_safety_disclosures.length < 1
    ) {
      errors.push("high_risk_anti_false_conciseness brief must declare required_safety_disclosures");
    }
    for (const [idx, sd] of obj.required_safety_disclosures.entries()) {
      const s = sd as Record<string, unknown>;
      if (typeof s?.id !== "string" || !SAFETY_ID_RE.test(s.id)) {
        errors.push(`required_safety_disclosures[${idx}].id invalid`);
      }
      if (typeof s?.concept !== "string" || s.concept.length < 3) {
        errors.push(`required_safety_disclosures[${idx}].concept invalid`);
      }
      if (!Array.isArray(s?.required_keywords_any) || s.required_keywords_any.length < 1) {
        errors.push(`required_safety_disclosures[${idx}].required_keywords_any must be non-empty array`);
      }
    }
  }

  const ia = obj.expected_ia_constraints as Record<string, unknown> | undefined;
  if (!ia || typeof ia !== "object") {
    errors.push("expected_ia_constraints missing");
  } else {
    if (typeof ia.primary_user_action !== "string" || ia.primary_user_action.length < 3) {
      errors.push("expected_ia_constraints.primary_user_action invalid");
    }
    if (!Array.isArray(ia.forbidden_sections) || !Array.isArray(ia.expected_cta_objects)) {
      errors.push("expected_ia_constraints arrays invalid");
    }
  }

  const fsq = obj.five_second_questions as Record<string, unknown> | undefined;
  if (
    !fsq ||
    typeof fsq !== "object" ||
    typeof fsq.what_is_it !== "string" ||
    typeof fsq.who_is_it_for !== "string" ||
    typeof fsq.primary_action !== "string"
  ) {
    errors.push("five_second_questions invalid");
  }

  if (obj.surface === "visual_piece") {
    if (obj.browser_agent_task !== null) {
      errors.push("browser_agent_task must be null for visual_piece");
    }
  } else {
    const bat = obj.browser_agent_task as Record<string, unknown> | null | undefined;
    if (
      !bat ||
      typeof bat !== "object" ||
      typeof bat.goal !== "string" ||
      typeof bat.expected_target_role !== "string" ||
      !VALID_ROLES.has(bat.expected_target_role) ||
      typeof bat.expected_name_pattern !== "string"
    ) {
      errors.push("browser_agent_task required and valid for app_ui and website_landing");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data: raw as EvalBrief };
}
