# Global Launch Kit: `copygate` v1.0.0

Everything needed to launch `muraphx/copygate` across GitHub, npm, Official MCP Registry, `skills.sh`, Glama, X, Show HN, and `dailydotdev/slop-bench`.

All copy below is English-first, engineering-first, zero-hype, and zero em-dash.

---

## 1. X Launch Thread (5 Tight Posts)

**Post 1 (Hook + Proof PNG: `docs/proof/landing-comparison.png`)**

> Prompt-only anti-slop skills still drift and invent metrics.
>
> So we built `copygate`: a deterministic, zero-LLM gate for AI-generated UI copy, IA, fact grounding, and Accessibility Trees.
>
> Fast Gate: p50 7.9ms, p95 10.94ms. Hard exit codes (0 / 1 / 2).
>
> Thread with real Before/After Chromium renders:

**Post 2 (Video Script / 20s Screen Recording)**

> [0-5s] Run raw LLM landing fixture through `npx copygate lint`: exit 1, 64 errors (36 slop hits, 0% grounded metrics).
> [5-10s] Show `docs/proof/landing-comparison.png`: 173 words -> 101 words (-41.6%), mobile overflow 417px -> 0px.
> [10-15s] Show `copygate audit` + `copygate a11y-agent`: A11y score 85.5% -> 100%, clickable divs 2 -> 0.
> [15-20s] Show clean `npx copygate lint` exit 0 + SHA-256 `content_spec_hash`.
>
> Caption: Same prompt, real headless Chromium, reproducible via `npm run proof && npm run bench`.

**Post 3 (Before/After Proof: `docs/proof/app-comparison.png` + `docs/proof/visual-comparison.png`)**

> Measured across 3 paired surfaces (`docs/proof-fixtures/`):
>
> - Landing (Portline): 173 -> 101 words (-41.6%), A11y 85.5% -> 100%, slop 43 -> 0
> - App UI (LedgerGrid): 106 -> 84 words (-20.8%), A11y 77.6% -> 100%, slop 15 -> 0
> - Visual Card (TraceBench): 50 -> 13 words (-74%), A11y 50% -> 100%, slop 11 -> 0
>
> Aggregate: 329 -> 198 words (-39.8%), 100% fact grounding.

**Post 4 (Why Deterministic + Benchmarks)**

> `dailydotdev/slop-bench` (1,100 sites) found 6/18 skills worsened Claude Opus 5.5, and Taste Skill (19.0) still invented 5/25 sample figures (Hallmark 2, Impeccable 1).
>
> On our 20-case adversarial UI copy suite (EN + PT-BR, incl. flag smuggling):
> - `copygate`: 14/14 recall, 0/6 FP, F1 = 1.000
> - `write-good`: F1 = 0.133
> - `alex`: F1 = 0.133
>
> Pairs with Impeccable, Taste Skill, Figma MCP, and Playwright MCP.

**Post 5 (Install + Repo CTA)**

> Try it in 30 seconds (Node >= 22, zero API keys, zero telemetry):
>
> `npx copygate lint --facts ledger.json --ia ia.json --content content.json`
> (Or `npx github:muraphx/copygate`.)
>
> Ships CLI + MCP v2 stdio/HTTP + `SKILL.md` + reusable GitHub Action.
> MIT licensed, community locale packs welcome (`es`, `de`, `fr`, `ja`, `zh-CN`, `ko`):
> https://github.com/muraphx/copygate

---

## 2. Show HN Post

**Title (68 chars, <= 80 limit):**

```text
Show HN: Copygate - Zero-LLM anti-slop and fact gate for AI-built UIs
```

**Top Comment (honest, engineering-first):**

> Hi HN, I built `copygate` (MIT, Node >= 22) because coding agents keep shipping the same three failure modes on generated UIs: filler copy, invented metrics/guarantees, and inaccessible controls (clickable divs, ambiguous CTAs, skipped headings).
>
> **Why not just another anti-slop prompt skill?**
> Recent data from `dailydotdev/slop-bench` (1,100 websites) made the gap clear: 6/18 prompt-only skills worsened Claude Opus 5.5, Impeccable scored 14.1 vs 12.5 baseline on Opus 5.5, and prompt skills still invented sample figures (Taste Skill 19.0 with 5/25 invented sample figures, Hallmark 2, Impeccable 1). Even "Let the layout do the explaining." hit 5.3 on Fable 5.2.
>
> **How `copygate` works (zero LLM calls inside the gate):**
> 1. Lock a `FactLedger` (atomic verifiable facts F1..Fn; missing evidence becomes `[NEED: ...]` and exits `2`), an `IASpec` (single goal, Priority Guide, excluded sections), and a slot-budgeted `ContentSpec`.
> 2. Run `copygate lint` (pure TypeScript + Zod v4 + Vale-compatible YAML rules). Measured Fast Gate latency: p50 7.9ms, p95 10.94ms. Exits `0` (pass + SHA-256 `content_spec_hash`), `1` (fail with slot-scoped `fix_hint`), or `2` (incomplete).
> 3. Render HTML bound via `data-slot="<slot_id>"` and run `copygate audit` + `copygate a11y-agent` via headless Chromium at 1440x900 and 390x844 to catch heading skips, mobile overflow, WCAG contrast issues, unnamed controls, non-semantic clickable divs, and slot drift.
>
> It ships as a CLI, MCP v2 server (stdio and stateless HTTP, responses hard-capped at <= 2,500 tokens), `SKILL.md`, and a reusable GitHub Action (`muraphx/copygate@v1`). It is designed to sit beside visual/design tools like Impeccable, Taste Skill, Figma MCP, shadcn MCP, and Playwright MCP rather than replace them.
>
> **Reproducing locally:**
> `npm run build && npm run build:index && npm run proof && npm run bench`
>
> **Honest v1 limitations:**
> - Default vector search in the local SQLite corpus (`dist/corpus.sqlite`) uses deterministic FNV-1a signed feature hashing (`copygate-deterministic-hash-384d-v1`) so there are zero downloads and zero API keys. It is fast and reproducible, not as semantically expressive as a neural embedder (an optional `COPYGATE_EMBEDDER=hf` hook is included for `Xenova/multilingual-e5-small`).
> - The bundled v1 seed corpus is 645 curated rows (`en-US` primary, `pt-BR` as the first modular community pack). Community packs for `es`, `de`, `fr`, `ja`, `zh-CN`, and `ko` have a starter template (`rules/slop-template.yaml`) but are not authored yet.
> - Our 20-case adversarial check (`14/14` recall, `0/6` FP, `F1=1.000` vs `write-good` `F1=0.133` and `alex` `F1=0.133`) is a small regression suite focused on UI slop, grounding, and code-flag smuggling, not an exhaustive real-world benchmark.
> - `evals/briefs-v1.jsonl` has 60 stratified gold briefs validated by SHA-256, and live cross-model API runs require your own API keys.
>
> Happy to hear feedback on false positives, missing slop patterns, or locales you would like to add.
>
> Repo: https://github.com/muraphx/copygate

