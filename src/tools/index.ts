import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  LocaleSchema,
  SurfaceSchema,
  type Locale,
  type Surface,
  type VerificationReport,
} from "../core/schemas.js";
import { loadBudgets, resolveSlotBudget } from "../core/budget-gate.js";
import { runFastGate } from "../core/verifier.js";
import { hybridSearch } from "../db/search.js";
import { runRenderAudit } from "../audit/playwright-audit.js";
import { enforceTokenBudget, estimateTokens } from "../shared/token-budget.js";

// ---------------------------------------------------------------------------
// Tool 1: get_ia_blueprint
// ---------------------------------------------------------------------------

export const GetIABlueprintInputSchema = z.object({
  surface: SurfaceSchema,
  domain: z
    .string()
    .min(2)
    .max(64)
    .describe("Product or business domain (for example: b2b_saas_devtools, fintech_checkout, paid_social_ad)."),
  locale: LocaleSchema.default("en-US").describe("Target language pack: en-US (default) or pt-BR."),
  goal: z
    .string()
    .max(160)
    .optional()
    .describe("Single user goal for this screen, page, or visual asset."),
});

export type GetIABlueprintInput = z.infer<typeof GetIABlueprintInputSchema>;

export function handleGetIABlueprint(rawInput: GetIABlueprintInput): Record<string, unknown> {
  const start = performance.now();
  const input = GetIABlueprintInputSchema.parse(rawInput);

  const bySurface: Record<
    Surface,
    {
      ia_constraints: Record<string, unknown>;
      priority_guide_template: Array<Record<string, unknown>>;
      default_excluded_sections: string[];
      required_ia_spec_fields: string[];
    }
  > = {
    website_landing: {
      ia_constraints: {
        min_primary_nav_items: 3,
        max_primary_nav_items: 7,
        max_nav_depth: 2,
        max_h1_count: 1,
        single_page_goal_required: true,
      },
      priority_guide_template: [
        { rank: 1, block_id: "hero", purpose: "Falsifiable value thesis + concrete primary CTA", recommended_medium: "text" },
        { rank: 2, block_id: "proof_demo", purpose: "Concrete mechanism, live output, or grounded metric", recommended_medium: "interactive" },
        { rank: 3, block_id: "how_it_works", purpose: "Compact capability breakdown tied to FactLedger", recommended_medium: "diagram_table" },
        { rank: 4, block_id: "pricing_cta", purpose: "Explicit terms, limits, and final action", recommended_medium: "metric" },
      ],
      default_excluded_sections: [
        "decorative_badge_pill_above_h1",
        "symmetric_3_card_generic_benefits",
        "unverified_logo_wall_or_fake_stats",
        "redundant_newsletter_footer_pitch",
      ],
      required_ia_spec_fields: ["primary_goal", "priority_guide", "excluded_sections", "nav_tree"],
    },
    app_ui: {
      ia_constraints: {
        min_primary_nav_items: 3,
        max_primary_nav_items: 7,
        max_nav_depth: 2,
        max_h1_count: 1,
        ooux_objects_required: true,
      },
      priority_guide_template: [
        { rank: 1, block_id: "task_header", purpose: "Page title naming domain object + primary action", recommended_medium: "text" },
        { rank: 2, block_id: "primary_workspace", purpose: "Core object list, form, or interactive control", recommended_medium: "interactive" },
        { rank: 3, block_id: "state_feedback", purpose: "Empty state, inline validation error, or destructive confirmation", recommended_medium: "text" },
      ],
      default_excluded_sections: [
        "marketing_tagline_in_app_chrome",
        "obvious_helper_restating_field_label",
        "redundant_onboarding_carousel_wall",
      ],
      required_ia_spec_fields: ["primary_goal", "ooux_objects", "priority_guide", "excluded_sections"],
    },
    visual_piece: {
      ia_constraints: {
        nav_tree_allowed: false,
        max_typographic_levels: 3,
        three_second_scan_required: true,
        total_words_cap_ad_poster: 15,
        total_words_cap_slide: 25,
      },
      priority_guide_template: [
        { rank: 1, block_id: "anchor_headline", purpose: "Single dominant perceptual thesis (level 1)", recommended_medium: "text" },
        { rank: 2, block_id: "grounded_proof", purpose: "One verifiable data callout or visual proof (level 2)", recommended_medium: "metric" },
        { rank: 3, block_id: "action_stamp", purpose: "Single 2-3 word action stamp or brand mark (level 3)", recommended_medium: "text" },
      ],
      default_excluded_sections: [
        "paragraph_wall_over_image",
        "bullet_list_with_3_plus_claims",
        "secondary_competing_cta",
      ],
      required_ia_spec_fields: ["primary_goal", "visual_subformat", "priority_guide", "excluded_sections"],
    },
  };

  const tpl = bySurface[input.surface];
  const result: Record<string, unknown> = {
    surface: input.surface,
    locale: input.locale,
    domain: input.domain,
    ...(input.goal ? { goal: input.goal } : {}),
    ...tpl,
    meta: {
      tool: "get_ia_blueprint",
      duration_ms: Math.max(0, Math.round((performance.now() - start) * 100) / 100),
      estimated_tokens: 0,
      truncated_count: 0,
    },
  };

  (result.meta as Record<string, unknown>).estimated_tokens = estimateTokens(result);
  return result;
}

