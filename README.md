# copygate

Open-source Content-First and Anti-Slop Gate for AI-generated UIs, websites, and visual assets.

Stop coding agents from shipping filler UI copy, ungrounded metrics, broken heading hierarchy, and inaccessible controls across `app_ui`, `website_landing`, and `visual_piece` surfaces. Dual-mode runtime: deterministic CLI + `SKILL.md` + MCP v2 server + Playwright Accessibility Tree audit.

**Zero LLM calls. Zero API keys. Zero telemetry. Zero postinstall network hooks. Fast Gate `p50=7.9ms` / `p95=10.94ms` (target `<200ms`). MCP responses `<= 2,500` tokens.**

Works with Claude Code, Codex CLI, Cursor, Windsurf, GitHub Copilot, Gemini CLI, Google Antigravity, and OpenCode. MIT licensed.

---

## Same Prompt, Before vs After

Every image and number below was generated locally on this repository with real headless Chromium rendering, real `runFastGate`, and real `runRenderAudit` against paired fixtures in [`docs/proof-fixtures/`](docs/proof-fixtures/).

### Measured Proof Table

| Surface | Condition | Words | Word Delta | Slop Err/Warn/Total (per 1k) | Fact Grounding | Slot Budget Pass | IA Integrity | A11y Agent Score | Mobile Overflow | Fast / Render Gate |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Website Landing (Portline)** | Before (Raw LLM) | 173 | baseline | 36/7/43 (248.555) | 0% | 14.3% | 0.4 | 85.5% | 417px | `fail` (64) / `fail` (15) |
| **Website Landing (Portline)** | After (copygate) | **101** | **-41.6%** | **0/0/0 (0)** | **100%** | **100%** | **1.0** | **100%** | **0px** | `pass` (0) / `pass` (0) |
| **App UI (LedgerGrid)** | Before (Raw LLM) | 106 | baseline | 14/1/15 (141.509) | 0% | 25% | 0.4 | 77.6% | 388px | `fail` (34) / `fail` (14) |
| **App UI (LedgerGrid)** | After (copygate) | **84** | **-20.8%** | **0/0/0 (0)** | **100%** | **100%** | **1.0** | **100%** | **0px** | `pass` (0) / `pass` (0) |
| **Visual Piece (TraceBench 1200x630)** | Before (Raw LLM) | 50 | baseline | 11/0/11 (220) | 0% | 25% | 1.0 | 50% | 0px | `fail` (21) / `fail` (6) |
| **Visual Piece (TraceBench 1200x630)** | After (copygate) | **13** | **-74%** | **0/0/0 (0)** | **100%** | **100%** | **1.0** | **100%** | **0px** | `pass` (0) / `pass` (0) |

Aggregate across all 3 pairs (`npm run bench`): `329 -> 198` words (**-39.8%** mean reduction), `0` certain slop hits, `100%` fact grounding, and `pass` on every Fast Gate and Render Gate.

### Website Landing (`website_landing` - Portline)

![Website Landing Before vs After](docs/proof/landing-comparison.png)

Rule IDs triggered on Before: `IA.A11Y.AMBIGUOUS_CTA`, `BUDGET.SLOT.CHARS_OVER`, `BUDGET.SLOT.WORDS_OVER`, `FACT.UNGROUNDED_METRIC`, `REDUNDANCY.CARD_BODY`, `SLOP.LEX.EN_EMPTY_VOCAB`, `SLOP.TONE.EN_CHATBOT_FRAMING`, `SLOP.TONE.EN_SIGNIFICANCE_INFLATION`, `SLOP.CTA.EN_GENERIC`. Controls named: `92.3% -> 100%`; clickable non-semantic divs: `2 -> 0`; ambiguous CTAs: `5 -> 0`.

### App UI (`app_ui` - LedgerGrid)

![App UI Before vs After](docs/proof/app-comparison.png)

Rule IDs triggered on Before: `IA.A11Y.AMBIGUOUS_CTA`, `BUDGET.SLOT.CHARS_OVER`, `BUDGET.SLOT.WORDS_OVER`, `BUDGET.SLOT.WORDS_UNDER`, `FACT.UNGROUNDED_GUARANTEE`, `SLOP.LEX.EN_EMPTY_VOCAB`, `SLOP.STRUCT.EN_INANIMATE_MENTAL`, `SLOP.CTA.EN_GENERIC`, `SLOP.TONE.EN_CHATBOT_FRAMING`. Controls named: `81.8% -> 100%`; clickable non-semantic divs: `4 -> 0`; ambiguous CTAs: `4 -> 0`.

