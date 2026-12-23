#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  handleAuditRenderedUI,
  handleCheckAgentOperability,
  handleGetIABlueprint,
  handleGetSlotContract,
  handleLintContentSpec,
  handleRetrieveExamples,
} from "./tools/index.js";
import { startStdioMcpServer } from "./mcp/stdio.js";
import { startHttpMcpServer } from "./mcp/http.js";
import { EXIT_INCOMPLETE, EXIT_PASS } from "./shared/exit-codes.js";
import { SecurityError } from "./shared/security.js";
import { closeAllCorpusHandles } from "./db/search.js";

const HELP_TEXT = `copygate - Content-First and Anti-Slop Gate for AI-generated UIs, websites, and visual assets

Usage:
  copygate <command> [options]

Commands:
  blueprint   Get IA constraints, Priority Guide template, and excluded sections
  contract    Get slot word/char budgets and rules for a surface and locale
  examples    Retrieve contrastive anti-slop examples and guidelines from SQLite corpus
  lint        Run deterministic Fast Gate (<200ms) on FactLedger + IASpec + ContentSpec
  audit       Run Playwright Render Gate (1440x900 + 390x844) on HTML or URL
  a11y-agent  Run Accessibility Tree and WebMCP operability audit on HTML or URL
  serve       Start MCP server (--mcp --transport stdio|http [--port 8787])

Common Options:
  --surface <app_ui|website_landing|visual_piece>
  --locale <en-US|pt-BR>          Default: en-US
  --json                          Emit machine-readable JSON on stdout (default)
  --pretty                        Pretty-print JSON on stdout
  --allow-local                   Allow loopback URLs for local audit/a11y-agent
  --help, -h                      Show this help

Exit Codes:
  0  pass (or successful read command)
  1  fail (deterministic blocking violation)
  2  incomplete (unresolved [NEED] / indeterminate check) or invalid input / SSRF block
`;

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? "help";
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "-h" || token === "--help") {
      flags.help = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    }
  }

  return { command, flags };
}

function strFlag(flags: Record<string, string | boolean>, ...names: string[]): string | undefined {
  for (const name of names) {
    const val = flags[name];
    if (typeof val === "string") return val;
  }
  return undefined;
}

function boolFlag(flags: Record<string, string | boolean>, ...names: string[]): boolean {
  for (const name of names) {
    const val = flags[name];
    if (val === true || val === "true") return true;
  }
  return false;
}

