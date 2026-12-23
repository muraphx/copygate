import { z } from "zod";

export const SCHEMA_VERSION = "1.0.0" as const;

export const SurfaceSchema = z
  .enum(["app_ui", "website_landing", "visual_piece"])
  .describe("Target artifact surface: product UI, website/landing page, or static/sequential visual piece.");

export const DisciplineSchema = z
  .enum(["ia", "ux_writing", "conversion_copy"])
  .describe("Primary content discipline governing the block or slot.");

export const LocaleSchema = z
  .enum(["en-US", "pt-BR"])
  .describe("Primary language and editorial locale pack.");

export const IntakeSituationSchema = z
  .enum(["A_blank_intake", "B_real_voice_draft", "C_point_edit"])
  .describe("Intake classification: fresh spec, authentic draft to preserve, or targeted point edit.");

export const MediumChoiceSchema = z
  .enum(["text", "metric", "interactive", "diagram_table", "remove"])
  .describe("Stage 2 medium decision before writing prose.");

export const FactIdSchema = z
  .string()
  .regex(/^F[1-9][0-9]*$/, {
    message: "fact_id must match F1, F2, ..., Fn",
  })
  .describe("Canonical fact identifier in FactLedger (F1, F2, ...).");

export const SlotIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_.-]{1,63}$/, {
    message: "slot_id must be lowercase alphanumeric with '.', '_' or '-'",
  })
  .describe("Unique lowercase slot identifier.");

export const SlotTypeSchema = z
  .enum([
    // app_ui
    "nav_item",
    "page_title",
    "button_primary",
    "button_secondary",
    "field_label",
    "helper_text",
    "error_message",
    "empty_state_title",
    "empty_state_body",
    "modal_title",
    "modal_body",
    "toast_message",
    // website_landing
    "hero_h1",
    "hero_subhead",
    "hero_cta",
    "cta_secondary",
    "section_h2",
    "section_lead",
    "card_title",
    "card_body",
    "proof_metric",
    "faq_question",
    "faq_answer",
    // visual_piece
    "headline",
    "support_line",
    "data_callout",
    "cta_stamp",
  ])
  .describe("Canonical slot type mapped to rules/budgets.yaml.");

export type Surface = z.infer<typeof SurfaceSchema>;
export type Discipline = z.infer<typeof DisciplineSchema>;
export type Locale = z.infer<typeof LocaleSchema>;
export type SlotType = z.infer<typeof SlotTypeSchema>;

// ---------------------------------------------------------------------------
// 1. FactLedger
// ---------------------------------------------------------------------------

export const FactItemSchema = z
  .object({
    id: FactIdSchema,
    statement: z.string().min(5).max(320).describe("Atomic factual statement verifiable against primary input."),
    category: z.enum([
      "product_capability",
      "metric_proof",
      "pricing_terms",
      "constraint_limit",
      "audience_context",
      "voice_quote",
      "compliance_safety",
    ]),
    source: z
      .object({
        kind: z.enum([
          "user_input",
          "codebase_inspection",
          "documentation",
          "customer_voc",
          "analytics_report",
        ]),
        reference: z.string().min(1).max(240),
      })
      .strict(),
    verifiable: z.boolean(),
    numeric_values: z.array(z.string().min(1).max(64)).default([]),
    preserve_verbatim: z.boolean().default(false),
  })
  .strict();

export const MissingFactSchema = z
  .object({
    need_tag: z.string().regex(/^\[NEED:\s+.+\]$/, {
      message: "need_tag must follow the format [NEED: description]",
    }),
    affected_slots: z.array(SlotIdSchema).min(1),
    blocking: z.boolean(),
    unlock_path: z.string().min(10).max(280),
    safe_fallback: z.string().min(10).max(280),
  })
  .strict();

export const FactLedgerSchema = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    ledger_id: z.string().min(3).max(64),
    created_at: z.iso.datetime(),
    surface: SurfaceSchema,
    locale: LocaleSchema.default("en-US"),
    intake_situation: IntakeSituationSchema,
    target_audience: z.string().min(3).max(200),
    single_user_action: z.string().min(3).max(160),
    facts: z.array(FactItemSchema).min(1),
    missing_facts: z.array(MissingFactSchema).default([]),
    domain_terms: z.array(z.string().min(1).max(64)).default([]),
    entities: z.array(z.string().min(1).max(80)).default([]),
    locked_scope_slots: z.array(SlotIdSchema).default([]),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (const [idx, fact] of data.facts.entries()) {
      if (seen.has(fact.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["facts", idx, "id"],
          message: `Duplicate fact_id: ${fact.id}`,
        });
      }
      seen.add(fact.id);
    }
  });

