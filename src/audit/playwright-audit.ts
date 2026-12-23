import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  ContentSpecSchema,
  SCHEMA_VERSION,
  VerificationReportSchema,
  type AgentMetrics,
  type ContentSpec,
  type IncompleteReason,
  type Locale,
  type Surface,
  type VerificationReport,
  type ViewportMetrics,
  type Violation,
} from "../core/schemas.js";
import { statusToExitCode } from "../shared/exit-codes.js";
import { fetchUrlWithPinnedIp, sanitizeInlineHtml, validateAuditUrl } from "../shared/security.js";
import { enforceTokenBudget, MAX_TOOL_TOKENS, truncateString } from "../shared/token-budget.js";

export type AuditViewportName = "1440x900" | "390x844";

export interface RenderAuditInput {
  url?: string;
  html?: string;
  surface: Surface;
  locale: Locale;
  viewports?: AuditViewportName[];
  contentSpec?: unknown;
  allowLocal?: boolean;
  requireWebmcpHints?: boolean;
  timeoutMs?: number;
  mode?: "render" | "a11y_only";
  maxTokens?: number;
}

const VIEWPORT_SPECS: Record<AuditViewportName, { width: number; height: number; isMobile: boolean }> = {
  "1440x900": { width: 1440, height: 900, isMobile: false },
  "390x844": { width: 390, height: 844, isMobile: true },
};

const TEXT_RATIO_CAPS: Record<Surface, Record<AuditViewportName, number>> = {
  website_landing: { "1440x900": 0.32, "390x844": 0.42 },
  app_ui: { "1440x900": 0.38, "390x844": 0.45 },
  visual_piece: { "1440x900": 0.28, "390x844": 0.32 },
};

const GENERIC_CTAS_EN = [
  "learn more",
  "click here",
  "read more",
  "see more",
  "get started",
  "discover how",
  "discover how today",
  "continue",
  "submit",
  "here",
  "more",
  "go",
  "ok",
];
const GENERIC_CTAS_PTBR = [
  "saiba mais", "clique aqui", "ver mais", "leia mais", "continuar", "enviar", "acessar", "aqui", "ok",
];

// Simple in-memory concurrency semaphore (max 2 concurrent Playwright contexts)
let activeContexts = 0;
const MAX_CONCURRENCY = Number.parseInt(process.env.PLAYWRIGHT_MAX_CONCURRENCY ?? "2", 10) || 2;
const waitQueue: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeContexts < MAX_CONCURRENCY) {
    activeContexts += 1;
    return;
  }
  await new Promise<void>((resolve) => waitQueue.push(resolve));
  activeContexts += 1;
}

