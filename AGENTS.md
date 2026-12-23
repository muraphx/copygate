# AGENTS.md - copygate Repository Guide

`copygate` is a standalone, zero-LLM-call deterministic gate for Information Architecture, UX writing, conversion copy, and Dual-Audience Accessibility Tree operability across `app_ui`, `website_landing`, and `visual_piece` (`en-US` primary, `pt-BR` secondary).

## Exact Commands
- `copygate blueprint --surface <s\> --domain <d\> [--locale en-US|pt-BR]`
- `copygate contract --surface <s\> [--locale en-US|pt-BR] [--slots a,b]`
- `copygate examples --surface <s\> --slot <sl\> --query "<q>" [--locale en-US|pt-BR] [--limit 4]`
- `copygate lint --facts <file> --ia <file> --content <file>` (or `--stdin`)
- `copygate audit --html <file|str> [--content <file>] [--surface <s>] [--viewports 1440x900,390x844]`
- `copygate a11y-agent --html <file|str> [--locale en-US|pt-BR] [--require-webmcp-hints]`
- `copygate serve --mcp --transport stdio|http [--port 8787]`

## Exit Codes
- `0`: `pass` (or successful read command)
- `1`: `fail` (deterministic blocking error; repair listed slots, max 2 loops)
- `2`: `incomplete` (unresolved `[NEED: ...]` or indeterminate check) or invalid input / SSRF block

## Mandatory Rules for Agents
1. Never edit copy directly in rendered UI outside an approved `ContentSpec`.
2. Never invent metrics, testimonials, or guarantees; emit `[NEED: evidence]` instead.
3. Keep `stdout` strictly clean JSON/JSON-RPC; send all diagnostics to `stderr`.
4. Read `skill/SKILL.md` for the complete 6-stage protocol and `schemas/*.schema.json` for Draft 2020-12 contracts.
5. Build and verify with `npm run build`, `npm run build:index`, and `npm test` (native `node:test`).
