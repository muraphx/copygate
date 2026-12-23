import {
  ContentSpecSchema,
  FactLedgerSchema,
  IASpecSchema,
  type ContentSpec,
  type FactLedger,
  type IASpec,
} from "../src/core/schemas.js";

export function makeValidLandingFixture(locale: "en-US" | "pt-BR" = "en-US"): {
  factLedger: FactLedger;
  iaSpec: IASpec;
  contentSpec: ContentSpec;
} {
  const isPt = locale === "pt-BR";
  const factLedger: FactLedger = FactLedgerSchema.parse({
    schema_version: "1.0.0",
    ledger_id: `led_landing_${locale}`,
    created_at: "2026-12-22T12:00:00.000Z",
    surface: "website_landing",
    locale,
    intake_situation: "A_blank_intake",
    target_audience: isPt ? "Engenheiros backend usando PostgreSQL" : "Backend engineers using PostgreSQL",
    single_user_action: isPt ? "Instalar o CLI local" : "Install the local CLI",
    facts: [
      {
        id: "F1",
        statement: isPt
          ? "Bloqueia migracoes PostgreSQL com lock de tabela no CI antes do merge."
          : "Blocks table-locking PostgreSQL schema migrations in CI before merge.",
        category: "product_capability",
        source: { kind: "user_input", reference: "spec-v1" },
        verifiable: true,
        numeric_values: [],
        preserve_verbatim: false,
      },
      {
        id: "F2",
        statement: isPt
          ? "Executa verificacoes em 4 segundos localmente sem criar conta."
          : "Runs migration checks in 4 seconds locally with zero signup.",
        category: "metric_proof",
        source: { kind: "analytics_report", reference: "bench-2026" },
        verifiable: true,
        numeric_values: ["4"],
        preserve_verbatim: false,
      },
    ],
    missing_facts: [],
    domain_terms: ["PostgreSQL", "CI"],
    entities: ["pgcheck"],
    locked_scope_slots: [],
  });

  const iaSpec: IASpec = IASpecSchema.parse({
    schema_version: "1.0.0",
    ia_id: `ia_landing_${locale}`,
    ledger_id: factLedger.ledger_id,
    surface: "website_landing",
    locale,
    primary_goal: isPt ? "Fazer dev rodar pgcheck no terminal" : "Get engineer to run pgcheck in terminal",
    nav_tree: [
      { id: "nav_docs", label_intent: "Docs", target_goal: "Read CLI reference" },
      { id: "nav_rules", label_intent: "Rules", target_goal: "Inspect lock checks" },
      { id: "nav_pricing", label_intent: "Pricing", target_goal: "Compare plan limits" },
    ],
    priority_guide: [
      {
        block_id: "hero",
        rank: 1,
        user_question_answered: "What concrete risk does this tool stop?",
        discipline: "conversion_copy",
        medium: "text",
        medium_rationale: "Primary value thesis needs crisp headline and CTA.",
        required_fact_refs: ["F1", "F2"],
        planned_slots: ["hero_h1", "hero_subhead", "hero_cta"],
      },
    ],
    excluded_sections: [
      {
        section_name: "logo_wall",
        reason: "no_fact_evidence",
        detail: "No verified customer logos were supplied in input facts.",
      },
    ],
  });

  const contentSpec: ContentSpec = ContentSpecSchema.parse({
    schema_version: "1.0.0",
    content_id: `cnt_landing_${locale}`,
    ia_id: iaSpec.ia_id,
    ledger_id: factLedger.ledger_id,
    surface: "website_landing",
    locale,
    locked: false,
    slots: [
      {
        slot_id: "hero_h1",
        block_id: "hero",
        slot_type: "hero_h1",
        discipline: "conversion_copy",
        medium: "text",
        content: isPt
          ? "Bloqueie migracoes PostgreSQL com lock no CI"
          : "Block table-locking PostgreSQL migrations in CI",
        fact_refs: ["F1"],
        budgets: { min_words: 4, max_words: 9, max_chars: 72 },
        a11y_semantics: {
          role: "heading",
          heading_level: 1,
          accessible_name: isPt
            ? "Bloqueie migracoes PostgreSQL com lock no CI"
            : "Block table-locking PostgreSQL migrations in CI",
          state: {},
        },
        swap_test_checked: true,
      },
      {
        slot_id: "hero_subhead",
        block_id: "hero",
        slot_type: "hero_subhead",
        discipline: "conversion_copy",
        medium: "text",
        content: isPt
          ? "Roda localmente em 4 segundos antes do merge sem precisar criar conta."
          : "Runs locally in 4 seconds before merge with zero account signup required.",
        fact_refs: ["F2"],
        budgets: { min_words: 6, max_words: 18, max_chars: 135 },
        a11y_semantics: {
          role: "paragraph",
          accessible_name: "Hero mechanism description",
          state: {},
        },
        pair_redundancy_target: "hero_h1",
        swap_test_checked: true,
      },
      {
        slot_id: "hero_cta",
        block_id: "hero",
        slot_type: "hero_cta",
        discipline: "ux_writing",
        medium: "interactive",
        content: isPt ? "Instalar CLI" : "Install CLI",
        fact_refs: ["F2"],
        budgets: { min_words: 2, max_words: 4, max_chars: 28 },
        a11y_semantics: {
          role: "button",
          accessible_name: isPt ? "Instalar CLI pgcheck" : "Install pgcheck CLI",
          state: {},
        },
        swap_test_checked: true,
      },
    ],
  });

  return { factLedger, iaSpec, contentSpec };
}