// ---------------------------------------------------------------------------
// Tool 2: get_slot_contract
// ---------------------------------------------------------------------------

export const GetSlotContractInputSchema = z.object({
  surface: SurfaceSchema,
  locale: LocaleSchema.default("en-US").describe("Target locale pack: en-US (default) or pt-BR."),
  slots: z
    .array(z.string().min(1).max(64))
    .max(20)
    .optional()
    .describe("Optional subset of slot types to return for tighter token budgets."),
});

export type GetSlotContractInput = z.infer<typeof GetSlotContractInputSchema>;

export function handleGetSlotContract(rawInput: GetSlotContractInput): Record<string, unknown> {
  const start = performance.now();
  const input = GetSlotContractInputSchema.parse(rawInput);
  const { config } = loadBudgets();
  const surfaceCfg = config.surfaces[input.surface];

  const requestedKeys =
    input.slots && input.slots.length > 0
      ? input.slots
      : Object.keys(surfaceCfg.slots);

  const slotsOut: Record<string, Record<string, unknown>> = {};
  for (const key of requestedKeys) {
    const resolved = resolveSlotBudget(config, input.surface, key, input.locale);
    if (resolved) {
      slotsOut[key] = {
        canonical_slot: resolved.resolvedType,
        min_words: resolved.rule.min_words,
        max_words: resolved.rule.max_words,
        max_chars: resolved.effectiveMaxChars,
        pattern: resolved.rule.pattern ?? "concrete_verifiable_copy",
      };
    }
  }

  const surfaceRules: Record<Surface, string[]> = {
    app_ui: [
      "Assign one job per string; omit explanatory prose when UI state already communicates it.",
      "Ban generic labels ('Learn more', 'Click here', 'Submit', 'Saiba mais', 'Continuar').",
      "Never trim safety warnings, error causes, or destructive consequences (anti-false-conciseness).",
    ],
    website_landing: [
      "State one verifiable argument per section backed by FactLedger IDs.",
      "Hero subhead and card bodies must add mechanism or proof, never paraphrase their headings (redundancy <= 0.72).",
      "Replace missing proof with [NEED: ...] rather than inventing stats or social proof.",
    ],
    visual_piece: [
      "Enforce the 3-second rule: 1 idea, max 3 typographic levels, <= 15 words for ads/posters or <= 25 words for slides.",
      "Every numeric callout requires a matching fact_ref in FactLedger.",
      "Omit support_line whenever the headline carries the message alone.",
    ],
  };

  const result: Record<string, unknown> = {
    surface: input.surface,
    locale: input.locale,
    locale_char_multiplier: config.locale_char_multiplier[input.locale] ?? 1.0,
    ...(surfaceCfg.totals ? { surface_totals: surfaceCfg.totals } : {}),
    slots: slotsOut,
    surface_rules: surfaceRules[input.surface],
    a11y_requirements: {
      unique_accessible_names: true,
      verb_object_cta: true,
      sentence_case: true,
      semantic_html_only: true,
    },
    meta: {
      tool: "get_slot_contract",
      duration_ms: Math.max(0, Math.round((performance.now() - start) * 100) / 100),
      estimated_tokens: 0,
      truncated_count: 0,
    },
  };

  (result.meta as Record<string, unknown>).estimated_tokens = estimateTokens(result);
  return result;
}