export type FactItem = z.infer<typeof FactItemSchema>;
export type MissingFact = z.infer<typeof MissingFactSchema>;
export type FactLedger = z.infer<typeof FactLedgerSchema>;

// ---------------------------------------------------------------------------
// 2. IASpec
// ---------------------------------------------------------------------------

export const OouxObjectSchema = z
  .object({
    name: z.string().min(2).max(48),
    core_attributes: z.array(z.string().min(2).max(48)).min(1).max(8),
    user_actions: z.array(z.string().min(2).max(48)).min(1).max(6),
    relationships: z.array(z.string().min(2).max(80)).default([]),
  })
  .strict();

export const NavChildSchema = z
  .object({
    id: SlotIdSchema,
    label_intent: z.string().min(2).max(48),
    target_goal: z.string().min(3).max(120),
  })
  .strict();

export const NavNodeSchema = z
  .object({
    id: SlotIdSchema,
    label_intent: z.string().min(2).max(48),
    target_goal: z.string().min(3).max(120),
    children: z.array(NavChildSchema).max(7).default([]),
  })
  .strict();

export const PriorityBlockSchema = z
  .object({
    block_id: SlotIdSchema,
    rank: z.number().int().min(1).max(20),
    user_question_answered: z.string().min(5).max(180),
    discipline: DisciplineSchema,
    medium: MediumChoiceSchema,
    medium_rationale: z.string().min(5).max(200),
    required_fact_refs: z.array(FactIdSchema).default([]),
    planned_slots: z.array(SlotIdSchema).default([]),
  })
  .strict()
  .superRefine((block, ctx) => {
    if (block.medium === "remove" && block.planned_slots.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["planned_slots"],
        message: "Block with medium='remove' cannot declare planned_slots",
      });
    }
  });

export const ExcludedSectionSchema = z
  .object({
    section_name: z.string().min(2).max(64),
    reason: z.enum([
      "no_fact_evidence",
      "redundant_with_higher_rank",
      "communicated_by_ui_state",
      "out_of_single_goal",
      "visual_piece_density_cap",
    ]),
    detail: z.string().min(5).max(200),
  })
  .strict();

export const VisualSubformatSchema = z.enum([
  "ad_static",
  "poster",
  "slide",
  "carousel_card",
]);

export const IASpecSchema = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    ia_id: z.string().min(3).max(64),
    ledger_id: z.string().min(3).max(64),
    surface: SurfaceSchema,
    visual_subformat: VisualSubformatSchema.optional(),
    locale: LocaleSchema.default("en-US"),
    primary_goal: z.string().min(5).max(160),
    ooux_objects: z.array(OouxObjectSchema).default([]),
    nav_tree: z.array(NavNodeSchema).max(7).default([]),
    priority_guide: z.array(PriorityBlockSchema).min(1).max(12),
    excluded_sections: z.array(ExcludedSectionSchema).min(1),
    max_typographic_levels: z.number().int().min(1).max(4).default(3),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.surface === "visual_piece") {
      if (data.nav_tree.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["nav_tree"],
          message: "visual_piece must not declare nav_tree",
        });
      }
      if (data.max_typographic_levels > 3) {
        ctx.addIssue({
          code: "custom",
          path: ["max_typographic_levels"],
          message: "visual_piece allows at most 3 typographic levels",
        });
      }
      if (!data.visual_subformat) {
        ctx.addIssue({
          code: "custom",
          path: ["visual_subformat"],
          message: "visual_piece requires an explicit visual_subformat",
        });
      }
    } else if (data.nav_tree.length > 0 && data.nav_tree.length < 3) {
      ctx.addIssue({
        code: "custom",
        path: ["nav_tree"],
        message: "nav_tree when present must contain between 3 and 7 top-level items",
      });
    }

    if (data.surface === "app_ui" && data.ooux_objects.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["ooux_objects"],
        message: "app_ui requires at least 1 OOUX domain object",
      });
    }

    const ranks = data.priority_guide.map((b) => b.rank).sort((a, b) => a - b);
    ranks.forEach((r, idx) => {
      if (r !== idx + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["priority_guide"],
          message: "priority_guide ranks must be contiguous and unique from 1..N",
        });
      }
    });
  });

export type IASpec = z.infer<typeof IASpecSchema>;

// ---------------------------------------------------------------------------
// 3. ContentSpec
// ---------------------------------------------------------------------------