---

## 3. Publish Commands (npm + Official MCP Registry + `skills.sh`)

### npm (`copygate@1.0.0`)

```bash
# Authenticate once
npm login

# Verify everything locally before tagging
npm run build
npm run build:index
npm run eval:validate
npm test
npm pack --dry-run

# Option A: manual publish with provenance (if run in CI) or standard publish
npm publish --access public

# Option B: tag-driven release via .github/workflows/release.yml (OIDC provenance)
git tag v1.0.0
git push origin main --tags
```

### Official MCP Registry (`io.github.muraphx/copygate`)

```bash
# Install mcp-publisher (see https://github.com/modelcontextprotocol/registry)
# Verify server.json matches package.json version (1.0.0)
node -e 'console.log(JSON.parse(require("fs").readFileSync("server.json","utf8")).name)'

# Authenticate with GitHub namespace io.github.muraphx
mcp-publisher login github

# Publish server.json
mcp-publisher publish
```

### `skills.sh`

Ensure `skill/SKILL.md` is committed on `main` at `https://github.com/muraphx/copygate`. Users can install the skill via:

```bash
npx skills add muraphx/copygate --skill copygate
```

---

## 4. Draft Issue / PR Proposal for `dailydotdev/slop-bench`

**Title:** `Proposal: evaluate a deterministic zero-LLM copy/fact gate (copygate) alongside prompt-only skills`

**Body:**

> Hi maintainers,
>
> Thank you for publishing `slop-bench`. Seeing the empirical gap across 1,100 websites (6/18 skills worsening Claude Opus 5.5, Impeccable at 14.1 vs 12.5 baseline on Opus 5.5, Taste Skill at 19.0 with 5/25 invented sample figures, Hallmark 2, Impeccable 1, and "Let the layout do the explaining." reaching 5.3 on Fable 5.2) clarified something important: prompt-only instructions alone do not prevent fabricated numbers or regression under long context.
>
> I open-sourced `copygate` (MIT, Node >= 22, zero LLM calls inside the gate: https://github.com/muraphx/copygate). It takes a different approach from prompt-only skills by introducing a deterministic CI-style loop:
>
> 1. `FactLedger -> IASpec -> ContentSpec` before rendering (missing evidence fails closed as `[NEED: ...]` with exit `2`).
> 2. Deterministic Fast Gate (`copygate lint`) checking slot word/char budgets, EN/PT-BR slop rules, numeric/unit grounding, and code-span smuggling (exit `0`/`1`/`2`, `<200ms`).
> 3. Headless Chromium post-render checks (`copygate audit` and `copygate a11y-agent`) for heading hierarchy, mobile overflow, contrast, unnamed controls, and non-semantic clickable divs.
>
> Rather than claiming any score ahead of testing, I would love to propose adding a deterministic gated condition (for example: `baseline + copygate` and/or `impeccable + copygate`) to see objectively whether an external zero-LLM verifier reduces invented sample figures and slop counts on the exact same `slop-bench` prompts and rubric.
>
> If you are open to that experiment, I am happy to contribute the minimal adapter PR (CLI or MCP v2 stdio, zero API keys, zero telemetry, MIT).

---

## 5. Glama & `punkpeye/awesome-mcp-servers` Submission Blurb

### `punkpeye/awesome-mcp-servers` (one-line entry)

```markdown
- [muraphx/copygate](https://github.com/muraphx/copygate) 📇 🏠 - Zero-LLM Content-First and Anti-Slop Gate for AI-generated UIs (`app_ui`, `website_landing`, `visual_piece`): deterministic Fast Gate (`<200ms`), `FactLedger` metric grounding, hybrid offline SQLite corpus, and Playwright Accessibility Tree + WebMCP audit.
```

### Glama listing summary

- **Name:** `copygate`
- **Repository:** `https://github.com/muraphx/copygate`
- **MCP Registry ID:** `io.github.muraphx/copygate`
- **Transport:** `stdio` (default, zero env vars) and stateless `http`
- **Short description:** Deterministic, zero-LLM Content-First and Anti-Slop Gate for AI-generated UIs, websites, and visual assets. Enforces `FactLedger` metric grounding, slot budgets, EN/PT-BR anti-slop rules, and Playwright Accessibility Tree operability with responses capped at `<= 2,500` tokens.
- **License:** MIT
- **Tags:** `ux-writing`, `information-architecture`, `anti-slop`, `accessibility`, `playwright`, `webmcp`, `content-design`
