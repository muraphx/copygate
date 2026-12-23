---
name: copygate
description: Deterministic Content-First and Anti-Slop Gate for AI-generated app_ui, website_landing, and visual_piece assets. Zero LLM calls inside the gate.
version: 1.0.0
tools_required:
  - get_ia_blueprint
  - get_slot_contract
  - retrieve_examples
  - lint_content_spec
  - audit_rendered_ui
  - check_agent_operability
---

# copygate Content-First Protocol (6 Stages)

Separate content design from layout rendering. Lock verified, fact-grounded copy in `ContentSpec` before building UI, and treat approved strings as read-only inputs during render.

Surfaces: `app_ui`, `website_landing`, `visual_piece`. Locales: `en-US` (default), `pt-BR`. Verdicts: `pass` (`0`), `fail` (`1`), `incomplete` (`2`).

## Stage 0: Intake and FactLedger
- Classify input: `A_blank_intake` (fresh spec), `B_real_voice_draft` (mark real author phrases `preserve_verbatim: true`), or `C_point_edit` (list untouched slots in `locked_scope_slots`).
- Extract atomic verifiable facts `F1..Fn` into `FactLedger`.
- Never fabricate metrics, testimonials, timelines, or guarantees. Log gaps in `missing_facts[]` using `[NEED: concrete evidence]` with `unlock_path` and `safe_fallback`. Stop with `incomplete` (`2`) if a blocking fact is absent.

## Stage 1: IA Blueprint (`get_ia_blueprint` / `copygate blueprint`)
- Fetch IA constraints and Priority Guide template for `surface`, `domain`, and `locale`.
- Author `IASpec`: single `primary_goal`, contiguous `priority_guide` ranks `1..N`, `nav_tree` (3-7 items, depth <= 2; empty for `visual_piece`), `ooux_objects` (required for `app_ui`), and non-empty `excluded_sections`.

## Stage 2: Medium Selection (`get_slot_contract` / `copygate contract`)
- Fetch slot budgets (`min_words`, `max_words`, `max_chars` with locale multiplier) and A11y rules.
- Set `medium` per block: `text`, `metric`, `interactive`, `diagram_table`, or `remove`. Omit prose whenever UI state communicates the information directly.

## Stage 3: Slot-Budgeted Writing (`retrieve_examples` / `copygate examples`)
- Pull <= 1,500 tokens of contrastive pairs and design system guidelines for the active `surface`, `slot`, and `locale`.
- Draft `ContentSpec` honoring `min_words` (anti-false-conciseness floor) and `max_words`/`max_chars`.
- Pass the Three-Question Gate on high-impact slots: Visualizable, Falsifiable against `FactLedger`, and passes the competitor Swap Test.
- Attach `fact_refs` on every numeric, superlative, guarantee, or social-proof claim, plus `a11y_semantics` (`role`, `accessible_name`, `state`, optional `webmcp_action`).

## Stage 4: Fast Gate (`lint_content_spec` / `copygate lint`)
- Run deterministic `<200ms` verification on `fact_ledger`, `ia_spec`, and `content_spec`.
- On `fail` (`1`), patch ONLY slots listed in `violations[]` using `fix_hint` (**max 2 repair cycles**).
- On `incomplete` (`2`), stop and surface `incomplete_reasons` and `unlock_path` to the human.
- Advance to Stage 5 only on `pass` (`0`) with `content_spec_hash` (SHA-256).

## Stage 5: Read-Only Render
- Freeze `ContentSpec` (`locked: true`). Never paraphrase copy, add decorative badges, or invent filler cards.
- Bind text elements via `data-slot="<slot_id>"` on semantic HTML (`<main>`, `<nav>`, `<h1>..<h3>`, `<button>`, `<a href>`, `<label for>`), `#slot:<slot_id>` in Figma, or `contentRef` in AG-UI/A2UI.

## Stage 6: Post-Render and Dual-Audience Audit
- Run `audit_rendered_ui` (`copygate audit`) with `content_spec` and `check_agent_operability` (`copygate a11y-agent`).
- Repair DOM headings, nav depth, Accessibility Tree, contrast, overflow, or drift in at most **2 cycles** without altering locked copy; otherwise fail closed with `VerificationReport`.
