# Contributing to copygate

Thank you for helping keep AI-generated UI copy grounded, accessible, and free of filler.

`copygate` is global-first (`en-US` primary), 100% standalone, and zero-LLM inside the gate. Every change must remain deterministic, fast (`<200ms` Fast Gate), and backed by tests.

## Local Setup and Verification

Requires Node.js `>= 22.0.0`.

```bash
npm ci
npm run build
npm run build:index
npm run eval:validate
npm test
npm run bench
npm pack --dry-run
```

For browser audit changes (`src/audit/playwright-audit.ts`) or proof regeneration (`npm run proof`), install Chromium once:

```bash
npx playwright install chromium
```

Zero postinstall network hooks are allowed in `package.json`.

## Adding a Community Locale Pack

`pt-BR` (`rules/slop-ptbr.yaml`) is the reference community locale pack. We welcome native-reviewed packs for `es`, `de`, `fr`, `ja`, `zh-CN`, `ko`, and other locales.

1. Copy [`rules/slop-template.yaml`](rules/slop-template.yaml) to `rules/slop-<locale>.yaml`.
2. Fill in each slop family with native-language patterns (empty vocab, contextual buzzwords, contrast templates, negation lists, temporal runway, significance inflation, actorless passive, chatbot framing, anthropomorphism, generic CTAs, and vague error copy).
3. Avoid nested quantifiers in regexes. `assertSafeRegex` in `src/core/slop-engine.ts` rejects unsafe patterns at load time.
4. Register the new locale in:
   - `src/core/schemas.ts` (`LocaleSchema`)
   - `src/core/slop-engine.ts` (`loadSlopRuleset` filename map)
   - `rules/budgets.yaml` (if word/character expansion differs from `en-US`)
   - `src/core/fact-grounding.ts` (locale superlative, social-proof, and guarantee patterns)
5. Add tests in `tests/fast-gate-verifier.test.ts` covering:
   - At least one positive slop match per rule family
   - At least 10 real, clean native UI strings with `0%` blocking false positives

## Adding Contrastive Corpus Pairs

The offline hybrid SQLite corpus (`corpus/`) powers `copygate examples`. To contribute pairs:

1. Add JSONL entries to the matching file:
   - `corpus/counterfactuals.jsonl`: paired before/after UI rewrites
   - `corpus/slop.jsonl`: negative AI-slop tells
   - `corpus/guidelines.jsonl`: sourced IA, UX writing, or accessibility rules
2. Keep every example realistic, concrete, and free of invented customer metrics.
3. Rebuild and verify the index:
   ```bash
   npm run build:index
   npm test
   ```

## Zero-Slop PR Rules

- **Zero em-dashes (`\u2014`)** in authored code, rules, docs, and corpus entries. Use periods, colons, parentheses, or commas instead.
- **Zero invented numbers or benchmarks.** If you cite a metric, include the command or fixture that reproduces it.
- **Never bypass the Content-First model.** Keep `stdout` strictly clean JSON/JSON-RPC and send diagnostics to `stderr`.
- **Keep edits surgical.** Pair behavior changes with native `node:test` tests in `tests/`.
- **Do not modify `evals/briefs-v1.jsonl` casually.** It is frozen and SHA-256 verified against `evals/manifest.json`.
- If you update `docs/proof-fixtures/`, re-run `npm run proof` so screenshots and `docs/proof/metrics.json` stay reconciled.

## Pull Request Checklist

- [ ] `npm run build` passes cleanly
- [ ] `npm run build:index` passes cleanly
- [ ] `npm run eval:validate` passes cleanly
- [ ] `npm test` passes cleanly
- [ ] `npm pack --dry-run` includes only intended package files
- [ ] Zero em-dashes (`\u2014`) and zero personal paths/secrets in the diff