### Visual Piece (`visual_piece` - TraceBench 1200x630)

![Visual Piece Before vs After](docs/proof/visual-comparison.png)

Rule IDs triggered on Before: `IA.A11Y.AMBIGUOUS_CTA`, `IA.A11Y.NON_SEMANTIC_CLICKABLE`, `BUDGET.SURFACE.TOTAL_OVER`, `BUDGET.SLOT.CHARS_OVER`, `BUDGET.SLOT.WORDS_OVER`, `FACT.UNGROUNDED_METRIC`, `SLOP.TONE.EN_CHATBOT_FRAMING`, `SLOP.LEX.EN_EMPTY_VOCAB`, `SLOP.TONE.EN_SIGNIFICANCE_INFLATION`, `SLOP.STRUCT.EN_NOT_X_BUT_Y`. Clickable non-semantic divs: `1 -> 0`; ambiguous CTAs: `1 -> 0`; desktop text-to-viewport ratio: `0.154 -> 0.078`.

### Reproduce These Numbers

```bash
npm run build
npm run build:index
npm run proof
npm run bench
```

`npm run proof` regenerates all PNGs, [`docs/proof/metrics.json`](docs/proof/metrics.json), and [`docs/proof/proof-table.md`](docs/proof/proof-table.md). `npm run bench` runs `evals/run.ts --mode local-fixture` and prints the full JSON comparison report.

---

## Why Deterministic Gates Beat Prompt-Only Skills

`copygate` enforces UI copy and content structure instead of checking copyright, plagiarism, or blog prose:

- **Prompt-only anti-slop skills drift.** When the same LLM both writes copy and judges its own instructions, constraints degrade under long context, metrics get fabricated outside the source facts, and there is no hard CI exit code.
- **Classic prose linters miss the UI layer.** Tools like Vale and textlint excel at Markdown documentation, but they do not know slot budgets (`hero_h1`, `primary_cta`, `empty_state`), cannot verify numeric claims against a `FactLedger`, and never inspect rendered DOM headings or the Accessibility Tree.
- **Commercial copy SaaS platforms add token tax.** Many hosted governance MCPs dump 10k to 40k tokens per tool call behind paid seats and OAuth lock-in. `copygate` caps every MCP response at `<= 2,500` tokens locally, with zero external API calls.

`copygate` bridges both layers: lock structured facts and slot-budgeted copy *before* rendering, then verify the rendered DOM and Accessibility Tree *after* rendering.

---

## Works Alongside Visual and Component Tools

`copygate` is designed to pair cleanly with visual-direction and UI-assembly stacks rather than replace them:

- **Figma MCP:** binds approved `ContentSpec` copy to `#slot:<slot_id>` layers.
- **shadcn/ui MCP & component libraries:** handles layout primitives while `copygate` locks what each slot says and enforces semantic controls.
- **Playwright MCP:** explores live flows while `copygate audit` and `copygate a11y-agent` enforce heading hierarchy, mobile overflow, contrast, and WebMCP readiness.
- **Visual design skills:** control typography, color, spacing, and visual craft; `copygate` controls Information Architecture, factual grounding, anti-slop copy, and Dual-Audience Accessibility Tree operability.

---

## 30-Second Quickstart

Requires Node.js `>= 22.0.0`. For `audit`, `a11y-agent`, and `proof`, Chromium is installed via optional `playwright` (`npx playwright install chromium`).

### CLI Usage

```bash
# 1. Get IA constraints and Priority Guide template for a surface
npx copygate blueprint --surface website_landing --domain devtools_infra --locale en-US

# 2. Get min/max word and character budgets per slot
npx copygate contract --surface website_landing --locale en-US --slots hero_h1,hero_subhead,primary_cta

# 3. Retrieve contrastive anti-slop pairs from the local SQLite corpus
npx copygate examples --surface website_landing --slot hero_h1 --query "container deploy CLI" --limit 4

# 4. Run the deterministic Fast Gate (<200ms target; measured p50=7.9ms, p95=10.94ms)
npx copygate lint \
  --facts docs/proof-fixtures/landing-after-ledger.json \
  --ia docs/proof-fixtures/landing-after-ia.json \
  --content docs/proof-fixtures/landing-after-content.json

# 5. Run the Playwright Render Gate at 1440x900 and 390x844
npx copygate audit \
  --html docs/proof-fixtures/landing-after.html \
  --content docs/proof-fixtures/landing-after-content.json \
  --surface website_landing \
  --viewports 1440x900,390x844

# 6. Check Accessibility Tree and WebMCP agent operability
npx copygate a11y-agent \
  --html docs/proof-fixtures/app-after.html \
  --surface app_ui
```

