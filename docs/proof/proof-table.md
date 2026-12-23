# copygate Verified Before vs After Proof Table

All numbers below were measured deterministically by `runFastGate` (exact pre-slice counts) and `runRenderAudit` via `evals/generate-proof.ts`.

| Surface | Condition | Words | Word Delta | Slop Errors / Warn / Total (per 1k) | Fact Grounding | Slot Budget Pass | A11y Agent Score | Fast / Render Gate |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Website Landing (Portline)** | Before (Raw LLM) | 173 | baseline | 36 / 7 / 43 (248.555) | 0% | 14.3% | 86% | `fail` (64) / `fail` (15) |
| **Website Landing (Portline)** | After (copygate) | **101** | **-41.6%** | **0 / 0 / 0 (0)** | **100%** | **100%** | **100%** | `pass` (0) / `pass` (0) |
| **App UI (LedgerGrid)** | Before (Raw LLM) | 106 | baseline | 14 / 1 / 15 (141.509) | 0% | 25% | 78% | `fail` (34) / `fail` (14) |
| **App UI (LedgerGrid)** | After (copygate) | **84** | **-20.8%** | **0 / 0 / 0 (0)** | **100%** | **100%** | **100%** | `pass` (0) / `pass` (0) |
| **Visual Piece (TraceBench 1200x630)** | Before (Raw LLM) | 50 | baseline | 11 / 0 / 11 (220) | 0% | 25% | 50% | `fail` (21) / `fail` (6) |
| **Visual Piece (TraceBench 1200x630)** | After (copygate) | **13** | **-74%** | **0 / 0 / 0 (0)** | **100%** | **100%** | **100%** | `pass` (0) / `pass` (0) |

## Side-by-Side Visual Comparisons

### Website Landing (Portline)

![Website Landing (Portline) Before vs After](./landing-comparison.png)

### App UI (LedgerGrid)

![App UI (LedgerGrid) Before vs After](./app-comparison.png)

### Visual Piece (TraceBench 1200x630)

![Visual Piece (TraceBench 1200x630) Before vs After](./visual-comparison.png)