function releaseSlot(): void {
  activeContexts = Math.max(0, activeContexts - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function findCachedChromiumExecutable(): string | undefined {
  const roots: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, "ms-playwright"));
  } else {
    roots.push(path.join(os.homedir(), ".cache", "ms-playwright"));
  }

  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    let dirs: string[];
    try {
      dirs = fs.readdirSync(base).sort().reverse();
    } catch {
      continue;
    }
    for (const dir of dirs) {
      if (!dir.startsWith("chromium")) continue;
      const candidates =
        process.platform === "win32"
          ? [
              path.join(base, dir, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
              path.join(base, dir, "chrome-win64", "chrome.exe"),
              path.join(base, dir, "chrome-win", "chrome.exe"),
            ]
          : [
              path.join(base, dir, "chrome-headless-shell-linux64", "chrome-headless-shell"),
              path.join(base, dir, "chrome-linux64", "chrome"),
              path.join(base, dir, "chrome-linux", "chrome"),
            ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

interface DomAuditRaw {
  h1Count: number;
  headingSkips: Array<{ prev: number; curr: number; text: string }>;
  mainCount: number;
  unlabeledMultiNav: number;
  navItemCount: number;
  navMaxDepth: number;
  landmarks: string[];
  overflowPx: number;
  overflowCulprits: Array<{ selector: string; overflow: number }>;
  textToViewportRatio: number;
  hasLargeDataTable: boolean;
  contrastFailures: Array<{ selector: string; ratio: number; required: number; text: string }>;
  contrastIndeterminate: Array<{ selector: string; reason: string }>;
  lineViolations: Array<{ selector: string; lines: number; limit: number; text: string }>;
  typographicLevels: number;
  nonSemanticClickables: Array<{ selector: string; html: string; text: string }>;
  unfocusableRoles: Array<{ selector: string; role: string }>;
  unassociatedErrors: Array<{ selector: string; text: string }>;
  formContractIssues: Array<{ selector: string; reason: string }>;
  webmcpDeclared: boolean;
  webmcpMetaEnabled: boolean;
  domInteractiveControls: Array<{ selector: string; role: string; name: string }>;
  slotElements: Array<{ slotId: string; text: string }>;
  undeclaredTextBlocks: Array<{ selector: string; text: string }>;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export async function runRenderAudit(input: RenderAuditInput): Promise<VerificationReport> {
  const start = performance.now();
  const mode = input.mode ?? "render";
  const toolName = mode === "a11y_only" ? "check_agent_operability" : "audit_rendered_ui";
  const viewports: AuditViewportName[] =
    mode === "a11y_only"
      ? ["1440x900"]
      : input.viewports && input.viewports.length > 0
        ? input.viewports
        : ["1440x900", "390x844"];
  const timeoutMs = input.timeoutMs ?? 12_000;
  const maxTokens = input.maxTokens ?? MAX_TOOL_TOKENS;

  const violations: Violation[] = [];
  const incompleteReasons: IncompleteReason[] = [];

  if (!input.url && !input.html) {
    incompleteReasons.push({
      rule_id: "VISUAL.NO_DOM_TARGET",
      gate: "visual_density",
      reason: "Render audit invoked without a renderable URL or HTML payload.",
      unlock_path: "Provide either 'html' or 'url', or run lint_content_spec for non-DOM visual pieces.",
    });
    return buildAuditReport({
      start,
      surface: input.surface,
      locale: input.locale,
      toolName,
      maxTokens,
      violations,
      incompleteReasons,
      viewportsAudited: [],
      iaPassed: 0,
      iaTotal: 0,
      agentScore: null,
      visualScore: null,
    });
  }

  let validatedUrl: URL | undefined;
  let safeHtml: string | undefined;
  if (input.url) {
    validatedUrl = await validateAuditUrl(input.url, { allowLocal: input.allowLocal });
  } else if (input.html) {
    safeHtml = sanitizeInlineHtml(input.html);
  }

  let parsedContentSpec: ContentSpec | undefined;
  if (input.contentSpec) {
    const res = ContentSpecSchema.safeParse(input.contentSpec);
    if (res.success) {
      parsedContentSpec = res.data;
    } else {
      violations.push({
        rule_id: "SCHEMA.INVALID_CONTENT_SPEC",
        severity: "error",
        confidence: "certain",
        gate: "schema",
        surface: input.surface,
        locale: input.locale,
        slot: "content_spec",
        measured: "invalid",
        evidence: truncateString(res.error.issues[0]?.message ?? "Invalid ContentSpec", 200),
        fix_hint: "Pass a valid ContentSpec JSON matching schemas/content-spec.schema.json.",
      });
    }
  }

  // Dynamic import of Playwright so Fast Gate never pays browser overhead
  let chromiumLauncher: {
    launch: (opts?: Record<string, unknown>) => Promise<{
      newContext: (opts?: Record<string, unknown>) => Promise<unknown>;
      close: () => Promise<void>;
    }>;
  };

  try {
    const pw = (await import("playwright")) as unknown as {
      chromium: typeof chromiumLauncher;
    };
    chromiumLauncher = pw.chromium;
  } catch (err) {
    incompleteReasons.push({
      rule_id: "ENGINE.BROWSER_UNAVAILABLE",
      gate: "visual_density",
      reason: truncateString(
        `Playwright package is not installed: ${err instanceof Error ? err.message : String(err)}`,
        220,
      ),
      unlock_path: "Install Playwright (`npm i playwright && npx playwright install chromium`) to run render audits.",
    });
    return buildAuditReport({
      start,
      surface: input.surface,
      locale: input.locale,
      toolName,
      maxTokens,
      violations,
      incompleteReasons,
      viewportsAudited: [],
      iaPassed: 0,
      iaTotal: 0,
      agentScore: null,
      visualScore: null,
    });
  }

  await acquireSlot();
  let browser: { newContext: (opts?: Record<string, unknown>) => Promise<unknown>; close: () => Promise<void> } | null = null;

  try {
    try {
      browser = await chromiumLauncher.launch({ headless: true });
    } catch {
      const fallbackExe = findCachedChromiumExecutable();
      if (!fallbackExe) {
        incompleteReasons.push({
          rule_id: "ENGINE.BROWSER_UNAVAILABLE",
          gate: "visual_density",
          reason: "Chromium binary not found for Playwright render audit.",
          unlock_path: "Run `npx playwright install chromium` and retry.",
        });
        return buildAuditReport({
          start,
          surface: input.surface,
          locale: input.locale,
          toolName,
          maxTokens,
          violations,
          incompleteReasons,
          viewportsAudited: [],
          iaPassed: 0,
          iaTotal: 0,
          agentScore: null,
          visualScore: null,
        });
      }
      browser = await chromiumLauncher.launch({
        headless: true,
        executablePath: fallbackExe,
      });
    }

    const renderMetrics: Record<string, ViewportMetrics> = {};
    let agentMetrics: AgentMetrics | undefined;
    const viewportsAudited: AuditViewportName[] = [];

    let iaChecksTotal = 0;
    let iaChecksPassed = 0;
    let visualChecksTotal = 0;
    let visualChecksPassed = 0;
    let agentScore: number | null = null;

    for (const vpName of viewports) {
      const vp = VIEWPORT_SPECS[vpName];
      const context = (await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
        isMobile: vp.isMobile,
        reducedMotion: "reduce",
        javaScriptEnabled: Boolean(validatedUrl),
      })) as {
        route: (
          pattern: string,
          handler: (route: {
            request: () => { url: () => string; method: () => string; headers: () => Record<string, string> };
            abort: () => Promise<void>;
            continue: () => Promise<void>;
            fulfill: (resp: { status: number; headers?: Record<string, string>; body: Buffer }) => Promise<void>;
          }) => Promise<void>,
        ) => Promise<void>;
        newPage: () => Promise<{
          setContent: (html: string, opts?: Record<string, unknown>) => Promise<void>;
          goto: (url: string, opts?: Record<string, unknown>) => Promise<{ status: () => number } | null>;
          evaluate: <T, A = unknown>(fn: (arg: A) => T, arg: A) => Promise<T>;
        }>;
        newCDPSession: (page: unknown) => Promise<{
          send: (method: string) => Promise<Record<string, unknown>>;
        }>;
        close: () => Promise<void>;
      };

      try {
        // Network isolation & DNS-pinned SSRF guard (eliminates DNS-rebinding TOCTOU)
        await context.route("**/*", async (route) => {
          const req = route.request();
          const reqUrl = req.url();
          if (safeHtml !== undefined) {
            if (reqUrl.startsWith("about:") || reqUrl.startsWith("data:")) {
              await route.continue();
            } else {
              await route.abort();
            }
            return;
          }
          if (reqUrl.startsWith("about:") || reqUrl.startsWith("data:")) {
            await route.continue();
            return;
          }
          try {
            const fetched = await fetchUrlWithPinnedIp(reqUrl, {
              method: req.method(),
              headers: req.headers(),
              allowLocal: input.allowLocal,
              timeoutMs,
            });
            await route.fulfill({
              status: fetched.status,
              headers: fetched.headers,
              body: fetched.body,
            });
          } catch {
            await route.abort();
          }
        });

        const page = await context.newPage();

        if (safeHtml !== undefined) {
          await page.setContent(safeHtml, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        } else if (validatedUrl) {
          const response = await page.goto(validatedUrl.toString(), {
            waitUntil: "domcontentloaded",
            timeout: timeoutMs,
          });
          const statusCode = response?.status() ?? 0;
          if (statusCode === 403 || statusCode === 429) {
            incompleteReasons.push({
              rule_id: "ENGINE.BOT_CHALLENGE_OR_BLOCKED",
              gate: "ia_dom",
              reason: `Target URL returned HTTP ${statusCode}.`,
              unlock_path: "Audit rendered HTML directly via --html or inspect a local staging URL.",
            });
            break;
          }
          if (statusCode >= 400 || statusCode === 0) {
            violations.push({
              rule_id: "ENGINE.TARGET_UNREACHABLE",
              severity: "error",
              confidence: "certain",
              gate: "ia_dom",
              surface: input.surface,
              locale: input.locale,
              viewport: vpName,
              measured: statusCode,
              limit: "HTTP < 400",
              evidence: `URL ${validatedUrl.toString()} returned HTTP ${statusCode}`,
              fix_hint: "Verify the target URL is reachable and returns HTTP 200.",
            });
            break;
          }
        }

        viewportsAudited.push(vpName);

        // Evaluate DOM, layout, contrast, headings, nav, clickables, and content slots inside page
        const domRaw = await page.evaluate(
          (evalArg: {
            surface: Surface;
            viewportWidth: number;
            viewportHeight: number;
            isDesktop: boolean;
            checkSlots: boolean;
          }): DomAuditRaw => {
            const isVisible = (el: Element): boolean => {
              const style = window.getComputedStyle(el);
              if (
                style.display === "none" ||
                style.visibility === "hidden" ||
                Number.parseFloat(style.opacity) === 0 ||
                el.getAttribute("aria-hidden") === "true"
              ) {
                return false;
              }
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            };

            const selectorOf = (el: Element): string => {
              const tag = el.tagName.toLowerCase();
              const id = el.id ? `#${el.id}` : "";
              const cls =
                typeof el.className === "string" && el.className.trim()
                  ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
                  : "";
              return `${tag}${id}${cls}`;
            };

            // 1. Headings
            const headingEls = Array.from(
              document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"][aria-level]'),
            ).filter(isVisible);
            let h1Count = 0;
            const headingSkips: Array<{ prev: number; curr: number; text: string }> = [];
            let prevLevel = 0;
            for (const h of headingEls) {
              const level = h.tagName.startsWith("H")
                ? Number.parseInt(h.tagName.slice(1), 10)
                : Number.parseInt(h.getAttribute("aria-level") ?? "2", 10);
              if (level === 1) h1Count += 1;
              if (prevLevel > 0 && level > prevLevel + 1) {
                headingSkips.push({
                  prev: prevLevel,
                  curr: level,
                  text: (h.textContent ?? "").trim().slice(0, 80),
                });
              }
              prevLevel = level;
            }

            // 2. Landmarks & Nav
            const mainCount = Array.from(document.querySelectorAll('main, [role="main"]')).filter(
              isVisible,
            ).length;
            const navs = Array.from(document.querySelectorAll('nav, [role="navigation"]')).filter(
              isVisible,
            );
            let unlabeledMultiNav = 0;
            if (navs.length >= 2) {
              const labels = new Set<string>();
              for (const n of navs) {
                const lbl = (n.getAttribute("aria-label") ?? n.getAttribute("aria-labelledby") ?? "").trim();
                if (!lbl || labels.has(lbl)) unlabeledMultiNav += 1;
                if (lbl) labels.add(lbl);
              }
            }

            const landmarks: string[] = [];
            if (mainCount > 0) landmarks.push("main");
            if (navs.length > 0) landmarks.push("nav");
            if (document.querySelector("header")) landmarks.push("header");
            if (document.querySelector("footer")) landmarks.push("footer");

            let navItemCount = 0;
            let navMaxDepth = 0;
            const primaryNav = navs[0];
            if (primaryNav) {
              const topUl = primaryNav.querySelector("ul");
              if (topUl) {
                const topLis = Array.from(topUl.children).filter(
                  (c) => c.tagName === "LI" && isVisible(c),
                );
                navItemCount = topLis.length;
                const calcDepth = (el: Element, depth: number): number => {
                  let maxD = depth;
                  for (const sub of Array.from(el.querySelectorAll(":scope > li > ul, :scope > li > ol"))) {
                    maxD = Math.max(maxD, calcDepth(sub, depth + 1));
                  }
                  return maxD;
                };
                navMaxDepth = calcDepth(topUl, 1);
              } else {
                const links = Array.from(primaryNav.querySelectorAll("a, button")).filter(isVisible);
                navItemCount = links.length;
                navMaxDepth = links.length > 0 ? 1 : 0;
              }
            }

            // 3. Horizontal Overflow (use configured viewportWidth so isMobile layout expansion cannot hide overflow)
            const layoutVw = Math.min(window.innerWidth, evalArg.viewportWidth);
            const scrollOverflow = Math.max(0, document.documentElement.scrollWidth - layoutVw);
            const overflowCulprits: Array<{ selector: string; overflow: number }> = [];
            let maxElemOverflow = scrollOverflow;
            for (const el of Array.from(document.querySelectorAll("body *"))) {
              if (!isVisible(el)) continue;
              const rect = el.getBoundingClientRect();
              const diff = Math.round(rect.right - layoutVw);
              if (diff > 1) {
                maxElemOverflow = Math.max(maxElemOverflow, diff);
                if (overflowCulprits.length < 3) {
                  overflowCulprits.push({ selector: selectorOf(el), overflow: diff });
                }
              }
            }

            // 4. Text-to-Viewport Area Ratio (first fold)
            const vw = evalArg.viewportWidth;
            const vh = evalArg.viewportHeight;
            let textArea = 0;
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            let node: Node | null;
            while ((node = walker.nextNode())) {
              if (!node.nodeValue || !node.nodeValue.trim()) continue;
              const parent = node.parentElement;
              if (!parent || !isVisible(parent)) continue;
              const tag = parent.tagName.toLowerCase();
              if (tag === "script" || tag === "style" || tag === "noscript") continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const r of Array.from(range.getClientRects())) {
                const x1 = Math.max(0, r.left);
                const y1 = Math.max(0, r.top);
                const x2 = Math.min(vw, r.right);
                const y2 = Math.min(vh, r.bottom);
                if (x2 > x1 && y2 > y1) {
                  textArea += (x2 - x1) * (y2 - y1);
                }
              }
            }
            const textToViewportRatio = Math.min(1, textArea / Math.max(1, vw * vh));

            // Check large data tables
            let hasLargeDataTable = false;
            for (const tbl of Array.from(document.querySelectorAll('table, [role="grid"]'))) {
              const r = tbl.getBoundingClientRect();
              if ((r.width * r.height) / (vw * vh) > 0.4) {
                hasLargeDataTable = true;
                break;
              }
            }

            // 5. WCAG AA Contrast with ancestor alpha compositing + indeterminate guard
            const parseColor = (str: string): [number, number, number, number] | null => {
              const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
              if (!m) return null;
              return [
                Number.parseFloat(m[1]!),
                Number.parseFloat(m[2]!),
                Number.parseFloat(m[3]!),
                m[4] !== undefined ? Number.parseFloat(m[4]) : 1,
              ];
            };
            const relLum = (r: number, g: number, b: number): number => {
              const chan = (c: number) => {
                const s = c / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
              };
              return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
            };
            const contrastRatio = (fg: [number, number, number], bg: [number, number, number]): number => {
              const l1 = relLum(fg[0], fg[1], fg[2]);
              const l2 = relLum(bg[0], bg[1], bg[2]);
              const lighter = Math.max(l1, l2);
              const darker = Math.min(l1, l2);
              return (lighter + 0.05) / (darker + 0.05);
            };
            const blend = (
              top: [number, number, number, number],
              bottom: [number, number, number],
            ): [number, number, number] => {
              const a = top[3];
              return [
                top[0] * a + bottom[0] * (1 - a),
                top[1] * a + bottom[1] * (1 - a),
                top[2] * a + bottom[2] * (1 - a),
              ];
            };

            const contrastFailures: DomAuditRaw["contrastFailures"] = [];
            const contrastIndeterminate: DomAuditRaw["contrastIndeterminate"] = [];
            const fontSizes = new Set<number>();
            const lineViolations: DomAuditRaw["lineViolations"] = [];

            const textBlocks = Array.from(
              document.querySelectorAll("h1, h2, h3, p, a, button, label, li, span, [data-slot], [data-slot-id]"),
            ).filter((el) => {
              if (!isVisible(el)) return false;
              const ownText = Array.from(el.childNodes)
                .filter((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim())
                .map((n) => n.nodeValue?.trim())
                .join(" ");
              return ownText.length > 0;
            });

            for (const el of textBlocks) {
              const style = window.getComputedStyle(el);
              const fsPx = Math.round(Number.parseFloat(style.fontSize) / 2) * 2;
              if (fsPx > 0) fontSizes.add(fsPx);

              // Check line counts for h1 and hero subhead
              const tag = el.tagName.toLowerCase();
              if (tag === "h1" || el.getAttribute("data-slot") === "hero_subhead") {
                const range = document.createRange();
                range.selectNodeContents(el);
                const rects = Array.from(range.getClientRects()).filter((r) => r.height > 2);
                const tops: number[] = [];
                for (const r of rects) {
                  if (!tops.some((t) => Math.abs(t - r.top) <= 2)) tops.push(r.top);
                }
                const lines = tops.length;
                const limit =
                  tag === "h1"
                    ? evalArg.isDesktop
                      ? 2
                      : 3
                    : evalArg.isDesktop
                      ? 3
                      : 4;
                if (lines > limit) {
                  lineViolations.push({
                    selector: selectorOf(el),
                    lines,
                    limit,
                    text: (el.textContent ?? "").trim().slice(0, 80),
                  });
                }
              }

              // Resolve background color along ancestor chain
              const fg = parseColor(style.color);
              if (!fg) continue;
              const layers: Array<[number, number, number, number]> = [];
              let indeterminateReason: string | null = null;
              let curr: Element | null = el;
              while (curr) {
                const cs = window.getComputedStyle(curr);
                if (cs.backgroundImage && cs.backgroundImage !== "none") {
                  indeterminateReason = "background-image or gradient";
                  break;
                }
                if (cs.mixBlendMode && cs.mixBlendMode !== "normal") {
                  indeterminateReason = "mix-blend-mode";
                  break;
                }
                if (cs.backdropFilter && cs.backdropFilter !== "none") {
                  indeterminateReason = "backdrop-filter";
                  break;
                }
                const bg = parseColor(cs.backgroundColor);
                if (bg && bg[3] > 0) {
                  layers.push(bg);
                  if (bg[3] >= 0.999) break;
                }
                curr = curr.parentElement;
              }

              if (indeterminateReason) {
                if (contrastIndeterminate.length < 5) {
                  contrastIndeterminate.push({ selector: selectorOf(el), reason: indeterminateReason });
                }
                continue;
              }

              let composedBg: [number, number, number] = [255, 255, 255];
              for (let i = layers.length - 1; i >= 0; i--) {
                composedBg = blend(layers[i]!, composedBg);
              }
              const composedFg = blend(fg, composedBg);
              const ratio = contrastRatio(composedFg, composedBg);
              const fontSizePx = Number.parseFloat(style.fontSize);
              const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;
              const isLarge = fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
              const req = isLarge ? 3.0 : 4.5;
              if (ratio < req && contrastFailures.length < 8) {
                contrastFailures.push({
                  selector: selectorOf(el),
                  ratio: Math.round(ratio * 100) / 100,
                  required: req,
                  text: (el.textContent ?? "").trim().slice(0, 60),
                });
              }
            }

            // 6. Clickable non-semantic elements + unfocusable interactive roles
            const validInteractiveRoles = new Set([
              "button", "link", "menuitem", "tab", "option", "switch", "checkbox", "radio", "combobox", "slider",
            ]);
            const nonSemanticClickables: DomAuditRaw["nonSemanticClickables"] = [];
            const unfocusableRoles: DomAuditRaw["unfocusableRoles"] = [];
            for (const el of Array.from(document.querySelectorAll("div, span, li, img, svg, p"))) {
              if (!isVisible(el)) continue;
              if (el.closest("button, a[href], label")) continue;
              const role = (el.getAttribute("role") ?? "").toLowerCase();
              const style = window.getComputedStyle(el);
              const hasClickSignal =
                el.hasAttribute("data-copygate-onclick") ||
                el.hasAttribute("onclick") ||
                el.hasAttribute("data-action") ||
                style.cursor === "pointer";

              if (role && validInteractiveRoles.has(role)) {
                const tabIndex = el.getAttribute("tabindex");
                if (tabIndex === null || Number.parseInt(tabIndex, 10) < 0) {
                  unfocusableRoles.push({ selector: selectorOf(el), role });
                }
              } else if (hasClickSignal) {
                nonSemanticClickables.push({
                  selector: selectorOf(el),
                  html: el.outerHTML.slice(0, 120),
                  text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
                });
              }
            }

            // 7. Interactive controls fallback & form/error checks
            const domInteractiveControls: DomAuditRaw["domInteractiveControls"] = [];
            for (const el of Array.from(
              document.querySelectorAll(
                'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"]',
              ),
            )) {
              if (!isVisible(el)) continue;
              const tag = el.tagName.toLowerCase();
              const role =
                el.getAttribute("role") ??
                (tag === "a" ? "link" : tag === "button" ? "button" : tag === "input" ? "textbox" : tag);

              let accName = (el.getAttribute("aria-label") ?? "").trim();
              if (!accName) {
                const labelledBy = el.getAttribute("aria-labelledby");
                if (labelledBy) {
                  accName = labelledBy
                    .split(/\s+/)
                    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
                    .join(" ")
                    .trim();
                }
              }
              if (!accName && (tag === "input" || tag === "select" || tag === "textarea")) {
                const id = el.getAttribute("id");
                if (id) {
                  const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
                  if (lbl) accName = (lbl.textContent ?? "").trim();
                }
                if (!accName) {
                  const parentLabel = el.closest("label");
                  if (parentLabel) accName = (parentLabel.textContent ?? "").trim();
                }
              }
              if (!accName) {
                accName = (el.textContent ?? "").trim();
              }
              domInteractiveControls.push({ selector: selectorOf(el), role, name: accName });
            }

            // 8. Unassociated errors & WebMCP form contract
            const unassociatedErrors: DomAuditRaw["unassociatedErrors"] = [];
            for (const errEl of Array.from(
              document.querySelectorAll('.error, [data-error], [role="alert"]'),
            )) {
              if (!isVisible(errEl)) continue;
              const id = errEl.getAttribute("id");
              const form = errEl.closest("form");
              if (!form) continue;
              const linked = id
                ? Boolean(
                    form.querySelector(
                      `[aria-describedby~="${CSS.escape(id)}"], [aria-errormessage="${CSS.escape(id)}"]`,
                    ),
                  )
                : false;
              if (!linked) {
                unassociatedErrors.push({
                  selector: selectorOf(errEl),
                  text: (errEl.textContent ?? "").trim().slice(0, 80),
                });
              }
            }

            const formContractIssues: DomAuditRaw["formContractIssues"] = [];
            let webmcpDeclared = false;
            const webmcpMetaEnabled = Boolean(
              document.querySelector('meta[name="webmcp"][content="enabled"]'),
            );

            for (const form of Array.from(document.querySelectorAll("form"))) {
              if (!isVisible(form)) continue;
              if (form.hasAttribute("toolname") && form.hasAttribute("tooldescription")) {
                webmcpDeclared = true;
              }
              const inputs = Array.from(
                form.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select, textarea'),
              ).filter(isVisible);
              for (const inp of inputs) {
                const name = (inp.getAttribute("name") ?? "").trim();
                if (!name || /^(input_\d+|field_[a-z0-9]+)$/i.test(name)) {
                  formContractIssues.push({
                    selector: selectorOf(inp),
                    reason: `Input lacks a semantic 'name' attribute (found '${name || "none"}')`,
                  });
                }
                const id = inp.getAttribute("id");
                const hasLabel =
                  Boolean(inp.getAttribute("aria-label")) ||
                  Boolean(inp.getAttribute("aria-labelledby")) ||
                  Boolean(id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) ||
                  Boolean(inp.closest("label"));
                if (!hasLabel) {
                  formContractIssues.push({
                    selector: selectorOf(inp),
                    reason: "Form control is missing an associated <label> or aria-label",
                  });
                }
              }
              const submitBtn = form.querySelector('button[type="submit"], input[type="submit"]');
              if (!submitBtn) {
                formContractIssues.push({
                  selector: selectorOf(form),
                  reason: 'Form is missing an explicit submit control (<button type="submit">)',
                });
              }
            }

            if (document.querySelector("[toolname][tooldescription]")) {
              webmcpDeclared = true;
            }

            // 9. Slot lock / drift check
            const slotElements: DomAuditRaw["slotElements"] = [];
            const undeclaredTextBlocks: DomAuditRaw["undeclaredTextBlocks"] = [];
            if (evalArg.checkSlots) {
              for (const el of Array.from(document.querySelectorAll("[data-slot], [data-slot-id]"))) {
                const sid = el.getAttribute("data-slot") ?? el.getAttribute("data-slot-id") ?? "";
                if (sid) {
                  slotElements.push({
                    slotId: sid,
                    text: (el.textContent ?? "").trim().replace(/\s+/g, " "),
                  });
                }
              }
              for (const el of textBlocks) {
                if (el.closest("[data-slot], [data-slot-id]")) continue;
                const txt = (el.textContent ?? "").trim().replace(/\s+/g, " ");
                if (txt.length >= 2 && undeclaredTextBlocks.length < 5) {
                  undeclaredTextBlocks.push({ selector: selectorOf(el), text: txt.slice(0, 100) });
                }
              }
            }

            return {
              h1Count,
              headingSkips,
              mainCount,
              unlabeledMultiNav,
              navItemCount,
              navMaxDepth,
              landmarks,
              overflowPx: maxElemOverflow,
              overflowCulprits,
              textToViewportRatio,
              hasLargeDataTable,
              contrastFailures,
              contrastIndeterminate,
              lineViolations,
              typographicLevels: fontSizes.size,
              nonSemanticClickables,
              unfocusableRoles,
              unassociatedErrors,
              formContractIssues,
              webmcpDeclared,
              webmcpMetaEnabled,
              domInteractiveControls,
              slotElements,
              undeclaredTextBlocks,
            };
          },
          {
            surface: input.surface,
            viewportWidth: vp.width,
            viewportHeight: vp.height,
            isDesktop: vpName === "1440x900",
            checkSlots: Boolean(parsedContentSpec),
          },
        );

        renderMetrics[vpName] = {
          text_to_viewport_ratio: round3(domRaw.textToViewportRatio),
          h1_count: domRaw.h1Count,
          heading_skips: domRaw.headingSkips.length,
          primary_nav_items: domRaw.navItemCount,
          primary_nav_depth: domRaw.navMaxDepth,
          horizontal_overflow_px: domRaw.overflowPx,
          contrast_failures: domRaw.contrastFailures.length,
          contrast_indeterminate: domRaw.contrastIndeterminate.length,
        };

        // Run IA & A11y checks once on desktop (1440x900)
        if (vpName === "1440x900") {
          // IA Heading checks
          if (input.surface !== "visual_piece") {
            iaChecksTotal += 3;
            if (domRaw.h1Count === 1) {
              iaChecksPassed += 1;
            } else if (domRaw.h1Count === 0) {
              violations.push({
                rule_id: "IA.HEADING.MISSING_H1",
                severity: "error",
                confidence: "certain",
                gate: "ia_dom",
                surface: input.surface,
                locale: input.locale,
                selector: "h1",
                viewport: vpName,
                measured: 0,
                limit: 1,
                evidence: "No visible <h1> heading found in document.",
                fix_hint: "Add exactly one visible <h1> representing the primary page goal.",
              });
            } else {
              violations.push({
                rule_id: "IA.HEADING.MULTIPLE_H1",
                severity: "error",
                confidence: "certain",
                gate: "ia_dom",
                surface: input.surface,
                locale: input.locale,
                selector: "h1",
                viewport: vpName,
                measured: domRaw.h1Count,
                limit: 1,
                evidence: `Found ${domRaw.h1Count} visible <h1> headings.`,
                fix_hint: "Keep one primary <h1> and demote secondary headings to <h2>.",
              });
            }

            if (domRaw.headingSkips.length === 0) {
              iaChecksPassed += 1;
            } else {
              for (const skip of domRaw.headingSkips) {
                violations.push({
                  rule_id: "IA.HEADING.SKIPPED_LEVEL",
                  severity: "error",
                  confidence: "certain",
                  gate: "ia_dom",
                  surface: input.surface,
                  locale: input.locale,
                  selector: `h${skip.curr}`,
                  viewport: vpName,
                  measured: `h${skip.prev} -> h${skip.curr}`,
                  limit: `h${skip.prev} -> h${skip.prev + 1}`,
                  evidence: truncateString(`Heading skipped from h${skip.prev} to h${skip.curr}: '${skip.text}'`, 200),
                  fix_hint: `Change <h${skip.curr}> to <h${skip.prev + 1}> to preserve a sequential outline.`,
                });
              }
            }

            if (domRaw.mainCount === 1) {
              iaChecksPassed += 1;
            } else if (domRaw.mainCount === 0) {
              violations.push({
                rule_id: "IA.LANDMARK.MISSING_MAIN",
                severity: "error",
                confidence: "certain",
                gate: "ia_dom",
                surface: input.surface,
                locale: input.locale,
                selector: "main",
                viewport: vpName,
                measured: 0,
                limit: 1,
                evidence: "Expected 1 visible <main> landmark, found 0.",
                fix_hint: "Wrap primary page content in a single <main> landmark element.",
              });
            } else {
              violations.push({
                rule_id: "IA.LANDMARK.MULTIPLE_MAIN",
                severity: "error",
                confidence: "certain",
                gate: "ia_dom",
                surface: input.surface,
                locale: input.locale,
                selector: "main",
                viewport: vpName,
                measured: domRaw.mainCount,
                limit: 1,
                evidence: `Expected 1 visible <main> landmark, found ${domRaw.mainCount}.`,
                fix_hint: "Keep a single primary <main> landmark and convert extras to <section> or <article>.",
              });
            }

            if (domRaw.unlabeledMultiNav > 0) {
              violations.push({
                rule_id: "IA.LANDMARK.UNLABELED_MULTI_NAV",
                severity: "error",
                confidence: "certain",
                gate: "ia_dom",
                surface: input.surface,
                locale: input.locale,
                selector: "nav",
                viewport: vpName,
                measured: domRaw.unlabeledMultiNav,
                limit: 0,
                evidence: `${domRaw.unlabeledMultiNav} <nav> landmark(s) lack a unique aria-label.`,
                fix_hint: "Add distinct aria-label attributes to every <nav> landmark (e.g. 'Primary', 'Footer').",
              });
            }

            if (domRaw.navItemCount > 0) {
              iaChecksTotal += 2;
              if (domRaw.navItemCount > 7) {
                violations.push({
                  rule_id: "IA.NAV.ITEM_COUNT",
                  severity: "error",
                  confidence: "certain",
                  gate: "ia_dom",
                  surface: input.surface,
                  locale: input.locale,
                  selector: "nav",
                  viewport: vpName,
                  measured: domRaw.navItemCount,
                  limit: "3-7",
                  evidence: `Primary nav has ${domRaw.navItemCount} top-level items (max 7).`,
                  fix_hint: "Consolidate top-level navigation to 3-7 clear destinations.",
                });
              } else {
                iaChecksPassed += 1;
                if (domRaw.navItemCount < 3) {
                  violations.push({
                    rule_id: "IA.NAV.ITEM_COUNT",
                    severity: "warning",
                    confidence: "contextual",
                    gate: "ia_dom",
                    surface: input.surface,
                    locale: input.locale,
                    selector: "nav",
                    viewport: vpName,
                    measured: domRaw.navItemCount,
                    limit: "3-7",
                    evidence: `Primary nav has ${domRaw.navItemCount} items (< 3).`,
                    fix_hint: "Keep 3-7 top-level items or remove <nav> for a single-action page.",
                  });
                }
              }

              if (domRaw.navMaxDepth > 2) {
                violations.push({
                  rule_id: "IA.NAV.MAX_DEPTH",
                  severity: "error",
                  confidence: "certain",
                  gate: "ia_dom",
                  surface: input.surface,
                  locale: input.locale,
                  selector: "nav",
                  viewport: vpName,
                  measured: domRaw.navMaxDepth,
                  limit: 2,
                  evidence: `Primary nav nesting depth is ${domRaw.navMaxDepth} (max 2).`,
                  fix_hint: "Flatten nested navigation submenus to at most 2 levels.",
                });
              } else {
                iaChecksPassed += 1;
              }
            }
          }

          // CDP Accessibility Tree Snapshot
          let axInteractive: Array<{ role: string; name: string }> = [];
          try {
            const cdp = await context.newCDPSession(page);
            const axRes = (await cdp.send("Accessibility.getFullAXTree")) as {
              nodes?: Array<{
                ignored?: boolean;
                role?: { value?: string };
                name?: { value?: string };
              }>;
            };
            const interactiveRoles = new Set([
              "button", "link", "textbox", "combobox", "checkbox", "radio", "switch", "tab", "menuitem", "slider",
            ]);
            for (const n of axRes.nodes ?? []) {
              if (n.ignored) continue;
              const role = (n.role?.value ?? "").toLowerCase();
              if (!interactiveRoles.has(role)) continue;
              const name = (n.name?.value ?? "").trim();
              axInteractive.push({ role, name });
            }
          } catch {
            // Fallback to DOM interactive controls if CDP AXTree unavailable
            axInteractive = domRaw.domInteractiveControls.map((c) => ({
              role: c.role,
              name: c.name,
            }));
          }

          const controlsSource =
            axInteractive.length > 0
              ? axInteractive
              : domRaw.domInteractiveControls.map((c) => ({ role: c.role, name: c.name }));

          const totalControls = controlsSource.length;
          let namedControls = 0;
          let ambiguousCtas = 0;
          const genericCtas = new Set(
            input.locale === "pt-BR" ? GENERIC_CTAS_PTBR : GENERIC_CTAS_EN,
          );

          for (const ctrl of controlsSource) {
            const strippedSymbols = ctrl.name.replace(/[^\p{L}\p{N}]+/gu, "").trim();
            if (!ctrl.name || strippedSymbols.length === 0) {
              violations.push({
                rule_id: "IA.A11Y.UNNAMED_CONTROL",
                severity: "error",
                confidence: "certain",
                gate: "a11y_agent",
                surface: input.surface,
                locale: input.locale,
                selector: ctrl.role,
                viewport: vpName,
                measured: ctrl.name || "<empty>",
                limit: "non-empty accessible name",
                evidence: `Interactive ${ctrl.role} lacks a text accessibleName in the Accessibility Tree.`,
                fix_hint: `Add visible text or an explicit aria-label describing the ${ctrl.role} action.`,
              });
            } else {
              namedControls += 1;
              const norm = ctrl.name.toLowerCase().trim();
              if ((ctrl.role === "button" || ctrl.role === "link") && genericCtas.has(norm)) {
                ambiguousCtas += 1;
                violations.push({
                  rule_id: "IA.A11Y.AMBIGUOUS_CTA",
                  severity: "error",
                  confidence: "certain",
                  gate: "a11y_agent",
                  surface: input.surface,
                  locale: input.locale,
                  selector: `${ctrl.role}[name="${truncateString(ctrl.name, 40)}"]`,
                  viewport: vpName,
                  measured: ctrl.name,
                  limit: "verb + specific object",
                  evidence: `Generic ${ctrl.role} label '${ctrl.name}' fails Information Scent and browser-agent operability.`,
                  fix_hint: `Replace '${ctrl.name}' with a specific verb + object label or aria-label.`,
                });
              }
            }
          }

          for (const clickEl of domRaw.nonSemanticClickables) {
            violations.push({
              rule_id: "IA.A11Y.NON_SEMANTIC_CLICKABLE",
              severity: "error",
              confidence: "certain",
              gate: "a11y_agent",
              surface: input.surface,
              locale: input.locale,
              selector: clickEl.selector,
              viewport: vpName,
              measured: clickEl.selector,
              limit: "<button> or <a href>",
              evidence: truncateString(clickEl.html, 180),
              fix_hint: "Replace clickable non-semantic element with <button type=\"button\"> or <a href>.",
            });
            const normClickText = clickEl.text.toLowerCase().trim();
            if (normClickText && genericCtas.has(normClickText)) {
              ambiguousCtas += 1;
              violations.push({
                rule_id: "IA.A11Y.AMBIGUOUS_CTA",
                severity: "error",
                confidence: "certain",
                gate: "a11y_agent",
                surface: input.surface,
                locale: input.locale,
                selector: `${clickEl.selector}[text="${truncateString(clickEl.text, 40)}"]`,
                viewport: vpName,
                measured: clickEl.text,
                limit: "verb + specific object",
                evidence: `Generic clickable label '${clickEl.text}' fails Information Scent and browser-agent operability.`,
                fix_hint: `Replace '${clickEl.text}' with a specific verb + object label on a semantic <button> or <a>.`,
              });
            }
          }

          for (const unfocus of domRaw.unfocusableRoles) {
            violations.push({
              rule_id: "IA.A11Y.UNFOCUSABLE_ROLE",
              severity: "error",
              confidence: "certain",
              gate: "a11y_agent",
              surface: input.surface,
              locale: input.locale,
              selector: unfocus.selector,
              viewport: vpName,
              measured: `role="${unfocus.role}" without tabindex="0"`,
              limit: 'tabindex="0" or native element',
              evidence: `Element ${unfocus.selector} declares role="${unfocus.role}" but is not keyboard focusable.`,
              fix_hint: 'Use a native <button>/<a> element or add tabindex="0".',
            });
          }

          for (const errItem of domRaw.unassociatedErrors) {
            violations.push({
              rule_id: "IA.A11Y.UNASSOCIATED_ERROR",
              severity: "error",
              confidence: "certain",
              gate: "a11y_agent",
              surface: input.surface,
              locale: input.locale,
              selector: errItem.selector,
              viewport: vpName,
              measured: errItem.text,
              limit: "aria-describedby / aria-errormessage",
              evidence: truncateString(`Form error '${errItem.text}' is not bound to its input.`, 200),
              fix_hint: 'Bind error text to its input via id + aria-describedby and aria-invalid="true".',
            });
          }

          for (const fIssue of domRaw.formContractIssues) {
            violations.push({
              rule_id: "IA.WEBMCP.FORM_CONTRACT",
              severity: "error",
              confidence: "certain",
              gate: "a11y_agent",
              surface: input.surface,
              locale: input.locale,
              selector: fIssue.selector,
              viewport: vpName,
              measured: fIssue.reason,
              limit: "semantic name + label + type=submit",
              evidence: truncateString(fIssue.reason, 200),
              fix_hint: "Ensure every form field has a semantic name, associated <label>, and explicit submit button.",
            });
          }

          if ((input.requireWebmcpHints || domRaw.webmcpMetaEnabled) && !domRaw.webmcpDeclared) {
            violations.push({
              rule_id: "IA.WEBMCP.DECLARATIVE_TOOLS",
              severity: input.requireWebmcpHints ? "error" : "warning",
              confidence: "contextual",
              gate: "a11y_agent",
              surface: input.surface,
              locale: input.locale,
              selector: "form",
              viewport: vpName,
              measured: "missing toolname/tooldescription",
              limit: "toolname + tooldescription attributes",
              evidence: "Page lacks declarative WebMCP attributes (toolname, tooldescription).",
              fix_hint: "Add toolname and tooldescription attributes to primary <form> or action controls.",
            });
          }

          const namedRatio = totalControls > 0 ? namedControls / totalControls : 1;
          const semanticRatio =
            totalControls + domRaw.nonSemanticClickables.length > 0
              ? totalControls / (totalControls + domRaw.nonSemanticClickables.length)
              : 1;
          const totalActionable = totalControls + domRaw.nonSemanticClickables.length;
          const nonAmbiguousRatio =
            totalActionable > 0
              ? Math.max(0, totalActionable - ambiguousCtas) / totalActionable
              : 1;

          agentScore = round3(0.5 * namedRatio + 0.3 * semanticRatio + 0.2 * nonAmbiguousRatio);
          agentMetrics = {
            interactive_controls_total: totalControls,
            controls_with_accessible_name_pct: Math.round(namedRatio * 1000) / 10,
            clickable_non_semantic_divs: domRaw.nonSemanticClickables.length,
            ambiguous_ctas: ambiguousCtas,
            landmarks_present: domRaw.landmarks,
            webmcp_readiness: domRaw.webmcpDeclared
              ? "ready"
              : domRaw.formContractIssues.length === 0
                ? "partial"
                : "missing",
          };

          // Content Lock / Drift Verification
          if (parsedContentSpec) {
            const renderedSlotMap = new Map(domRaw.slotElements.map((s) => [s.slotId, s.text]));
            const hasSlotMarkers = domRaw.slotElements.length > 0;
            for (const slot of parsedContentSpec.slots) {
              const renderedText = renderedSlotMap.get(slot.slot_id);
              if (renderedText === undefined) {
                if (hasSlotMarkers) {
                  violations.push({
                    rule_id: "RENDER.SLOT_MISSING",
                    severity: "error",
                    confidence: "certain",
                    gate: "render_drift",
                    surface: input.surface,
                    locale: input.locale,
                    slot: slot.slot_id,
                    viewport: vpName,
                    measured: "missing",
                    limit: `data-slot="${slot.slot_id}"`,
                    evidence: `Declared ContentSpec slot '${slot.slot_id}' is absent from the rendered DOM.`,
                    fix_hint: `Render slot '${slot.slot_id}' with data-slot="${slot.slot_id}" or remove it via an approved ContentSpec update.`,
                  });
                }
                continue;
              }
              const expectedNorm = slot.content.trim().replace(/\s+/g, " ");
              if (renderedText !== expectedNorm) {
                violations.push({
                  rule_id: "RENDER.SLOT_DRIFT",
                  severity: "error",
                  confidence: "certain",
                  gate: "render_drift",
                  surface: input.surface,
                  locale: input.locale,
                  slot: slot.slot_id,
                  viewport: vpName,
                  measured: truncateString(renderedText, 80),
                  limit: truncateString(expectedNorm, 80),
                  evidence: `Rendered [data-slot="${slot.slot_id}"] drifted from locked ContentSpec.`,
                  fix_hint: `Restore exact locked text for '${slot.slot_id}' or unlock and re-run lint_content_spec.`,
                });
              }
            }
            if (domRaw.slotElements.length > 0 && domRaw.undeclaredTextBlocks.length > 0) {
              for (const extra of domRaw.undeclaredTextBlocks) {
                violations.push({
                  rule_id: "RENDER.UNDECLARED_TEXT_BLOCK",
                  severity: "error",
                  confidence: "certain",
                  gate: "render_drift",
                  surface: input.surface,
                  locale: input.locale,
                  selector: extra.selector,
                  viewport: vpName,
                  measured: truncateString(extra.text, 80),
                  limit: "only slots declared in ContentSpec",
                  evidence: `Visible text '${truncateString(extra.text, 80)}' has no data-slot mapping.`,
                  fix_hint: "Remove undeclared decorative text or declare it in ContentSpec and re-lint.",
                });
              }
            }
          }
        }

        // Visual Density, Overflow, Contrast, and Typography checks (in full render mode)
        if (mode === "render") {
          // Text-to-viewport ratio
          visualChecksTotal += 1;
          const cap = TEXT_RATIO_CAPS[input.surface][vpName];
          if (domRaw.textToViewportRatio > cap) {
            if (input.surface === "app_ui" && domRaw.hasLargeDataTable) {
              violations.push({
                rule_id: "VISUAL.DENSITY.TEXT_RATIO_OVER",
                severity: "warning",
                confidence: "contextual",
                gate: "visual_density",
                surface: input.surface,
                locale: input.locale,
                viewport: vpName,
                measured: round3(domRaw.textToViewportRatio),
                limit: cap,
                evidence: `Text-to-viewport ratio ${round3(domRaw.textToViewportRatio)} exceeds ${cap} (data table detected).`,
                fix_hint: "Verify table density or paginate rows to keep scanning comfortable.",
              });
            } else {
              violations.push({
                rule_id: "VISUAL.DENSITY.TEXT_RATIO_OVER",
                severity: "error",
                confidence: "certain",
                gate: "visual_density",
                surface: input.surface,
                locale: input.locale,
                viewport: vpName,
                measured: round3(domRaw.textToViewportRatio),
                limit: cap,
                evidence: `Above-the-fold text-to-viewport ratio ${round3(domRaw.textToViewportRatio)} exceeds ${cap}.`,
                fix_hint: "Cut prose or increase negative space so above-the-fold text ratio stays within surface caps.",
              });
            }
          } else {
            visualChecksPassed += 1;
          }

          // Horizontal overflow check at both desktop (1440x900) and mobile (390x844)
          visualChecksTotal += 1;
          if (domRaw.overflowPx > 1) {
            const culpritText = domRaw.overflowCulprits
              .map((c) => `${c.selector} (+${c.overflow}px)`)
              .join(", ");
            violations.push({
              rule_id: "VISUAL.LAYOUT.HORIZONTAL_OVERFLOW",
              severity: "error",
              confidence: "certain",
              gate: "visual_density",
              surface: input.surface,
              locale: input.locale,
              slot: `viewport:${vpName}`,
              viewport: vpName,
              measured: domRaw.overflowPx,
              limit: 1,
              evidence: truncateString(
                `Horizontal overflow of ${domRaw.overflowPx}px at ${vp.width}px${culpritText ? `: ${culpritText}` : ""}`,
                220,
              ),
              fix_hint: "Use responsive wrapping, max-width: 100%, or overflow-x: auto on wide containers.",
            });
          } else {
            visualChecksPassed += 1;
          }

          // WCAG AA Contrast
          visualChecksTotal += 1;
          if (domRaw.contrastFailures.length === 0) {
            visualChecksPassed += 1;
          } else {
            for (const cf of domRaw.contrastFailures) {
              violations.push({
                rule_id: "VISUAL.CONTRAST.AA_FAIL",
                severity: "error",
                confidence: "certain",
                gate: "visual_density",
                surface: input.surface,
                locale: input.locale,
                selector: cf.selector,
                viewport: vpName,
                measured: cf.ratio,
                limit: cf.required,
                evidence: truncateString(
                  `Contrast ${cf.ratio}:1 < ${cf.required}:1 on '${cf.text}'`,
                  200,
                ),
                fix_hint: `Darken text or lighten background on ${cf.selector} to reach >= ${cf.required}:1.`,
              });
            }
          }

          for (const ind of domRaw.contrastIndeterminate) {
            incompleteReasons.push({
              rule_id: "VISUAL.CONTRAST.INDETERMINATE",
              gate: "visual_density",
              selector: ind.selector,
              reason: `Cannot compute solid WCAG contrast over ${ind.reason} at ${vpName}.`,
              unlock_path: `Verify visual contrast manually on ${ind.selector} or place text on a solid scrim.`,
            });
          }

          // Max lines per block
          visualChecksTotal += 1;
          if (domRaw.lineViolations.length === 0) {
            visualChecksPassed += 1;
          } else {
            for (const lv of domRaw.lineViolations) {
              violations.push({
                rule_id: "VISUAL.TYPOGRAPHY.MAX_LINES",
                severity: "error",
                confidence: "certain",
                gate: "visual_density",
                surface: input.surface,
                locale: input.locale,
                selector: lv.selector,
                viewport: vpName,
                measured: lv.lines,
                limit: lv.limit,
                evidence: truncateString(
                  `${lv.selector} wraps to ${lv.lines} lines at ${vpName} (max ${lv.limit}): '${lv.text}'`,
                  200,
                ),
                fix_hint: `Adjust font size, container width, or slot budget so ${lv.selector} stays <= ${lv.limit} lines.`,
              });
            }
          }

          if (input.surface === "visual_piece" && domRaw.typographicLevels > 3) {
            violations.push({
              rule_id: "VISUAL.TYPOGRAPHY.LEVEL_COUNT",
              severity: "error",
              confidence: "certain",
              gate: "visual_density",
              surface: input.surface,
              locale: input.locale,
              viewport: vpName,
              measured: domRaw.typographicLevels,
              limit: 3,
              evidence: `visual_piece uses ${domRaw.typographicLevels} distinct typographic sizes (max 3).`,
              fix_hint: "Limit visual_piece typography to at most 3 distinct size levels.",
            });
          }
        }
      } finally {
        await context.close();
      }
    }

    const visualScore =
      visualChecksTotal > 0 ? round3(visualChecksPassed / visualChecksTotal) : null;

    return buildAuditReport({
      start,
      surface: input.surface,
      locale: input.locale,
      toolName,
      maxTokens,
      violations,
      incompleteReasons,
      viewportsAudited,
      renderMetrics: mode === "render" ? renderMetrics : undefined,
      agentMetrics,
      iaPassed: iaChecksPassed,
      iaTotal: iaChecksTotal,
      agentScore,
      visualScore,
    });
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    releaseSlot();
  }
}

interface BuildAuditReportParams {
  start: number;
  surface: Surface;
  locale: Locale;
  toolName: string;
  maxTokens: number;
  violations: Violation[];
  incompleteReasons: IncompleteReason[];
  viewportsAudited: AuditViewportName[];
  renderMetrics?: Record<string, ViewportMetrics>;
  agentMetrics?: AgentMetrics;
  iaPassed: number;
  iaTotal: number;
  agentScore: number | null;
  visualScore: number | null;
}

function buildAuditReport(p: BuildAuditReportParams): VerificationReport {
  // Interleave distinct rule_ids first so a single noisy rule never crowds out other blocking rules
  const seenRuleCounts = new Map<string, number>();
  const prioritized = [...p.violations].sort((a, b) => {
    const sw = (a.severity === "error" ? 0 : 1) - (b.severity === "error" ? 0 : 1);
    if (sw !== 0) return sw;
    return a.rule_id.localeCompare(b.rule_id);
  });
  const firstPass: Violation[] = [];
  const restPass: Violation[] = [];
  for (const v of prioritized) {
    const count = seenRuleCounts.get(v.rule_id) ?? 0;
    if (count === 0) {
      firstPass.push(v);
    } else {
      restPass.push(v);
    }
    seenRuleCounts.set(v.rule_id, count + 1);
  }
  const sorted = [...firstPass, ...restPass];

  const errorCount = sorted.filter((v) => v.severity === "error").length;
  const warningCount = sorted.filter((v) => v.severity === "warning").length;
  const incompleteCount = p.incompleteReasons.length;

  const status: "pass" | "fail" | "incomplete" =
    errorCount > 0 ? "fail" : incompleteCount > 0 ? "incomplete" : "pass";

  const raw: VerificationReport = {
    schema_version: SCHEMA_VERSION,
    report_id: `aud_${randomUUID().slice(0, 12)}`,
    checked_at: new Date().toISOString(),
    mode: "render",
    surface: p.surface,
    locale: p.locale,
    status,
    exit_code: statusToExitCode(status),
    duration_ms: Math.max(0, Math.round((performance.now() - p.start) * 100) / 100),
    scores: {
      hygiene: 1,
      budget_compliance: 1,
      fact_grounding: 1,
      ia_integrity: p.iaTotal > 0 ? round3(p.iaPassed / p.iaTotal) : null,
      agent_readiness: p.agentScore,
      visual_density: p.visualScore,
    },
    summary: {
      slots_checked: p.viewportsAudited.length,
      errors: errorCount,
      warnings: warningCount,
      slop_errors: 0,
      slop_warnings: 0,
      total_errors: errorCount,
      total_warnings: warningCount,
      incomplete_count: incompleteCount,
      total_words: 0,
      slop_hits_per_1k_words: 0,
    },
    violations: sorted.slice(0, 20),
    incomplete_reasons: p.incompleteReasons.slice(0, 10),
    blocking_needs: [],
    ...(p.renderMetrics ? { render_metrics: p.renderMetrics } : {}),
    ...(p.agentMetrics ? { agent_metrics: p.agentMetrics } : {}),
    meta: {
      tool: p.toolName,
      estimated_tokens: 0,
      truncated_count: Math.max(0, sorted.length - 20),
      viewports_audited: p.viewportsAudited,
    },
  };

  const budgeted = enforceTokenBudget(
    raw as unknown as Record<string, unknown>,
    "violations",
    p.maxTokens,
  );
  return VerificationReportSchema.parse(budgeted);
}