### MCP v2 Configuration

Add this to Claude Code, Cursor, Codex CLI, or Antigravity MCP settings (stdio transport, zero env vars required):

```json
{
  "mcpServers": {
    "copygate": {
      "command": "npx",
      "args": ["-y", "copygate", "serve", "--mcp", "--transport", "stdio"]
    }
  }
}
```

Stateless HTTP transport is also built in:

```bash
npx copygate serve --mcp --transport http --port 8787
```

Set `MCP_ALLOW_LOCALHOST_AUDIT=true` only when you explicitly want stdio mode to audit `http://localhost` URLs. Remote URLs are SSRF-checked by default.

### Using `SKILL.md` and `AGENTS.md`

- Agents that support skills can load [`skill/SKILL.md`](skill/SKILL.md) directly for the complete 6-stage Content-First protocol.
- Add this snippet to your project `AGENTS.md` so coding agents never bypass the gate:

```markdown
## Copy and IA Gate
Before shipping UI copy for `app_ui`, `website_landing`, or `visual_piece`:
1. Follow `skill/SKILL.md` (`FactLedger -> IASpec -> ContentSpec -> Render -> Audit`).
2. Run `copygate lint --facts ... --ia ... --content ...` and fix only flagged slots (max 2 loops).
3. Never invent metrics, testimonials, or guarantees; emit `[NEED: evidence]` instead.
4. Run `copygate audit` and `copygate a11y-agent` on the rendered HTML before finishing.
```

Machine-readable discovery is also provided in [`llms.txt`](llms.txt) and [`server.json`](server.json).

---

## 6 Atomic Tools (MCP v2 and CLI)

Every MCP response is hard-capped at `<= 2,500` tokens. All commands emit clean JSON on `stdout` and send diagnostics to `stderr`.

| MCP Tool | CLI Command | Stage | Token Cap | What It Does |
| :--- | :--- | :---: | :---: | :--- |
| `get_ia_blueprint` | `copygate blueprint` | 1 | `<= 900` | Returns IA constraints, Priority Guide template, and default `excluded_sections` for a surface and domain. |
| `get_slot_contract` | `copygate contract` | 2-3 | `<= 1,200` | Returns min/max word and character budgets (with locale multiplier), structural patterns, and A11y rules per slot. |
| `retrieve_examples` | `copygate examples` | 3 | `<= 1,500` | Hybrid SQLite `FTS5` + `sqlite-vec` RRF retrieval over 645 curated records. |
| `lint_content_spec` | `copygate lint` | 4 | `<= 2,500` | Deterministic Fast Gate: Zod v4 schemas, EN/PT-BR slop rules, budgets, redundancy, fact grounding, `[NEED]` gaps, and SHA-256 `content_spec_hash`. |
| `audit_rendered_ui` | `copygate audit` | 6 | `<= 2,500` | Headless Chromium audit at `1440x900` and `390x844`: heading hierarchy, nav depth, AXTree, text ratio, overflow, WCAG AA contrast, and slot drift. |
| `check_agent_operability` | `copygate a11y-agent` | 6B | `<= 2,500` | Verifies 100% named interactive controls, zero non-semantic clickable divs, zero ambiguous CTAs, form error binding, and WebMCP readiness. |

### Exit Codes

| Code | Verdict | Meaning |
| :---: | :--- | :--- |
| `0` | `pass` | All blocking checks passed (or successful read command). |
| `1` | `fail` | Deterministic blocking violation. Repair only the listed `violations[]` slots (max 2 loops). |
| `2` | `incomplete` | Unresolved `[NEED: ...]` fact gap, indeterminate check, invalid input, or SSRF block. |

### Supported Surfaces and Locales