export const A11ySemanticsSchema = z
  .object({
    role: z.enum([
      "heading",
      "button",
      "link",
      "navigation",
      "textbox",
      "label",
      "alert",
      "status",
      "dialog",
      "region",
      "paragraph",
      "img",
    ]),
    heading_level: z.number().int().min(1).max(4).optional(),
    accessible_name: z.string().min(2).max(120),
    state: z
      .object({
        disabled: z.boolean().optional(),
        expanded: z.boolean().optional(),
        invalid: z.boolean().optional(),
        required: z.boolean().optional(),
        busy: z.boolean().optional(),
        live: z.enum(["off", "polite", "assertive"]).optional(),
      })
      .strict()
      .default({}),
    webmcp_action: z
      .object({
        tool_name: z.string().regex(/^[a-z][a-z0-9_]{2,48}$/),
        description: z.string().min(5).max(160),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((a11y, ctx) => {
    if (a11y.role === "heading" && a11y.heading_level === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["heading_level"],
        message: "role='heading' requires heading_level between 1 and 4",
      });
    }
  });

export const SlotBudgetSchema = z
  .object({
    min_words: z.number().int().min(1).max(100),
    max_words: z.number().int().min(1).max(200),
    max_chars: z.number().int().min(4).max(1200),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.min_words > b.max_words) {
      ctx.addIssue({
        code: "custom",
        path: ["min_words"],
        message: "min_words cannot exceed max_words",
      });
    }
  });

export const ContentSlotSchema = z
  .object({
    slot_id: SlotIdSchema,
    block_id: SlotIdSchema,
    slot_type: SlotTypeSchema,
    discipline: DisciplineSchema,
    medium: z.enum(["text", "metric", "interactive", "diagram_table"]),
    content: z.string().min(1).max(1200),
    fact_refs: z.array(FactIdSchema).default([]),
    budgets: SlotBudgetSchema,
    a11y_semantics: A11ySemanticsSchema,
    pair_redundancy_target: SlotIdSchema.optional(),
    swap_test_checked: z.boolean().default(false),
  })
  .strict();

export const ContentSpecSchema = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    content_id: z.string().min(3).max(64),
    ia_id: z.string().min(3).max(64),
    ledger_id: z.string().min(3).max(64),
    surface: SurfaceSchema,
    locale: LocaleSchema.default("en-US"),
    locked: z.boolean().default(false),
    content_hash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    total_word_cap: z.number().int().min(4).max(2000).optional(),
    slots: z.array(ContentSlotSchema).min(1),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (const [idx, slot] of data.slots.entries()) {
      if (seen.has(slot.slot_id)) {
        ctx.addIssue({
          code: "custom",
          path: ["slots", idx, "slot_id"],
          message: `Duplicate slot_id: ${slot.slot_id}`,
        });
      }
      seen.add(slot.slot_id);
    }
    if (data.locked && !data.content_hash) {
      ctx.addIssue({
        code: "custom",
        path: ["content_hash"],
        message: "ContentSpec with locked=true requires a SHA-256 content_hash",
      });
    }
  });

export type ContentSlot = z.infer<typeof ContentSlotSchema>;
export type ContentSpec = z.infer<typeof ContentSpecSchema>;

// ---------------------------------------------------------------------------
// 4. VerificationReport
// ---------------------------------------------------------------------------

export const VerificationStatusSchema = z.enum(["pass", "fail", "incomplete"]);
export const ExitCodeSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export const GateKindSchema = z.enum([
  "schema",
  "slop",
  "budget",
  "redundancy",
  "fact_grounding",
  "ia_dom",
  "a11y_agent",
  "visual_density",
  "render_drift",
]);

export const ViolationSchema = z
  .object({
    rule_id: z.string().regex(/^[A-Z][A-Z0-9_.-]{2,63}$/),
    severity: z.enum(["error", "warning"]),
    confidence: z.enum(["certain", "contextual"]),
    gate: GateKindSchema,
    surface: SurfaceSchema,
    locale: LocaleSchema,
    slot: z.string().min(1).max(120).optional(),
    selector: z.string().min(1).max(180).optional(),
    viewport: z.enum(["1440x900", "390x844", "all"]).optional(),
    measured: z.union([z.number(), z.string(), z.boolean()]),
    limit: z.union([z.number(), z.string(), z.boolean()]).optional(),
    evidence: z.string().min(1).max(240),
    fix_hint: z.string().min(5).max(240),
    fact_refs_expected: z.array(z.string()).optional(),
  })
  .strict();