function readJsonFile(filePath: string): Record<string, unknown> {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

function readStdinText(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (c: Buffer) => chunks.push(c));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

function readHtmlArg(value: string): string {
  const maybePath = path.resolve(value);
  if (!value.trim().startsWith("<") && fs.existsSync(maybePath) && fs.statSync(maybePath).isFile()) {
    return fs.readFileSync(maybePath, "utf8");
  }
  return value;
}

function emitJson(payload: unknown, pretty: boolean): void {
  const text = pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
  process.stdout.write(`${text}\n`);
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv.slice(2));
  const pretty = boolFlag(flags, "pretty");

  if (command === "help" || command === "--help" || command === "-h" || boolFlag(flags, "help")) {
    process.stdout.write(HELP_TEXT);
    process.exit(EXIT_PASS);
  }

  try {
    switch (command) {
      case "blueprint": {
        const res = handleGetIABlueprint({
          surface: (strFlag(flags, "surface") ?? "website_landing") as "app_ui" | "website_landing" | "visual_piece",
          domain: strFlag(flags, "domain") ?? "b2b_saas",
          locale: (strFlag(flags, "locale") ?? "en-US") as "en-US" | "pt-BR",
          goal: strFlag(flags, "goal"),
        });
        emitJson(res, pretty);
        process.exit(EXIT_PASS);
      }

      case "contract": {
        const slotsCsv = strFlag(flags, "slots");
        const res = handleGetSlotContract({
          surface: (strFlag(flags, "surface") ?? "website_landing") as "app_ui" | "website_landing" | "visual_piece",
          locale: (strFlag(flags, "locale") ?? "en-US") as "en-US" | "pt-BR",
          slots: slotsCsv ? slotsCsv.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
        });
        emitJson(res, pretty);
        process.exit(EXIT_PASS);
      }

      case "examples": {
        const query = strFlag(flags, "query") ?? strFlag(flags, "q") ?? "";
        const limitRaw = strFlag(flags, "limit");
        const res = await handleRetrieveExamples({
          surface: (strFlag(flags, "surface") ?? "website_landing") as "app_ui" | "website_landing" | "visual_piece",
          slot: strFlag(flags, "slot"),
          locale: (strFlag(flags, "locale") ?? "en-US") as "en-US" | "pt-BR",
          query,
          label: strFlag(flags, "label") as
            | "counterfactual"
            | "no_slop"
            | "no_slop_rule"
            | "slop"
            | "paired_rewrite"
            | "missing_fact_refusal"
            | "false_conciseness"
            | undefined,
          limit: limitRaw ? Number.parseInt(limitRaw, 10) : 4,
          include_guidelines: strFlag(flags, "include-guidelines") !== "false",
        });
        await closeAllCorpusHandles();
        emitJson(res, pretty);
        process.exit(EXIT_PASS);
      }

      case "lint": {
        let factLedger: Record<string, unknown>;
        let iaSpec: Record<string, unknown>;
        let contentSpec: Record<string, unknown>;

        if (boolFlag(flags, "stdin")) {
          const stdinRaw = await readStdinText();
          const bundle = JSON.parse(stdinRaw) as Record<string, unknown>;
          factLedger = (bundle.fact_ledger ?? bundle.factLedger ?? {}) as Record<string, unknown>;
          iaSpec = (bundle.ia_spec ?? bundle.iaSpec ?? {}) as Record<string, unknown>;
          contentSpec = (bundle.content_spec ?? bundle.contentSpec ?? {}) as Record<string, unknown>;
        } else {
          const ledgerFile = strFlag(flags, "facts", "ledger");
          const iaFile = strFlag(flags, "ia");
          const contentFile = strFlag(flags, "content");
          if (!ledgerFile || !iaFile || !contentFile) {
            emitJson(
              {
                status: "error",
                exit_code: EXIT_INCOMPLETE,
                error_code: "INVALID_INPUT",
                message: "Provide --facts <file> --ia <file> --content <file> or --stdin.",
              },
              pretty,
            );
            process.exit(EXIT_INCOMPLETE);
          }
          factLedger = readJsonFile(ledgerFile);
          iaSpec = readJsonFile(iaFile);
          contentSpec = readJsonFile(contentFile);
        }

        const report = handleLintContentSpec({
          fact_ledger: factLedger,
          ia_spec: iaSpec,
          content_spec: contentSpec,
          max_violations: strFlag(flags, "max-violations")
            ? Number.parseInt(strFlag(flags, "max-violations")!, 10)
            : 15,
          strict_passive: boolFlag(flags, "strict-passive"),
        });
        emitJson(report, pretty);
        process.exit(report.exit_code);
      }

      case "audit": {
        const url = strFlag(flags, "url");
        const htmlArg = strFlag(flags, "html");
        const contentFile = strFlag(flags, "content");
        const vpCsv = strFlag(flags, "viewports");
        const viewports = vpCsv
          ? (vpCsv.split(",").map((s) => s.trim()) as Array<"1440x900" | "390x844">)
          : (["1440x900", "390x844"] as Array<"1440x900" | "390x844">);

        const report = await handleAuditRenderedUI({
          url,
          html: htmlArg ? readHtmlArg(htmlArg) : undefined,
          surface: (strFlag(flags, "surface") ?? "website_landing") as "app_ui" | "website_landing" | "visual_piece",
          locale: (strFlag(flags, "locale") ?? "en-US") as "en-US" | "pt-BR",
          viewports,
          content_spec: contentFile ? readJsonFile(contentFile) : undefined,
          allow_local: boolFlag(flags, "allow-local", "allow-localhost"),
        });
        emitJson(report, pretty);
        process.exit(report.exit_code);
      }

      case "a11y-agent": {
        const url = strFlag(flags, "url");
        const htmlArg = strFlag(flags, "html");
        const report = await handleCheckAgentOperability({
          url,
          html: htmlArg ? readHtmlArg(htmlArg) : undefined,
          surface: (strFlag(flags, "surface") ?? "app_ui") as "app_ui" | "website_landing" | "visual_piece",
          locale: (strFlag(flags, "locale") ?? "en-US") as "en-US" | "pt-BR",
          require_webmcp_hints: boolFlag(flags, "require-webmcp-hints"),
          allow_local: boolFlag(flags, "allow-local", "allow-localhost"),
        });
        emitJson(report, pretty);
        process.exit(report.exit_code);
      }

      case "serve": {
        const transport = strFlag(flags, "transport") ?? "stdio";
        if (transport === "http") {
          const portRaw = strFlag(flags, "port");
          await startHttpMcpServer({
            port: portRaw ? Number.parseInt(portRaw, 10) : undefined,
            host: strFlag(flags, "host"),
            allowUnauthenticated: boolFlag(flags, "allow-unauthenticated"),
          });
          return;
        }
        await startStdioMcpServer({
          allowLocal: boolFlag(flags, "allow-local", "allow-localhost"),
        });
        return;
      }

      default: {
        emitJson(
          {
            status: "error",
            exit_code: EXIT_INCOMPLETE,
            error_code: "INVALID_INPUT",
            message: `Unknown command '${command}'. Run 'copygate --help' for usage.`,
          },
          pretty,
        );
        process.exit(EXIT_INCOMPLETE);
      }
    }
  } catch (err) {
    await closeAllCorpusHandles();
    if (err instanceof SecurityError) {
      emitJson(
        {
          status: "error",
          exit_code: EXIT_INCOMPLETE,
          error_code: err.code,
          message: err.message,
        },
        pretty,
      );
      process.exit(EXIT_INCOMPLETE);
    }
    emitJson(
      {
        status: "error",
        exit_code: EXIT_INCOMPLETE,
        error_code: "INVALID_INPUT",
        message: err instanceof Error ? err.message : String(err),
      },
      pretty,
    );
    process.exit(EXIT_INCOMPLETE);
  }
}

main();