- **Surfaces:** `app_ui`, `website_landing`, `visual_piece`
- **Locales:** `en-US` (primary), `pt-BR` (secondary, with locale length multipliers and Portuguese anti-slop rules)

---

## Architecture Overview

### 6-Stage Content-First Loop

```text
Stage 0  Intake & FactLedger      Extract verifiable facts F1..Fn; log gaps as [NEED: ...]
Stage 1  IA Blueprint             copygate blueprint  -> IASpec (single goal, Priority Guide, excluded_sections)
Stage 2  Medium Selection         copygate contract   -> choose text / metric / interactive / diagram_table / remove
Stage 3  Slot-Budgeted Writing    copygate examples   -> ContentSpec with min/max budgets, fact_refs, a11y_semantics
Stage 4  Deterministic Fast Gate  copygate lint       -> exit 0/1/2 + content_spec_hash (SHA-256)
Stage 5  Read-Only Render         Bind approved slots via data-slot="<slot_id>" (never paraphrase during layout)
Stage 6  Post-Render & A11y Audit copygate audit + a11y-agent -> DOM, contrast, overflow, AXTree, WebMCP
```

### Curated Corpus and Hybrid Retrieval (`dist/corpus.sqlite`)

`npm run build:index` compiles a self-contained SQLite database with `FTS5` lexical search and `sqlite-vec` vector similarity fused via Reciprocal Rank Fusion (RRF). By default, vector search uses deterministic local FNV-1a signed feature hashing (`copygate-deterministic-hash-384d-v1`, zero downloads and zero API keys), with an optional configurable neural embeddings hook (`COPYGATE_EMBEDDER=hf` for `Xenova/multilingual-e5-small`).

| Layer | Rows | Purpose |
| :--- | :---: | :--- |
| `A` | 68 | IA, UX writing, and accessibility design guidelines |
| `C_empirical` | 341 | Empirical interface copy and structure patterns |
| `C_slop` | 118 | Negative AI-slop tells across EN and PT-BR |
| `C_open_dataset` | 68 | Open dataset interface copy records |
| `D` | 50 | Contrastive before/after rewrite pairs |
| **Total** | **645** | Embedded offline in `dist/corpus.sqlite` (`vec=true`) |

### Evaluation Suite (`evals/`)

- [`evals/briefs-v1.jsonl`](evals/briefs-v1.jsonl): 60 stratified gold evaluation records (`20` `app_ui`, `20` `website_landing`, `20` `visual_piece`; `30` `en-US`, `30` `pt-BR`), integrity-checked against [`evals/manifest.json`](evals/manifest.json) (SHA-256 `72411fe9366b987a5def8290874c0fc32aa28aa17fc6151a2f5d202e74e63e8d`).
- [`evals/blind-review.html`](evals/blind-review.html): self-contained blind A/B human review UI.
- `npm run eval:validate`: verifies count, stratification, em-dash hygiene, and SHA-256 hash.
- `npm run bench`: runs deterministic Fast Gate + Render Gate comparison over `docs/proof-fixtures/`.
- `npm run proof`: regenerates all side-by-side PNG comparisons and `docs/proof/metrics.json`.

### Contracts (JSON Schema Draft 2020-12)

Generated by `npm run build` in [`schemas/`](schemas/):

- [`fact-ledger.schema.json`](schemas/fact-ledger.schema.json)
- [`ia-spec.schema.json`](schemas/ia-spec.schema.json)
- [`content-spec.schema.json`](schemas/content-spec.schema.json)
- [`verification-report.schema.json`](schemas/verification-report.schema.json)

### Fast Gate Performance (Measured Locally)

Measured across 200 warm runs of `runFastGate` against `docs/proof-fixtures/landing-after-*.json` on Node.js `v24.12.0`:

- `p50`: `7.9 ms`
- `p95`: `10.94 ms`
- `p99`: `12.46 ms`

---

## Contributing

1. Run `npm install` (zero postinstall network hooks).
2. Make focused changes with tests in `tests/` (native `node:test`).
3. Verify before opening a PR:
   ```bash
   npm run build
   npm run build:index
   npm run eval:validate
   npm test
   npm run bench
   ```
4. If you modify `docs/proof-fixtures/`, re-run `npm run proof` so screenshots and `docs/proof/metrics.json` stay verifiable.

## License

[MIT](LICENSE)