export const IncompleteReasonSchema = z
  .object({
    rule_id: z.string().min(3).max(64),
    gate: GateKindSchema,
    slot: z.string().max(120).optional(),
    selector: z.string().max(180).optional(),
    reason: z.string().min(5).max(240),
    unlock_path: z.string().min(5).max(240),
  })
  .strict();

export const ViewportMetricsSchema = z
  .object({
    text_to_viewport_ratio: z.number().min(0).max(1),
    h1_count: z.number().int().min(0),
    heading_skips: z.number().int().min(0),
    primary_nav_items: z.number().int().min(0),
    primary_nav_depth: z.number().int().min(0),
    horizontal_overflow_px: z.number().min(0),
    contrast_failures: z.number().int().min(0),
    contrast_indeterminate: z.number().int().min(0),
  })
  .strict();

export const AgentMetricsSchema = z
  .object({
    interactive_controls_total: z.number().int().min(0),
    controls_with_accessible_name_pct: z.number().min(0).max(100),
    clickable_non_semantic_divs: z.number().int().min(0),
    ambiguous_ctas: z.number().int().min(0),
    landmarks_present: z.array(z.string()),
    webmcp_readiness: z.enum(["ready", "partial", "missing"]),
  })
  .strict();

export const VerificationReportSchema = z
  .object({
    schema_version: z.literal(SCHEMA_VERSION),
    report_id: z.string().min(3).max(64),
    checked_at: z.iso.datetime(),
    mode: z.enum(["fast", "render", "full"]),
    surface: SurfaceSchema,
    locale: LocaleSchema,
    status: VerificationStatusSchema,
    exit_code: ExitCodeSchema,
    content_spec_hash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    duration_ms: z.number().nonnegative(),
    scores: z
      .object({
        hygiene: z.number().min(0).max(1),
        budget_compliance: z.number().min(0).max(1),
        fact_grounding: z.number().min(0).max(1),
        ia_integrity: z.number().min(0).max(1).nullable(),
        agent_readiness: z.number().min(0).max(1).nullable(),
        visual_density: z.number().min(0).max(1).nullable(),
      })
      .strict(),
    summary: z
      .object({
        slots_checked: z.number().int().nonnegative(),
        errors: z.number().int().nonnegative(),
        warnings: z.number().int().nonnegative(),
        slop_errors: z.number().int().nonnegative().default(0),
        slop_warnings: z.number().int().nonnegative().default(0),
        total_errors: z.number().int().nonnegative().default(0),
        total_warnings: z.number().int().nonnegative().default(0),
        incomplete_count: z.number().int().nonnegative(),
        total_words: z.number().int().nonnegative(),
        slop_hits_per_1k_words: z.number().nonnegative(),
      })
      .strict(),
    violations: z.array(ViolationSchema),
    incomplete_reasons: z.array(IncompleteReasonSchema),
    blocking_needs: z.array(MissingFactSchema).default([]),
    render_metrics: z.record(z.string(), ViewportMetricsSchema).optional(),
    agent_metrics: AgentMetricsSchema.optional(),
    meta: z
      .object({
        tool: z.string().min(1).max(64),
        estimated_tokens: z.number().int().nonnegative(),
        truncated_count: z.number().int().nonnegative().default(0),
        ruleset_hash: z.string().optional(),
        budgets_hash: z.string().optional(),
        viewports_audited: z.array(z.enum(["1440x900", "390x844"])).default([]),
      })
      .strict(),
  })
  .strict()
  .superRefine((rep, ctx) => {
    const expectedExit =
      rep.status === "pass" ? 0 : rep.status === "fail" ? 1 : 2;
    if (rep.exit_code !== expectedExit) {
      ctx.addIssue({
        code: "custom",
        path: ["exit_code"],
        message: `exit_code does not match status '${rep.status}' (expected ${expectedExit})`,
      });
    }
    if (rep.status === "pass" && rep.summary.errors > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "status='pass' is forbidden when summary.errors > 0",
      });
    }
    if (
      rep.status === "pass" &&
      (rep.incomplete_reasons.length > 0 || rep.blocking_needs.length > 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "status='pass' is forbidden when incomplete_reasons or blocking_needs are present",
      });
    }
  });

export type Violation = z.infer<typeof ViolationSchema>;
export type IncompleteReason = z.infer<typeof IncompleteReasonSchema>;
export type ViewportMetrics = z.infer<typeof ViewportMetricsSchema>;
export type AgentMetrics = z.infer<typeof AgentMetricsSchema>;
export type VerificationReport = z.infer<typeof VerificationReportSchema>;
