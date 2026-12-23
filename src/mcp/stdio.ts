#!/usr/bin/env node
// Shield stdout BEFORE importing native or heavy dependencies so JSON-RPC framing stays 100% clean.
const writeStderr = (...args: unknown[]): void => {
  process.stderr.write(`${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`);
};
console.log = writeStderr;
console.info = writeStderr;
console.debug = writeStderr;
console.warn = writeStderr;

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createCopygateMcpServer } from "./server.js";
import { closeAllCorpusHandles } from "../db/search.js";
import { logStderr } from "../shared/logger.js";

export async function startStdioMcpServer(options?: { allowLocal?: boolean }): Promise<void> {
  const allowLocal =
    options?.allowLocal ?? process.env.MCP_ALLOW_LOCALHOST_AUDIT === "true";
  const server = createCopygateMcpServer({ allowLocal });
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    await closeAllCorpusHandles();
    await server.close().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await server.connect(transport);
  logStderr("info", "mcp-stdio", "server_ready", { version: "1.0.0" });
}

// Run when invoked directly
const isDirect =
  process.argv[1] &&
  (process.argv[1].endsWith("stdio.js") || process.argv[1].endsWith("stdio.ts"));
if (isDirect) {
  startStdioMcpServer().catch((err) => {
    logStderr("error", "mcp-stdio", "fatal_startup_error", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
