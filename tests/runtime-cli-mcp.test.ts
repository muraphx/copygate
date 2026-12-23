import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { createCopygateHttpServer } from "../src/mcp/http.js";
import { sanitizeInlineHtml, validateAuditUrl } from "../src/shared/security.js";
import { estimateTokens } from "../src/shared/token-budget.js";
import { getPackageRoot } from "../src/shared/paths.js";
import { makeValidLandingFixture } from "./fixtures.js";

const ROOT = getPackageRoot();
const CLI_PATH = path.join(ROOT, "dist", "cli.js");
const STDIO_PATH = path.join(ROOT, "dist", "mcp", "stdio.js");

describe("CLI, MCP Stdio/HTTP Runtime, Security, and Token Budgets", () => {
  it("runs CLI blueprint, contract, examples, and lint with exit codes 0, 1, and 2", () => {
    // blueprint -> 0
    const bp = spawnSync(
      process.execPath,
      [CLI_PATH, "blueprint", "--surface", "website_landing", "--domain", "devtools"],
      { encoding: "utf8" },
    );
    assert.equal(bp.status, 0);
    const bpJson = JSON.parse(bp.stdout) as Record<string, unknown>;
    assert.equal(bpJson.surface, "website_landing");
    assert.equal(bpJson.locale, "en-US");

    // contract -> 0
    const ct = spawnSync(
      process.execPath,
      [CLI_PATH, "contract", "--surface", "app_ui", "--locale", "pt-BR"],
      { encoding: "utf8" },
    );
    assert.equal(ct.status, 0);
    const ctJson = JSON.parse(ct.stdout) as { locale_char_multiplier: number };
    assert.equal(ctJson.locale_char_multiplier, 1.18);

    // lint pass -> 0
    const fxPass = makeValidLandingFixture("en-US");
    const lintPass = spawnSync(process.execPath, [CLI_PATH, "lint", "--stdin"], {
      input: JSON.stringify({
        fact_ledger: fxPass.factLedger,
        ia_spec: fxPass.iaSpec,
        content_spec: fxPass.contentSpec,
      }),
      encoding: "utf8",
    });
    assert.equal(lintPass.status, 0);
    const passJson = JSON.parse(lintPass.stdout) as { status: string; content_spec_hash: string };
    assert.equal(passJson.status, "pass");
    assert.match(passJson.content_spec_hash, /^[a-f0-9]{64}$/);

    // lint fail -> 1
    const fxFail = makeValidLandingFixture("en-US");
    fxFail.contentSpec.slots[0]!.content = "Unlock seamless revolutionary PostgreSQL synergy";
    const lintFail = spawnSync(process.execPath, [CLI_PATH, "lint", "--stdin"], {
      input: JSON.stringify({
        fact_ledger: fxFail.factLedger,
        ia_spec: fxFail.iaSpec,
        content_spec: fxFail.contentSpec,
      }),
      encoding: "utf8",
    });
    assert.equal(lintFail.status, 1);
    const failJson = JSON.parse(lintFail.stdout) as { status: string; exit_code: number };
    assert.equal(failJson.status, "fail");
    assert.equal(failJson.exit_code, 1);

    // lint incomplete -> 2
    const fxInc = makeValidLandingFixture("en-US");
    fxInc.contentSpec.slots[1]!.content = "[NEED: verified production latency metric]";
    fxInc.contentSpec.slots[1]!.fact_refs = [];
    const lintInc = spawnSync(process.execPath, [CLI_PATH, "lint", "--stdin"], {
      input: JSON.stringify({
        fact_ledger: fxInc.factLedger,
        ia_spec: fxInc.iaSpec,
        content_spec: fxInc.contentSpec,
      }),
      encoding: "utf8",
    });
    assert.equal(lintInc.status, 2);
    const incJson = JSON.parse(lintInc.stdout) as { status: string; exit_code: number };
    assert.equal(incJson.status, "incomplete");
    assert.equal(incJson.exit_code, 2);

    // SSRF blocked via CLI -> exit 2
    const ssrf = spawnSync(
      process.execPath,
      [CLI_PATH, "audit", "--url", "http://169.254.169.254/latest/meta-data"],
      { encoding: "utf8" },
    );
    assert.equal(ssrf.status, 2);
    const ssrfJson = JSON.parse(ssrf.stdout) as { error_code: string };
    assert.equal(ssrfJson.error_code, "SSRF_BLOCKED");
  });

  it("serves clean JSON-RPC 2.0 over MCP stdio with exactly 6 tools and executes tools/call", async () => {
    const child = spawn(process.execPath, [STDIO_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutLines: string[] = [];
    let buffer = "";

    const waitForResponse = (id: number): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for MCP response id=${id}`)), 8000);
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          let idx: number;
          while ((idx = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line) continue;
            stdoutLines.push(line);
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (msg.id === id) {
              clearTimeout(timer);
              child.stdout.off("data", onData);
              resolve(msg);
              return;
            }
          }
        };
        child.stdout.on("data", onData);
      });

    try {
      // 1. initialize
      const initPromise = waitForResponse(1);
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "copygate-test", version: "1.0.0" },
          },
        })}\n`,
      );
      const initRes = await initPromise;
      assert.ok(initRes.result, "Expected initialize result");

      // 2. notifications/initialized
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      // 3. tools/list
      const listPromise = waitForResponse(2);
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
      );
      const listRes = await listPromise;
      const tools = (listRes.result as { tools: Array<{ name: string; description: string }> }).tools;
      assert.equal(tools.length, 6);
      assert.deepEqual(
        tools.map((t) => t.name).sort(),
        [
          "audit_rendered_ui",
          "check_agent_operability",
          "get_ia_blueprint",
          "get_slot_contract",
          "lint_content_spec",
          "retrieve_examples",
        ],
      );
      for (const tool of tools) {
        assert.ok(tool.description && tool.description.length > 10);
      }

      // 4. tools/call (get_ia_blueprint)
      const callPromise = waitForResponse(3);
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "get_ia_blueprint",
            arguments: { surface: "visual_piece", domain: "paid_social_ad", locale: "en-US" },
          },
        })}\n`,
      );
      const callRes = await callPromise;
      const content = (callRes.result as { content: Array<{ text: string }> }).content;
      const parsed = JSON.parse(content[0]!.text) as { surface: string };
      assert.equal(parsed.surface, "visual_piece");

      // 100% of stdout lines must be valid JSON-RPC 2.0 envelopes
      for (const line of stdoutLines) {
        const obj = JSON.parse(line) as { jsonrpc?: string };
        assert.equal(obj.jsonrpc, "2.0");
      }
    } finally {
      child.stdin.end();
      child.kill();
    }
  });

  it("exposes /health, /llms.txt, /schemas/:name.json, blocks path traversal, and fails closed on HTTP auth", async () => {
    // 1. Default server without token MUST fail closed on /mcp
    const lockedServer = createCopygateHttpServer({ authToken: "" });
    await new Promise<void>((resolve) => lockedServer.listen(0, "127.0.0.1", () => resolve()));
    const lockedAddr = lockedServer.address() as { port: number };
    const lockedBase = `http://127.0.0.1:${lockedAddr.port}`;
    try {
      const noTok = await fetch(`${lockedBase}/mcp`, { method: "POST" });
      assert.equal(noTok.status, 500);
      const noTokJson = (await noTok.json()) as { error: string };
      assert.equal(noTokJson.error, "AUTH_TOKEN_REQUIRED");
    } finally {
      await new Promise<void>((resolve) => lockedServer.close(() => resolve()));
    }

    // 2. Authenticated server rejects wrong token with 401 and accepts valid token
    const server = createCopygateHttpServer({ authToken: "secret-test-token-123" });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const health = await fetch(`${base}/health`);
      assert.equal(health.status, 200);
      const hJson = (await health.json()) as { status: string };
      assert.equal(hJson.status, "ok");

      const llms = await fetch(`${base}/llms.txt`);
      assert.equal(llms.status, 200);
      assert.equal(llms.headers.get("access-control-allow-origin"), "*");
      const llmsText = await llms.text();
      assert.ok(llmsText.includes("copygate"));

      const schema = await fetch(`${base}/schemas/fact-ledger.schema.json`);
      assert.equal(schema.status, 200);

      const traversal = await fetch(`${base}/schemas/..%2Fpackage.json`);
      assert.equal(traversal.status, 404);

      const unauth = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      });
      assert.equal(unauth.status, 401);

      // Malformed Host header -> 400 INVALID_URL
      const httpMod = await import("node:http");
      const badStatus = await new Promise<number>((resolve, reject) => {
        const req = httpMod.request(
          { hostname: "127.0.0.1", port: addr.port, path: "/health", headers: { Host: "bad host:!!!" } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
      assert.equal(badStatus, 400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces anti-SSRF rules (including IPv6 transition/canonical bypasses) and inline HTML sanitization", async () => {
    const blockedUrls = [
      "file:///etc/passwd",
      "ftp://example.com/file",
      "http://127.0.0.1:3000",
      "http://localhost:8080",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/admin",
      "http://192.168.1.1/",
      "http://[::]/",
      "http://[::1]:3000/",
      "http://[0:0:0:0:0:0:0:0]/",
      "http://[0000:0000:0000:0000:0000:0000:0000:0001]/",
      "http://[::169.254.169.254]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[64:ff9b::169.254.169.254]/",
      "http://[64:ff9b:1::1]/",
      "http://[2002:7f00:1::]/",
      "http://[2001:0::1]/",
      "http://[2001:db8::1]/",
      "http://[100::1]/",
      "http://[fc00::1]/",
      "http://[fe80::1]/",
      "http://[ff02::1]/",
    ];
    for (const u of blockedUrls) {
      await assert.rejects(() => validateAuditUrl(u), /SSRF_BLOCKED|Blocked/, `Failed to block ${u}`);
    }

    // Explicit allowLocal permits pure loopback only, never metadata or mapped transition prefixes
    const okLocal = await validateAuditUrl("http://127.0.0.1:3000", { allowLocal: true });
    assert.equal(okLocal.hostname, "127.0.0.1");
    for (const bypass of [
      "http://169.254.169.254/",
      "http://[::169.254.169.254]/",
      "http://[64:ff9b::169.254.169.254]/",
      "http://[2002:7f00:1::]/",
      "http://[::ffff:7f00:1]/",
    ]) {
      await assert.rejects(
        () => validateAuditUrl(bypass, { allowLocal: true }),
        /Blocked/,
        `Failed to block ${bypass} even with allowLocal`,
      );
    }

    const sanitized = sanitizeInlineHtml(
      '<div onclick="alert(1)">Click</div><script>fetch("http://169.254.169.254")</script ><iframe src="https://evil.test"></iframe><object data="x"></object><embed src="x"><a href="&#106;avascript:alert(1)">Bad</a><a href="javascript&colon;alert(2)">Bad2</a>',
    );
    assert.ok(!sanitized.toLowerCase().includes("<script"));
    assert.ok(!sanitized.toLowerCase().includes("<iframe"));
    assert.ok(!sanitized.toLowerCase().includes("<object"));
    assert.ok(!sanitized.toLowerCase().includes("<embed"));
    assert.ok(!sanitized.includes("&#106;avascript"));
    assert.ok(!sanitized.includes("javascript&colon;"));
    assert.ok(sanitized.includes('data-copygate-onclick="true"'));
  });

  it("enforces document token caps, zero em-dashes, and zero console.log in src/core/", () => {
    const skillText = fs.readFileSync(path.join(ROOT, "skill", "SKILL.md"), "utf8");
    const agentsText = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
    const llmsText = fs.readFileSync(path.join(ROOT, "llms.txt"), "utf8");

    assert.ok(estimateTokens(skillText) <= 1200, `SKILL.md too large: ${estimateTokens(skillText)} tokens`);
    assert.ok(estimateTokens(agentsText) <= 500, `AGENTS.md too large: ${estimateTokens(agentsText)} tokens`);
    assert.ok(estimateTokens(llmsText) <= 800, `llms.txt too large: ${estimateTokens(llmsText)} tokens`);

    for (const [name, content] of [
      ["skill/SKILL.md", skillText],
      ["AGENTS.md", agentsText],
      ["llms.txt", llmsText],
    ] as const) {
      assert.ok(!content.includes("\u2014"), `Em-dash found in ${name}`);
    }

    const coreDir = path.join(ROOT, "src", "core");
    for (const file of fs.readdirSync(coreDir)) {
      if (!file.endsWith(".ts")) continue;
      const src = fs.readFileSync(path.join(coreDir, file), "utf8");
      assert.ok(!src.includes("console.log"), `console.log found in src/core/${file}`);
      assert.ok(!src.includes("\u2014"), `Em-dash found in src/core/${file}`);
    }
  });
});
