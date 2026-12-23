#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { createCopygateMcpServer } from "./server.js";
import { openCorpusDb } from "../db/sqlite.js";
import { closeAllCorpusHandles } from "../db/search.js";
import { logStderr } from "../shared/logger.js";
import { getPackageRoot, resolveCorpusDbPath, resolveSchemasDir } from "../shared/paths.js";

const MAX_BODY_BYTES = 1_048_576; // 1 MB
const ALLOWED_SCHEMAS = new Set([
  "fact-ledger.schema.json",
  "ia-spec.schema.json",
  "content-spec.schema.json",
  "verification-report.schema.json",
]);

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

export interface HttpServerOptions {
  port?: number;
  host?: string;
  authToken?: string;
  allowUnauthenticated?: boolean;
  dbPath?: string;
}

function tokensEqual(provided: string, expected: string): boolean {
  const hashA = crypto.createHash("sha256").update(provided, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function isUnauthAllowed(options: HttpServerOptions): boolean {
  return (
    options.allowUnauthenticated === true ||
    process.env.MCP_ALLOW_UNAUTHENTICATED === "true" ||
    process.argv.includes("--allow-unauthenticated")
  );
}

export function createCopygateHttpServer(options: HttpServerOptions = {}): http.Server {
  const rawToken = options.authToken ?? process.env.MCP_AUTH_TOKEN;
  const authToken = rawToken && rawToken.trim().length > 0 ? rawToken.trim() : undefined;
  const allowUnauth = isUnauthAllowed(options);
  const startedAt = Date.now();

  return http.createServer(async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "INVALID_URL" }));
      return;
    }
    const pathname = url.pathname;

    // 1. Health endpoint
    if (req.method === "GET" && pathname === "/health") {
      try {
        const dbPath = resolveCorpusDbPath(options.dbPath);
        const { db } = await openCorpusDb(dbPath, { readonly: true });
        db.prepare("SELECT 1").get();
        db.close();
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(
          JSON.stringify({
            status: "ok",
            service: "copygate",
            version: "1.0.0",
            uptime_s: Math.floor((Date.now() - startedAt) / 1000),
          }),
        );
      } catch {
        res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ status: "degraded", error: "CORPUS_UNAVAILABLE" }));
      }
      return;
    }

    // 2. /llms.txt discovery manifest
    if (req.method === "GET" && pathname === "/llms.txt") {
      const llmsPath = path.join(getPackageRoot(), "llms.txt");
      if (!fs.existsSync(llmsPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("llms.txt not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(fs.readFileSync(llmsPath, "utf8"));
      return;
    }

    // 3. /schemas/:name.json (strict whitelist, zero path traversal)
    if (req.method === "GET" && pathname.startsWith("/schemas/")) {
      const name = pathname.slice("/schemas/".length);
      if (!ALLOWED_SCHEMAS.has(name)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "SCHEMA_NOT_FOUND" }));
        return;
      }
      const schemaPath = path.join(resolveSchemasDir(), name);
      if (!fs.existsSync(schemaPath)) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "SCHEMA_NOT_BUILT" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/schema+json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(fs.readFileSync(schemaPath, "utf8"));
      return;
    }

    // 4. /mcp stateless Streamable HTTP transport (fail-closed auth)
    if (pathname === "/mcp") {
      if (!authToken && !allowUnauth) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "AUTH_TOKEN_REQUIRED" }));
        return;
      }
      if (authToken) {
        const header = req.headers.authorization ?? "";
        const expected = `Bearer ${authToken}`;
        if (!tokensEqual(header, expected)) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "UNAUTHORIZED" }));
          return;
        }
      }

      try {
        const parsedBody = req.method === "POST" ? await readJsonBody(req) : undefined;
        const server = createCopygateMcpServer({ allowLocal: false, dbPath: options.dbPath });
        const transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await server.connect(transport);
        res.setHeader("Cache-Control", "no-store");
        await transport.handleRequest(req, res, parsedBody);
        await server.close().catch(() => undefined);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = msg === "BODY_TOO_LARGE" ? 413 : msg === "INVALID_JSON" ? 400 : 500;
        if (!res.headersSent) {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: msg }));
        }
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
}

export async function startHttpMcpServer(options: HttpServerOptions = {}): Promise<http.Server> {
  const rawToken = options.authToken ?? process.env.MCP_AUTH_TOKEN;
  const authToken = rawToken && rawToken.trim().length > 0 ? rawToken.trim() : undefined;
  const allowUnauth = isUnauthAllowed(options);
  if (!authToken && !allowUnauth) {
    throw new Error(
      "MCP_AUTH_TOKEN is required to start the HTTP MCP server. Set MCP_AUTH_TOKEN or pass --allow-unauthenticated (MCP_ALLOW_UNAUTHENTICATED=true).",
    );
  }
  const port = options.port ?? (Number.parseInt(process.env.PORT ?? "8787", 10) || 8787);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const server = createCopygateHttpServer({ ...options, authToken, allowUnauthenticated: allowUnauth });

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });

  logStderr("info", "mcp-http", "server_listening", { host, port });

  const shutdown = async () => {
    await closeAllCorpusHandles();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  return server;
}

const isDirect =
  process.argv[1] &&
  (process.argv[1].endsWith("http.js") || process.argv[1].endsWith("http.ts"));
if (isDirect) {
  startHttpMcpServer().catch((err) => {
    logStderr("error", "mcp-http", "fatal_startup_error", {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
