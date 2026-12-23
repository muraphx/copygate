# copygate

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Node.js >=22](https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg)](package.json)
[![Zero LLM Calls](https://img.shields.io/badge/LLM_calls-0-blue.svg)](#why-deterministic-gates-beat-prompt-only-skills)
[![Adversarial Suite F1](https://img.shields.io/badge/adversarial_20--case_F1-1.000-brightgreen.svg)](#head-to-head-benchmark)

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

Independent evidence from [`dailydotdev/slop-bench`](https://github.com/dailydotdev/slop-bench) (1,100 websites) shows why prompt-only anti-slop instructions are not enough on their own:

- **Prompt-only skills can regress output.** 6/18 skills worsened Claude Opus 5.5, and Impeccable scored 14.1 vs 12.5 baseline on Opus 5.5.
- **Invented metrics still slip through.** Even strong prompt skills produced invented sample figures (Taste Skill 19.0 with 5/25 invented sample figures; Hallmark 2; Impeccable 1).
- **Minimalist prompts still emit cliches.** "Let the layout do the explaining." reached 5.3 on Fable 5.2.
- **Classic prose linters miss the UI layer.** Tools like Vale, `write-good`, and `alex` check prose style, not slot budgets (`hero_h1`, `primary_cta`, `empty_state`), `FactLedger` numeric/unit anchoring, or rendered DOM Accessibility Trees.
- **No external LLM tax.** `copygate` runs deterministically with zero API calls, hard CI exit codes (`0`/`1`/`2`), and MCP responses capped at `<= 2,500` tokens.

`copygate` pairs directly with prompt-based visual and design skills rather than replacing them:

- **`impeccable`, `taste-skill`, `unslop`:** guide visual craft, layout direction, and aesthetic polish; `copygate` enforces deterministic `FactLedger` grounding, slot budgets, anti-slop rules, and rendered A11y exit codes.
- **Figma MCP:** binds approved `ContentSpec` copy to `#slot:<slot_id>` layers.
- **shadcn MCP & component libraries:** supply UI primitives while `copygate` locks slot copy and semantic controls.
- **Playwright MCP:** explores live flows while `copygate audit` and `copygate a11y-agent` enforce heading hierarchy, mobile overflow, contrast, and WebMCP readiness.

---

## Head-to-Head Benchmark

Evaluated on our 20-case adversarial UI copy suite (14 slop/smuggling/ungrounded cases including EN + PT-BR, 6 clean human UI controls):

| Tool | Recall | False Positives | F1 Score | Scope |
| :--- | :---: | :---: | :---: | :--- |
| **copygate** | **14/14 (100%)** | **0/6 (0%)** | **1.000** | UI slop + `FactLedger` grounding + code-flag smuggling + PT-BR pack |
| `write-good` | N/A | N/A | `0.133` | General English prose style heuristics |
| `alex` | N/A | N/A | `0.133` | Inclusive-language prose checks |

*Transparency note:* The 20-case suite is a targeted adversarial regression check (covering empty vocab, rhetorical templates, vague PT-BR error copy/gerundismo, and fake CLI flag smuggling vs clean UI copy). It is small by design and does not substitute for full cross-model evaluations. Run `npm run bench` to reproduce the 3-surface fixture benchmark in `evals/run.ts`, and `npm run eval:validate` to verify our frozen 60-brief stratified dataset (`evals/briefs-v1.jsonl`).

---

## 30-Second Quickstart

Requires Node.js `>= 22.0.0`. For `audit`, `a11y-agent`, and `proof`, Chromium is installed via optional `playwright` (`npx playwright install chromium`).

### CLI Usage

```bash
# 1. Get IA constraints and Priority Guide template for a surface
npx copygate blueprint --surface website_landing --domain devtools_infra --locale en-US

# Or run directly from GitHub before npm publish:
npx github:muraphx/copygate blueprint --surface website_landing --domain devtools_infra --locale en-US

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

Before npm publish, swap `"copygate"` for `"github:muraphx/copygate"`.

Stateless HTTP transport is also built in:

```bash
npx copygate serve --mcp --transport http --port 8787
```

Set `MCP_ALLOW_LOCALHOST_AUDIT=true` only when you explicitly want stdio mode to audit `http://localhost` URLs. Remote URLs are SSRF-checked by default.

---

## For coding agents

Paste this 5-line block into your project `AGENTS.md` or `CLAUDE.md` so coding agents never bypass the gate:

```markdown
## Copy & IA Gate (copygate)
1. Never edit UI copy directly outside an approved `ContentSpec` (`FactLedger -> IASpec -> ContentSpec -> Render`).
2. Never invent metrics, testimonials, or guarantees; emit `[NEED: evidence]` instead.
3. Run `npx copygate lint --facts <ledger> --ia <ia> --content <content>` and patch only flagged slots (max 2 loops).
4. Run `npx copygate audit --html <file> --content <content>` and `npx copygate a11y-agent --html <file>` before shipping.
5. Read `skill/SKILL.md` for the full 6-stage protocol.
```

Machine-readable discovery is provided in [`llms.txt`](llms.txt) and [`server.json`](server.json).

---

## GitHub Action

Gate pull requests deterministically in 10 lines of YAML using [`action.yml`](action.yml):

```yaml
name: Copygate
on: [pull_request]
jobs:
  copy-gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: muraphx/copygate@v1
        with:
          fact_ledger: docs/specs/fact-ledger.json
          ia_spec: docs/specs/ia-spec.json
          content_spec: docs/specs/content-spec.json
          locale: en-US
          fail_on: fail
```

Set `fail_on: incomplete` to also block PRs when unresolved `[NEED: ...]` gaps exist.

---

## Community Locale Packs

`copygate` is **global-first (`en-US` default)** with modular Vale-compatible YAML packs in [`rules/`](rules/):

- **`en-US` (default):** [`rules/slop-en.yaml`](rules/slop-en.yaml)
- **`pt-BR` (included community pack):** [`rules/slop-ptbr.yaml`](rules/slop-ptbr.yaml)
- **Open call for maintainers:** `es`, `de`, `fr`, `ja`, `zh-CN`, `ko`

Copy [`rules/slop-template.yaml`](rules/slop-template.yaml) to start a new locale pack and follow [`CONTRIBUTING.md`](CONTRIBUTING.md).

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

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup, adding community locale packs (`rules/slop-<locale>.yaml`), adding contrastive corpus pairs, and PR checks.

## License

[MIT](LICENSE)