// ---------------------------------------------------------------------------
// Tool 3: retrieve_examples
// ---------------------------------------------------------------------------

export const RetrieveExamplesInputSchema = z.object({
  surface: SurfaceSchema,
  slot: z.string().min(1).max(64).optional().describe("Target slot type (for example: hero_h1, error_message, headline)."),
  locale: LocaleSchema.default("en-US").describe("Target locale pack: en-US (default) or pt-BR."),
  query: z.string().min(2).max(240).describe("Short semantic query describing product context, domain, or task."),
  label: z
    .enum(["counterfactual", "no_slop", "no_slop_rule", "slop", "paired_rewrite", "missing_fact_refusal", "false_conciseness"])
    .optional()
    .describe("Optional corpus label filter."),
  limit: z.number().int().min(1).max(6).default(4).describe("Maximum number of examples to retrieve (1 to 6)."),
  include_guidelines: z
    .boolean()
    .default(true)
    .describe("Include up to 2 atomic guidelines from open design systems."),
});

export type RetrieveExamplesInput = z.infer<typeof RetrieveExamplesInputSchema>;

export async function handleRetrieveExamples(
  rawInput: RetrieveExamplesInput,
  dbPath?: string,
): Promise<Record<string, unknown>> {
  const start = performance.now();
  const input = RetrieveExamplesInputSchema.parse(rawInput);

  const mainSearch = await hybridSearch({
    query: input.query,
    surface: input.surface,
    locale: input.locale,
    slot: input.slot,
    label: input.label,
    layers: input.label ? undefined : ["D", "C_empirical", "C_open_dataset"],
    limit: input.limit,
    maxTokens: input.include_guidelines ? 1150 : 1450,
    dbPath,
  });

  let guidelines: Array<Record<string, unknown>> = [];
  if (input.include_guidelines) {
    const gSearch = await hybridSearch({
      query: input.query,
      surface: input.surface,
      locale: "en-US", // Layer A open design system guidelines are English-first
      slot: input.slot,
      layers: ["A"],
      limit: 2,
      maxTokens: 320,
      dbPath,
    });
    guidelines = gSearch.hits.map((h) => ({
      id: h.id,
      slot: h.slot,
      source: h.payload.source_system ?? h.domain,
      rule: h.payload.rule,
      do_example: h.payload.do_example ?? null,
    }));
  }

  const examples = mainSearch.hits.map((h) => ({
    id: h.id,
    layer: h.layer,
    record_type: h.record_type,
    label: h.label,
    slot: h.slot,
    domain: h.domain,
    rrf_score: h.rrf_score,
    ...h.payload,
  }));

  const rawResult: Record<string, unknown> = {
    query_meta: {
      surface: input.surface,
      slot: input.slot ?? "any",
      locale: input.locale,
      retrieval: mainSearch.retrieval_mode,
      filter_level_used: mainSearch.filter_level_used,
    },
    examples,
    guidelines,
    meta: {
      tool: "retrieve_examples",
      duration_ms: Math.max(0, Math.round((performance.now() - start) * 100) / 100),
      estimated_tokens: 0,
      truncated_count: mainSearch.truncated ? 1 : 0,
    },
  };

  return enforceTokenBudget(rawResult, "examples", 1500);
}

// ---------------------------------------------------------------------------
// Tool 4: lint_content_spec
// ---------------------------------------------------------------------------

export const LintContentSpecInputSchema = z.object({
  fact_ledger: z
    .record(z.string(), z.unknown())
    .describe("Canonical FactLedger JSON (F1..Fn) conforming to fact-ledger.schema.json."),
  ia_spec: z
    .record(z.string(), z.unknown())
    .describe("Canonical IASpec JSON with priority_guide and excluded_sections."),
  content_spec: z
    .record(z.string(), z.unknown())
    .describe("Canonical ContentSpec JSON with slots, budgets, fact_refs, and a11y_semantics."),
  max_violations: z
    .number()
    .int()
    .min(1)
    .max(30)
    .default(15)
    .describe("Maximum violations returned in response to stay within token budget."),
  strict_passive: z
    .boolean()
    .default(false)
    .describe("Escalate actorless passive warnings to errors across all slots."),
});

export type LintContentSpecInput = z.infer<typeof LintContentSpecInputSchema>;

