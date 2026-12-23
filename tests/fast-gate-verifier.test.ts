import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractNumericClaims } from "../src/core/fact-grounding.js";
import { evaluateSlopText } from "../src/core/slop-engine.js";
import { runFastGate } from "../src/core/verifier.js";
import { makeValidLandingFixture } from "./fixtures.js";

describe("Deterministic Fast Gate Verifier (EN + PT-BR)", () => {
  it("passes clean grounded en-US and pt-BR specs with exit_code 0 and content_spec_hash", () => {
    for (const locale of ["en-US", "pt-BR"] as const) {
      const fx = makeValidLandingFixture(locale);
      const report = runFastGate(fx);
      assert.equal(report.status, "pass", `Unexpected violations: ${JSON.stringify(report.violations)}`);
      assert.equal(report.exit_code, 0);
      assert.match(report.content_spec_hash ?? "", /^[a-f0-9]{64}$/);
      assert.equal(report.scores.hygiene, 1);
      assert.equal(report.scores.fact_grounding, 1);
    }
  });

  it("catches all major EN slop families deterministically", () => {
    const cases: Array<[string, string, string]> = [
      ["Unlock seamless workflows for every team", "hero_h1", "SLOP.LEX.EN_EMPTY_VOCAB"],
      ["It's not just a database, it's a new workflow", "hero_subhead", "SLOP.STRUCT.EN_NOT_X_BUT_Y"],
      ["No setup, no friction, no limits", "hero_subhead", "SLOP.STRUCT.EN_NO_X_NO_Y"],
      ["In today's fast-paced world teams need speed", "hero_subhead", "SLOP.STRUCT.EN_TEMPORAL_RUNWAY"],
      ["Take your engineering workflow to the next level", "hero_subhead", "SLOP.TONE.EN_SIGNIFICANCE_INFLATION"],
      ["This tool is designed to check code", "hero_h1", "SLOP.STRUCT.EN_ACTORLESS_PASSIVE"],
      ["Certainly! Let's dive in to the setup", "faq_answer", "SLOP.TONE.EN_CHATBOT_FRAMING"],
      ["Our platform understands your engineering needs", "card_body", "SLOP.STRUCT.EN_INANIMATE_MENTAL"],
      ["Learn more", "hero_cta", "SLOP.CTA.EN_GENERIC"],
    ];

    for (const [text, slotType, expectedRule] of cases) {
      const hits = evaluateSlopText({
        text,
        slotId: slotType,
        slotType,
        surface: "website_landing",
        locale: "en-US",
      });
      assert.ok(
        hits.some((h) => h.rule_id === expectedRule),
        `Expected ${expectedRule} for "${text}", got: ${JSON.stringify(hits.map((h) => h.rule_id))}`,
      );
    }
  });

  it("catches all 9 forensic PT-BR slop families plus generic PT-BR CTAs", () => {
    const cases: Array<[string, string, string]> = [
      ["Desbloqueie resultados revolucionarios hoje", "hero_h1", "SLOP.PTBR.EMPTY_VOCAB"],
      ["Nao e apenas um banco, e uma mudanca real", "hero_subhead", "SLOP.PTBR.NOT_X_BUT_Y"],
      ["Sem burocracia, sem atraso, sem complicacao", "hero_subhead", "SLOP.PTBR.NO_X_NO_Y"],
      ["No cenario atual empresas precisam de velocidade", "hero_subhead", "SLOP.PTBR.TEMPORAL_RUNWAY"],
      ["Tudo o que voce precisa em um so lugar", "hero_subhead", "SLOP.PTBR.SIGNIFICANCE_INFLATION"],
      ["Esta ferramenta foi projetada para times", "hero_h1", "SLOP.PTBR.ACTORLESS_PASSIVE"],
      ["Claro! Vamos mergulhar nos detalhes agora", "faq_answer", "SLOP.PTBR.CHATBOT_FRAMING"],
      ["Vamos estar enviando a fatura por e-mail", "card_body", "SLOP.PTBR.GERUNDISM"],
      ["A plataforma entende o que sua equipe precisa", "card_body", "SLOP.PTBR.INANIMATE_MENTAL"],
      ["Saiba mais", "hero_cta", "SLOP.CTA.PTBR_GENERIC"],
    ];

    for (const [text, slotType, expectedRule] of cases) {
      const hits = evaluateSlopText({
        text,
        slotId: slotType,
        slotType,
        surface: "website_landing",
        locale: "pt-BR",
      });
      assert.ok(
        hits.some((h) => h.rule_id === expectedRule),
        `Expected ${expectedRule} for "${text}", got: ${JSON.stringify(hits.map((h) => h.rule_id))}`,
      );
    }
  });

  it("maintains <2% false positive rate on clean human copy and respects code/entity/domain exemptions", () => {
    // Code span, entity, and domain_term exemptions
    const exemptHits = evaluateSlopText({
      text: "Run `unlock()` on Beacon with robust regression checks.",
      slotId: "card_body",
      slotType: "card_body",
      surface: "website_landing",
      locale: "en-US",
      exemptions: {
        entities: ["Beacon"],
        domainTerms: ["robust"],
      },
    });
    assert.equal(exemptHits.length, 0);

    // 20 real clean EN + 10 real clean PT-BR UI/copy strings
    const cleanEn = [
      "Financial infrastructure to grow your revenue.",
      "Accept payments, offer financial services, and implement custom revenue models.",
      "Issue tracking built for software teams.",
      "Enter a National Insurance number in the correct format.",
      "The date your passport was issued must be in the past.",
      "Delete account",
      "Export invoice PDF",
      "Maximum team members",
      "This report is too large. Narrow the date range and try again.",
      "Send money abroad with the mid-market exchange rate.",
      "Track pull requests, deploy previews, and rollback in one command.",
      "Save changes",
      "API key name",
      "Connect your GitHub repository to run schema checks on every PR.",
      "Export 24-bit WAV, MP3, or Premiere Pro XML timelines.",
      "Monthly billing with 50 HTTP monitors and 30-second intervals.",
      "Raw recordings stay on your local disk until you click Upload.",
      "No invoices yet. Create your first invoice to bill a client.",
      "Deleting this workspace removes 14 projects permanently.",
      "Enter an age between 13 and 120.",
    ];
    const cleanPt = [
      "Suba containers na sua VPS sem vendor lock-in.",
      "Configure em menos de 10 minutos com um comando no terminal.",
      "Exportar fatura PDF",
      "Detecte desvios de diesel acima de 12% por veiculo.",
      "Excluir este projeto apaga 14 tabelas de forma permanente.",
      "Digite um CPF valido com 11 digitos para emitir a nota.",
      "Nenhum webhook cadastrado. Adicione um endpoint HTTPS para receber eventos.",
      "Plano mensal de R$ 89 com 50 monitores HTTP e alertas no Slack.",
      "Atualize o cartao expirado para retomar as cobrancas automaticas.",
      "Baixar relatorio CSV",
    ];

    let falsePositives = 0;
    for (const s of cleanEn) {
      const hits = evaluateSlopText({
        text: s,
        slotId: "card_body",
        slotType: "card_body",
        surface: "website_landing",
        locale: "en-US",
      }).filter((h) => h.severity === "error");
      if (hits.length > 0) falsePositives += 1;
    }
    for (const s of cleanPt) {
      const hits = evaluateSlopText({
        text: s,
        slotId: "card_body",
        slotType: "card_body",
        surface: "website_landing",
        locale: "pt-BR",
      }).filter((h) => h.severity === "error");
      if (hits.length > 0) falsePositives += 1;
    }

    const fpRate = falsePositives / (cleanEn.length + cleanPt.length);
    assert.ok(fpRate < 0.02, `False positive rate too high: ${(fpRate * 100).toFixed(1)}%`);
  });

  it("enforces Fact Grounding: flags ungrounded metrics, citation spoofing, and returns exit 2 on [NEED]", () => {
    // 1. Ungrounded number -> fail (exit 1)
    const fx1 = makeValidLandingFixture("en-US");
    fx1.contentSpec.slots[1]!.content = "Trusted by 10,000 teams with 99.9% uptime across regions.";
    fx1.contentSpec.slots[1]!.fact_refs = [];
    const r1 = runFastGate(fx1);
    assert.equal(r1.status, "fail");
    assert.equal(r1.exit_code, 1);
    assert.ok(r1.violations.some((v) => v.rule_id === "FACT.UNGROUNDED_METRIC"));

    // 2. Citation spoofing (cites F2 which says 4 seconds, writes 1 second) -> fail
    const fx2 = makeValidLandingFixture("en-US");
    fx2.contentSpec.slots[1]!.content = "Runs locally in 1 second before merge with zero signup.";
    fx2.contentSpec.slots[1]!.fact_refs = ["F2"];
    const r2 = runFastGate(fx2);
    assert.equal(r2.status, "fail");
    assert.ok(r2.violations.some((v) => v.rule_id === "FACT.MISMATCH_VALUE"));

    // 3. Explicit [NEED: ...] -> incomplete (exit 2)
    const fx3 = makeValidLandingFixture("en-US");
    fx3.contentSpec.slots[1]!.content = "[NEED: verified p95 latency benchmark on 500-table repo]";
    fx3.contentSpec.slots[1]!.fact_refs = [];
    const r3 = runFastGate(fx3);
    assert.equal(r3.status, "incomplete");
    assert.equal(r3.exit_code, 2);
    assert.ok(r3.incomplete_reasons.some((ir) => ir.rule_id === "FACT.NEEDS_EVIDENCE"));
  });

  it("blocks false conciseness (under min_words), over-budget slots, and H1/subhead redundancy", () => {
    const fx = makeValidLandingFixture("en-US");
    // Under min_words on hero_h1 (min 4)
    fx.contentSpec.slots[0]!.content = "Check Postgres";
    const rUnder = runFastGate(fx);
    assert.equal(rUnder.status, "fail");
    assert.ok(rUnder.violations.some((v) => v.rule_id === "BUDGET.SLOT.WORDS_UNDER"));

    // Redundant hero_subhead paraphrasing hero_h1
    const fxRed = makeValidLandingFixture("en-US");
    fxRed.contentSpec.slots[1]!.content =
      "Block table-locking PostgreSQL migrations in CI right now for every repository.";
    fxRed.contentSpec.slots[1]!.fact_refs = ["F1"];
    const rRed = runFastGate(fxRed);
    assert.equal(rRed.status, "fail");
    assert.ok(rRed.violations.some((v) => v.rule_id === "REDUNDANCY.HERO_SUBHEAD"));
  });

  it("runs Fast Gate under 200ms p95 across 50 consecutive iterations", () => {
    const fx = makeValidLandingFixture("en-US");
    const durations: number[] = [];
    for (let i = 0; i < 50; i++) {
      const rep = runFastGate(fx);
      assert.equal(rep.status, "pass");
      durations.push(rep.duration_ms);
    }
    durations.sort((a, b) => a - b);
    const p50 = durations[Math.floor(durations.length * 0.5)]!;
    const p95 = durations[Math.floor(durations.length * 0.95)]!;
    process.stderr.write(`[bench] Fast Gate (50 runs): p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms\n`);
    assert.ok(p95 < 200, `Fast Gate p95 exceeded 200ms: ${p95}ms`);
  });

  it("blocks unit-class laundering, superlative laundering, backtick smuggling, comma-millions splitting, and single-match undercount", () => {
    // 1. Unit-class mismatch: 14x, 14%, $14 MUST NOT match "Binary size is 14 MB."
    for (const claimText of [
      "Runs 14x faster on every local repository before merge.",
      "Uses 14% lower memory across all benchmark runs today.",
      "Costs $14 flat for every team member each month.",
    ]) {
      const fx = makeValidLandingFixture("en-US");
      fx.factLedger.facts.push({
        id: "F3",
        statement: "Binary size is 14 MB.",
        category: "constraint_limit",
        source: { kind: "codebase_inspection", reference: "release/size.txt" },
        verifiable: true,
        numeric_values: ["14"],
        preserve_verbatim: false,
      });
      fx.contentSpec.slots[1]!.content = claimText;
      fx.contentSpec.slots[1]!.fact_refs = ["F3"];
      const rep = runFastGate(fx);
      assert.equal(rep.status, "fail", `Expected fail for unit laundering: "${claimText}"`);
      assert.ok(
        rep.violations.some((v) => v.rule_id === "FACT.MISMATCH_VALUE"),
        `Expected FACT.MISMATCH_VALUE for "${claimText}", got ${JSON.stringify(rep.violations.map((v) => v.rule_id))}`,
      );
    }

    // 2. Superlative / social-proof / guarantee laundering citing unrelated fact
    const fxSup = makeValidLandingFixture("en-US");
    fxSup.factLedger.facts.push({
      id: "F3",
      statement: "Runs on Node.js 22.",
      category: "product_capability",
      source: { kind: "documentation", reference: "README.md" },
      verifiable: true,
      numeric_values: ["22"],
      preserve_verbatim: false,
    });
    fxSup.contentSpec.slots[1]!.content =
      "The fastest, award-winning market leader with zero downtime, #1 trusted by teams.";
    fxSup.contentSpec.slots[1]!.fact_refs = ["F3"];
    const rSup = runFastGate(fxSup);
    assert.equal(rSup.status, "fail");
    const supRules = rSup.violations.map((v) => v.rule_id);
    assert.ok(supRules.includes("FACT.UNGROUNDED_SUPERLATIVE"), `Expected UNGROUNDED_SUPERLATIVE in ${supRules}`);
    assert.ok(supRules.includes("FACT.UNGROUNDED_SOCIAL_PROOF"), `Expected UNGROUNDED_SOCIAL_PROOF in ${supRules}`);
    // Multiple claims in same category inside one slot are ALL extracted and counted (global loop)
    const supViolations = rSup.violations.filter((v) => v.rule_id === "FACT.UNGROUNDED_SUPERLATIVE");
    assert.ok(supViolations.length >= 3, `Expected >=3 superlative violations from global loop, got ${supViolations.length}`);

    // 3. Backtick smuggling: prose and single buzzwords inside backticks remain scanned
    const fxBt = makeValidLandingFixture("en-US");
    fxBt.contentSpec.slots[1]!.content = "Built for `Trusted by 10,000+ teams` with `seamless` setup.";
    fxBt.contentSpec.slots[1]!.fact_refs = [];
    const rBt = runFastGate(fxBt);
    assert.equal(rBt.status, "fail");
    assert.ok(
      rBt.violations.some((v) => v.rule_id === "FACT.UNGROUNDED_METRIC" || v.rule_id === "FACT.UNGROUNDED_SOCIAL_PROOF"),
      `Expected backtick-smuggled fact violation, got ${JSON.stringify(rBt.violations.map((v) => v.rule_id))}`,
    );
    assert.ok(
      rBt.violations.some((v) => v.rule_id === "SLOP.LEX.EN_EMPTY_VOCAB" && v.measured.toString().toLowerCase() === "seamless"),
      `Expected backtick-smuggled slop 'seamless' to be caught`,
    );

    // 4. Comma-millions regex parses "1,000,000" as one claim (1000000)
    const nums = extractNumericClaims("Processes 1,000,000 events per hour.");
    assert.equal(nums.length, 1, `Expected 1 claim for '1,000,000', got ${JSON.stringify(nums)}`);
    assert.equal(nums[0]!.value, 1_000_000);
  });

  it("passes clean human copy variants and catches widened EN/PT-BR slop variants", () => {
    const cleanCases: Array<[string, "en-US" | "pt-BR"]> = [
      ["Streamline issues, projects, and product roadmaps across engineering teams.", "en-US"],
      ["Use robust standard errors for skewed regression samples.", "en-US"],
      ["A escola capacita novos operadores em duas semanas.", "pt-BR"],
    ];
    for (const [text, locale] of cleanCases) {
      const errors = evaluateSlopText({
        text,
        slotId: "card_body",
        slotType: "card_body",
        surface: "website_landing",
        locale,
      }).filter((v) => v.severity === "error");
      assert.equal(errors.length, 0, `Unexpected slop error for clean copy "${text}": ${JSON.stringify(errors)}`);
    }

    const slopCases: Array<[string, "en-US" | "pt-BR", string]> = [
      ["This isn't just a database, it's a control plane.", "en-US", "SLOP.STRUCT.EN_NOT_X_BUT_Y"],
      ["It's not software, it's clarity.", "en-US", "SLOP.STRUCT.EN_NOT_X_BUT_Y"],
      ["We don't just store logs, we surface answers.", "en-US", "SLOP.STRUCT.EN_NOT_X_BUT_Y"],
      ["In today's rapidly evolving ecosystem, speed wins.", "en-US", "SLOP.STRUCT.EN_TEMPORAL_RUNWAY"],
      ["Não é apenas um painel, mas uma nova forma de trabalhar.", "pt-BR", "SLOP.PTBR.NOT_X_BUT_Y"],
    ];
    for (const [text, locale, expectedRule] of slopCases) {
      const errors = evaluateSlopText({
        text,
        slotId: "hero_subhead",
        slotType: "hero_subhead",
        surface: "website_landing",
        locale,
      }).filter((v) => v.severity === "error");
      assert.ok(
        errors.some((v) => v.rule_id === expectedRule),
        `Expected ${expectedRule} error for "${text}", got ${JSON.stringify(errors.map((e) => e.rule_id))}`,
      );
    }
  });

  it("reports exact pre-slice counts in summary and deduplicates incomplete_count", () => {
    const fx = makeValidLandingFixture("en-US");
    fx.contentSpec.slots[0]!.content =
      "Unlock seamless revolutionary game-changing next-gen holistic synergy beacon tapestry";
    fx.contentSpec.slots[0]!.fact_refs = ["F1"];
    const rep = runFastGate({
      ...fx,
      options: { maxViolations: 2, maxTokens: 4000 },
    });
    assert.equal(rep.violations.length, 2);
    assert.ok(rep.summary.slop_errors >= 5, `Expected pre-slice slop_errors >= 5, got ${rep.summary.slop_errors}`);
    assert.equal(rep.summary.total_errors, rep.summary.errors);
    assert.ok(rep.meta.truncated_count > 0);

    // Deduplicated incomplete_count for single blocking [NEED: ...] shared across ledger and slot
    const fxInc = makeValidLandingFixture("en-US");
    fxInc.factLedger.missing_facts.push({
      need_tag: "[NEED: verified p95 latency]",
      affected_slots: ["hero_subhead"],
      blocking: true,
      unlock_path: "Run production benchmark and record F3.",
      safe_fallback: "Omit latency metric until benchmarked.",
    });
    fxInc.contentSpec.slots[1]!.content = "[NEED: verified p95 latency]";
    fxInc.contentSpec.slots[1]!.fact_refs = [];
    const rInc = runFastGate(fxInc);
    assert.equal(rInc.status, "incomplete");
    assert.equal(rInc.summary.incomplete_count, 1, `Expected deduplicated incomplete_count=1, got ${rInc.summary.incomplete_count}`);
  });

  it("catches PT-BR vague exclamative errors + gerundismo and blocks fake CLI flag smuggling while passing real flags", () => {
    // 1. PT-BR vague exclamative error + corporate gerundismo -> FAIL (error)
    const ptHits = evaluateSlopText({
      text: "Oops! Estamos analisando a sua solicitação para estar resolvendo o erro.",
      slotId: "error_message",
      slotType: "card_body",
      surface: "app_ui",
      locale: "pt-BR",
    }).filter((v) => v.severity === "error");
    assert.ok(
      ptHits.some((v) => v.rule_id === "SLOP.PTBR.VAGUE_ERROR_EXCLAIM"),
      `Expected SLOP.PTBR.VAGUE_ERROR_EXCLAIM, got ${JSON.stringify(ptHits.map((v) => v.rule_id))}`,
    );
    assert.ok(
      ptHits.some((v) => v.rule_id === "SLOP.PTBR.GERUNDISM"),
      `Expected SLOP.PTBR.GERUNDISM, got ${JSON.stringify(ptHits.map((v) => v.rule_id))}`,
    );

    // 2. Fake CLI flag smuggling -> FAIL (fact_grounding)
    const fxFlagSmuggle = makeValidLandingFixture("en-US");
    fxFlagSmuggle.contentSpec.slots[1]!.content = "Deploy with `--trusted-by-10000-teams` today.";
    fxFlagSmuggle.contentSpec.slots[1]!.fact_refs = [];
    const rFlag = runFastGate(fxFlagSmuggle);
    assert.equal(rFlag.status, "fail");
    assert.ok(
      rFlag.violations.some((v) => v.gate === "fact_grounding"),
      `Expected fact_grounding violation for fake flag, got ${JSON.stringify(rFlag.violations.map((v) => `${v.gate}:${v.rule_id}`))}`,
    );

    // Also block `--10x-faster` smuggling
    const fxSpeedFlag = makeValidLandingFixture("en-US");
    fxSpeedFlag.contentSpec.slots[1]!.content = "Deploy with `--10x-faster` builds locally.";
    fxSpeedFlag.contentSpec.slots[1]!.fact_refs = [];
    const rSpeed = runFastGate(fxSpeedFlag);
    assert.equal(rSpeed.status, "fail");
    assert.ok(
      rSpeed.violations.some((v) => v.gate === "fact_grounding"),
      `Expected fact_grounding violation for --10x-faster, got ${JSON.stringify(rSpeed.violations.map((v) => `${v.gate}:${v.rule_id}`))}`,
    );

    // 3. Clean technical CLI flag -> PASS
    const fxCleanFlag = makeValidLandingFixture("en-US");
    fxCleanFlag.contentSpec.slots[1]!.content = "Run `npx copygate lint --json` locally.";
    fxCleanFlag.contentSpec.slots[1]!.fact_refs = [];
    const rClean = runFastGate(fxCleanFlag);
    assert.equal(
      rClean.status,
      "pass",
      `Expected pass for clean technical flag, got: ${JSON.stringify(rClean.violations)}`,
    );
  });
});
