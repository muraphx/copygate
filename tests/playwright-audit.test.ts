import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleAuditRenderedUI, handleCheckAgentOperability } from "../src/tools/index.js";
import { makeValidLandingFixture } from "./fixtures.js";

const CLEAN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; font-family: sans-serif; color: #111111; background: #ffffff; padding: 24px; }
    nav ul { display: flex; gap: 16px; list-style: none; padding: 0; margin: 0 0 24px; flex-wrap: wrap; }
    a { color: #0b4a9f; }
    button { background: #111111; color: #ffffff; border: 0; padding: 10px 16px; font-size: 16px; }
    h1 { font-size: 32px; line-height: 1.2; margin: 0 0 12px; }
    p { font-size: 16px; line-height: 1.5; max-width: 56ch; }
  </style>
</head>
<body>
  <header>
    <nav aria-label="Primary">
      <ul>
        <li><a href="/docs">Docs</a></li>
        <li><a href="/rules">Rules</a></li>
        <li><a href="/pricing">Pricing</a></li>
      </ul>
    </nav>
  </header>
  <main>
    <h1 data-slot="hero_h1">Block table-locking PostgreSQL migrations in CI</h1>
    <p data-slot="hero_subhead">Runs locally in 4 seconds before merge with zero account signup required.</p>
    <button type="button" data-slot="hero_cta">Install CLI</button>
    <section>
      <h2>How migration checks work</h2>
      <p>Parses SQL migrations against catalog size before merging.</p>
    </section>
  </main>
</body>
</html>`;

const BROKEN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; font-family: sans-serif; background: #ffffff; color: #aaaaaa; }
    .wide-box { width: 520px; background: #f5f5f5; padding: 16px; }
    .fake-btn { cursor: pointer; display: inline-block; padding: 8px; color: #111111; }
  </style>
</head>
<body>
  <div class="wide-box">
    <h1>First Heading</h1>
    <h1>Second Heading</h1>
    <h3>Skipped Heading Level</h3>
    <div class="fake-btn" onclick="doThing()">Open modal</div>
    <button type="button" aria-label=""></button>
    <a href="/plans">Learn more</a>
  </div>
</body>
</html>`;

const GRADIENT_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    body { margin: 0; font-family: sans-serif; background: linear-gradient(90deg, #111, #333); color: #ffffff; padding: 24px; }
  </style>
</head>
<body>
  <main>
    <h1>Gradient hero heading check</h1>
    <button type="button">Install CLI</button>
  </main>
</body>
</html>`;

describe("Playwright Render Gate and Dual-Audience A11y Audit", () => {
  it("passes a clean semantic responsive page at 1440x900 and 390x844", async () => {
    const report = await handleAuditRenderedUI({
      html: CLEAN_HTML,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900", "390x844"],
      allow_local: false,
    });
    assert.equal(report.status, "pass", `Unexpected violations: ${JSON.stringify(report.violations)}`);
    assert.equal(report.exit_code, 0);
    assert.equal(report.agent_metrics?.controls_with_accessible_name_pct, 100);
    assert.equal(report.agent_metrics?.clickable_non_semantic_divs, 0);
    assert.equal(report.render_metrics?.["390x844"]?.horizontal_overflow_px, 0);
  });

  it("flags heading violations, clickable divs, unnamed controls, generic CTAs, contrast AA, and 390px overflow", async () => {
    const report = await handleAuditRenderedUI({
      html: BROKEN_HTML,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900", "390x844"],
      allow_local: false,
    });
    assert.equal(report.status, "fail");
    assert.equal(report.exit_code, 1);

    const rules = new Set(report.violations.map((v) => v.rule_id));
    assert.ok(rules.has("IA.HEADING.MULTIPLE_H1"), `Missing MULTIPLE_H1 in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.HEADING.SKIPPED_LEVEL"), `Missing SKIPPED_LEVEL in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.LANDMARK.MISSING_MAIN"), `Missing MISSING_MAIN in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.A11Y.NON_SEMANTIC_CLICKABLE"), `Missing NON_SEMANTIC_CLICKABLE in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.A11Y.UNNAMED_CONTROL"), `Missing UNNAMED_CONTROL in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.A11Y.AMBIGUOUS_CTA"), `Missing AMBIGUOUS_CTA in ${[...rules].join(",")}`);
    assert.ok(rules.has("VISUAL.CONTRAST.AA_FAIL"), `Missing AA_FAIL in ${[...rules].join(",")}`);
    assert.ok(rules.has("VISUAL.LAYOUT.HORIZONTAL_OVERFLOW"), `Missing HORIZONTAL_OVERFLOW in ${[...rules].join(",")}`);
  });

  it("detects renderer text drift and undeclared text blocks against a locked ContentSpec", async () => {
    const fx = makeValidLandingFixture("en-US");
    const driftedHtml = CLEAN_HTML.replace("Install CLI", "Get Started Free Today");
    const report = await handleAuditRenderedUI({
      html: driftedHtml,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900"],
      content_spec: fx.contentSpec as unknown as Record<string, unknown>,
      allow_local: false,
    });
    assert.equal(report.status, "fail");
    const rules = new Set(report.violations.map((v) => v.rule_id));
    assert.ok(rules.has("RENDER.SLOT_DRIFT"));
    assert.ok(rules.has("RENDER.UNDECLARED_TEXT_BLOCK"));
  });

  it("returns honest incomplete (exit 2) for contrast over CSS gradients with zero false AA_FAIL", async () => {
    const report = await handleAuditRenderedUI({
      html: GRADIENT_HTML,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900"],
      allow_local: false,
    });
    assert.equal(report.status, "incomplete");
    assert.equal(report.exit_code, 2);
    assert.ok(report.incomplete_reasons.some((r) => r.rule_id === "VISUAL.CONTRAST.INDETERMINATE"));
    assert.ok(!report.violations.some((v) => v.rule_id === "VISUAL.CONTRAST.AA_FAIL"));
  });

  it("checks agent operability and WebMCP readiness cleanly", async () => {
    const clean = await handleCheckAgentOperability({
      html: CLEAN_HTML,
      surface: "website_landing",
      locale: "en-US",
      require_webmcp_hints: false,
      allow_local: false,
    });
    assert.equal(clean.status, "pass");
    assert.equal(clean.agent_metrics?.ambiguous_ctas, 0);
  });

  it("catches omitted safety disclosures (RENDER.SLOT_MISSING), multiple <main>, ambiguous clickable divs, and desktop overflow", async () => {
    const fx = makeValidLandingFixture("en-US");
    // Omit hero_subhead (which simulates omitting a declared disclosure slot)
    const missingSlotHtml = CLEAN_HTML.replace(
      '<p data-slot="hero_subhead">Runs locally in 4 seconds before merge with zero account signup required.</p>',
      "",
    );
    const missRep = await handleAuditRenderedUI({
      html: missingSlotHtml,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900"],
      content_spec: fx.contentSpec as unknown as Record<string, unknown>,
      allow_local: false,
    });
    assert.equal(missRep.status, "fail");
    assert.ok(
      missRep.violations.some((v) => v.rule_id === "RENDER.SLOT_MISSING" && v.slot === "hero_subhead"),
      `Expected RENDER.SLOT_MISSING for hero_subhead, got ${JSON.stringify(missRep.violations.map((v) => [v.rule_id, v.slot]))}`,
    );

    const multiIssueHtml = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><style>body{margin:0;color:#111;background:#fff}.wide{width:1800px;height:40px}</style></head>
<body>
  <main><h1>Main heading check</h1><div class="wide" onclick="void(0)">Discover How Today</div></main>
  <main><p>Second main landmark</p></main>
</body>
</html>`;
    const multiRep = await handleAuditRenderedUI({
      html: multiIssueHtml,
      surface: "website_landing",
      locale: "en-US",
      viewports: ["1440x900", "390x844"],
      allow_local: false,
    });
    assert.equal(multiRep.status, "fail");
    const rules = new Set(multiRep.violations.map((v) => v.rule_id));
    assert.ok(rules.has("IA.LANDMARK.MULTIPLE_MAIN"), `Missing MULTIPLE_MAIN in ${[...rules].join(",")}`);
    assert.ok(rules.has("IA.A11Y.NON_SEMANTIC_CLICKABLE"), `Missing NON_SEMANTIC_CLICKABLE`);
    assert.ok(rules.has("IA.A11Y.AMBIGUOUS_CTA"), `Missing AMBIGUOUS_CTA on clickable div`);
    assert.ok((multiRep.agent_metrics?.ambiguous_ctas ?? 0) >= 1);
    assert.ok(
      multiRep.violations.some(
        (v) => v.rule_id === "VISUAL.LAYOUT.HORIZONTAL_OVERFLOW" && v.viewport === "1440x900",
      ),
      "Expected desktop 1440x900 horizontal overflow violation",
    );
  });
});