export function handleLintContentSpec(rawInput: LintContentSpecInput): VerificationReport {
  const input = LintContentSpecInputSchema.parse(rawInput);
  return runFastGate({
    factLedger: input.fact_ledger,
    iaSpec: input.ia_spec,
    contentSpec: input.content_spec,
    options: {
      strictPassive: input.strict_passive,
      maxViolations: input.max_violations,
      maxTokens: 1000,
      toolName: "lint_content_spec",
    },
  });
}

// ---------------------------------------------------------------------------
// Tool 5: audit_rendered_ui
// ---------------------------------------------------------------------------

export const AuditRenderedUIInputSchema = z
  .object({
    url: z
      .string()
      .url()
      .optional()
      .describe("HTTP/HTTPS URL to render and audit (SSRF protected). Mutually exclusive with html."),
    html: z
      .string()
      .max(524_288)
      .optional()
      .describe("Inline HTML document or fragment (<= 512 KB) audited offline in a JS-disabled sandbox."),
    surface: SurfaceSchema.default("website_landing").describe("Surface being audited."),
    locale: LocaleSchema.default("en-US").describe("Locale pack for generic CTA and label checks."),
    viewports: z
      .array(z.enum(["1440x900", "390x844"]))
      .min(1)
      .max(2)
      .default(["1440x900", "390x844"])
      .describe("Desktop and mobile viewports to measure."),
    content_spec: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Optional locked ContentSpec JSON to detect renderer text drift and undeclared blocks."),
    allow_local: z
      .boolean()
      .default(false)
      .describe("Allow auditing loopback URLs in local CLI/stdio mode (always disabled in remote VPS mode)."),
  })
  .refine((v) => Boolean(v.url) !== Boolean(v.html), {
    message: "Provide exactly one of 'url' or 'html'.",
  });

export type AuditRenderedUIInput = z.infer<typeof AuditRenderedUIInputSchema>;

export async function handleAuditRenderedUI(
  rawInput: AuditRenderedUIInput,
): Promise<VerificationReport> {
  const input = AuditRenderedUIInputSchema.parse(rawInput);
  return runRenderAudit({
    url: input.url,
    html: input.html,
    surface: input.surface,
    locale: input.locale,
    viewports: input.viewports,
    contentSpec: input.content_spec,
    allowLocal: input.allow_local,
    mode: "render",
    maxTokens: 2000,
  });
}

// ---------------------------------------------------------------------------
// Tool 6: check_agent_operability
// ---------------------------------------------------------------------------

export const CheckAgentOperabilityInputSchema = z
  .object({
    url: z
      .string()
      .url()
      .optional()
      .describe("HTTP/HTTPS URL to inspect via Accessibility Tree (SSRF protected). Mutually exclusive with html."),
    html: z
      .string()
      .max(524_288)
      .optional()
      .describe("Inline HTML (<= 512 KB) inspected offline for Accessibility Tree and WebMCP readiness."),
    surface: SurfaceSchema.default("app_ui").describe("Surface being checked."),
    locale: LocaleSchema.default("en-US").describe("Locale pack for generic CTA checks."),
    require_webmcp_hints: z
      .boolean()
      .default(false)
      .describe("When true, elevates missing declarative WebMCP toolname/tooldescription attributes to error."),
    allow_local: z
      .boolean()
      .default(false)
      .describe("Allow auditing loopback URLs in local CLI/stdio mode."),
  })
  .refine((v) => Boolean(v.url) !== Boolean(v.html), {
    message: "Provide exactly one of 'url' or 'html'.",
  });

export type CheckAgentOperabilityInput = z.infer<typeof CheckAgentOperabilityInputSchema>;

export async function handleCheckAgentOperability(
  rawInput: CheckAgentOperabilityInput,
): Promise<VerificationReport> {
  const input = CheckAgentOperabilityInputSchema.parse(rawInput);
  return runRenderAudit({
    url: input.url,
    html: input.html,
    surface: input.surface,
    locale: input.locale,
    viewports: ["1440x900"],
    requireWebmcpHints: input.require_webmcp_hints,
    allowLocal: input.allow_local,
    mode: "a11y_only",
    maxTokens: 1000,
  });
}

export const TOOL_NAMES = [
  "get_ia_blueprint",
  "get_slot_contract",
  "retrieve_examples",
  "lint_content_spec",
  "audit_rendered_ui",
  "check_agent_operability",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
