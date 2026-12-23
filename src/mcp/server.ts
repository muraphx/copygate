import { McpServer } from "@modelcontextprotocol/server";
import {
  AuditRenderedUIInputSchema,
  CheckAgentOperabilityInputSchema,
  GetIABlueprintInputSchema,
  GetSlotContractInputSchema,
  LintContentSpecInputSchema,
  RetrieveExamplesInputSchema,
  handleAuditRenderedUI,
  handleCheckAgentOperability,
  handleGetIABlueprint,
  handleGetSlotContract,
  handleLintContentSpec,
  handleRetrieveExamples,
} from "../tools/index.js";
import { SecurityError } from "../shared/security.js";

function toToolResult(payload: Record<string, unknown>, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

function toErrorResult(err: unknown) {
  if (err instanceof SecurityError) {
    return toToolResult(
      {
        status: "error",
        exit_code: 2,
        error_code: err.code,
        message: err.message,
      },
      true,
    );
  }
  return toToolResult(
    {
      status: "error",
      exit_code: 2,
      error_code: "INTERNAL_ERROR",
      message: err instanceof Error ? err.message : String(err),
    },
    true,
  );
}

export interface CreateServerOptions {
  allowLocal?: boolean;
  dbPath?: string;
}

export function createCopygateMcpServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer(
    {
      name: "copygate",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // 1. get_ia_blueprint
  server.registerTool(
    "get_ia_blueprint",
    {
      title: "Get Information Architecture Blueprint",
      description:
        "Stage 1: Returns IA constraints, Priority Guide template, and default excluded_sections for a surface and domain (<= 900 tokens).",
      inputSchema: GetIABlueprintInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return toToolResult(handleGetIABlueprint(args));
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  // 2. get_slot_contract
  server.registerTool(
    "get_slot_contract",
    {
      title: "Get Slot Budget Contract",
      description:
        "Stages 2-3: Returns exact min/max word and character budgets (with locale multiplier), structural patterns, and A11y rules per slot (<= 1,200 tokens).",
      inputSchema: GetSlotContractInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return toToolResult(handleGetSlotContract(args));
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  // 3. retrieve_examples
  server.registerTool(
    "retrieve_examples",
    {
      title: "Retrieve Contrastive Corpus Examples",
      description:
        "Stage 3: Hybrid SQLite FTS5 + sqlite-vec RRF search over 645 verified UI, guideline, and contrastive anti-slop records (<= 1,500 tokens).",
      inputSchema: RetrieveExamplesInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return toToolResult(await handleRetrieveExamples(args, options.dbPath));
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  // 4. lint_content_spec
  server.registerTool(
    "lint_content_spec",
    {
      title: "Lint ContentSpec (Deterministic Fast Gate)",
      description:
        "Stage 4: Runs deterministic <200ms verification (Zod schemas, EN/PT-BR slop rules, word/char budgets, redundancy, fact grounding, [NEED] gaps) and emits a content_spec_hash on pass.",
      inputSchema: LintContentSpecInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        return toToolResult(handleLintContentSpec(args) as unknown as Record<string, unknown>);
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  // 5. audit_rendered_ui
  server.registerTool(
    "audit_rendered_ui",
    {
      title: "Audit Rendered UI (Playwright 1440/390)",
      description:
        "Stage 6: Renders HTML or an SSRF-checked URL in headless Chromium at 1440x900 and 390x844 to verify headings, nav depth, Accessibility Tree, text-to-viewport ratio, overflow, WCAG AA contrast, and ContentSpec drift.",
      inputSchema: AuditRenderedUIInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const allowLocal =
          Boolean(args.allow_local || options.allowLocal) &&
          process.env.MCP_ALLOW_LOCALHOST_AUDIT !== "false";
        const report = await handleAuditRenderedUI({ ...args, allow_local: allowLocal });
        return toToolResult(report as unknown as Record<string, unknown>);
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  // 6. check_agent_operability
  server.registerTool(
    "check_agent_operability",
    {
      title: "Check Dual-Audience A11y and WebMCP Operability",
      description:
        "Stage 6B: Inspects the Accessibility Tree for 100% named controls, zero non-semantic clickable divs, zero generic CTAs, form error binding, and declarative WebMCP readiness.",
      inputSchema: CheckAgentOperabilityInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        const allowLocal =
          Boolean(args.allow_local || options.allowLocal) &&
          process.env.MCP_ALLOW_LOCALHOST_AUDIT !== "false";
        const report = await handleCheckAgentOperability({ ...args, allow_local: allowLocal });
        return toToolResult(report as unknown as Record<string, unknown>);
      } catch (err) {
        return toErrorResult(err);
      }
    },
  );

  return server;
}
