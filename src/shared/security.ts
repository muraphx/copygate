import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export const MAX_INLINE_HTML_BYTES = 524_288; // 512 KB
export const MAX_FETCH_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_REDIRECTS = 5;

export class SecurityError extends Error {
  readonly code: "SSRF_BLOCKED" | "INVALID_INPUT";

  constructor(code: "SSRF_BLOCKED" | "INVALID_INPUT", message: string) {
    super(message);
    this.name = "SecurityError";
    this.code = code;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const base = ipv4ToInt(baseIp);
  if (base === null) return false;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (base & mask);
}

/**
 * Canonicalizes an IPv6 address (including compressed `::`, leading zeros,
 * zone suffixes, and embedded dotted-quad IPv4 tails like `::169.254.169.254`
 * or `64:ff9b::169.254.169.254`) into 8 numeric 16-bit hextets (RFC 4291).
 */
export function parseIpv6Hextets(ip: string): number[] | null {
  let clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const zoneIdx = clean.indexOf("%");
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean.includes(":")) return null;

  // Reject multiple `::`
  if (clean.split("::").length > 2) return null;

  // Handle mixed IPv4 tail (e.g., ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254)
  const lastColon = clean.lastIndexOf(":");
  const tail = clean.slice(lastColon + 1);
  let tailHextets: number[] = [];
  if (tail.includes(".")) {
    const v4 = ipv4ToInt(tail);
    if (v4 === null) return null;
    tailHextets = [(v4 >>> 16) & 0xffff, v4 & 0xffff];
    clean = clean.slice(0, lastColon);
    if (clean === "") {
      clean = "::";
    } else if (clean.endsWith(":")) {
      // Case like "::169.254.169.254" -> slice left ":" leaving "::"
      clean = `${clean}:`;
    }
  }

  const parts = clean.split("::");
  const parseGroup = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(Number.parseInt(tok, 16));
    }
    return out;
  };

  const targetLen = 8 - tailHextets.length;
  if (parts.length === 2) {
    const left = parseGroup(parts[0]!);
    const right = parseGroup(parts[1]!);
    if (!left || !right) return null;
    const missing = targetLen - left.length - right.length;
    if (missing < 0) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right, ...tailHextets];
  }

  const full = parseGroup(parts[0]!);
  if (!full || full.length !== targetLen) return null;
  return [...full, ...tailHextets];
}

function hextetsToIpv4(h: number[], startIdx: number): string {
  const hi = h[startIdx]!;
  const lo = h[startIdx + 1]!;
  return `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
}

export function canonicalizeIpv6(ip: string): string | null {
  const h = parseIpv6Hextets(ip);
  if (!h) return null;
  return h.map((v) => v.toString(16).padStart(4, "0")).join(":");
}

export function isLoopbackIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const h = parseIpv6Hextets(clean);
  if (h) {
    // ::1/128
    if (
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 &&
      h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1
    ) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    if (
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 &&
      h[4] === 0 && h[5] === 0xffff
    ) {
      return isLoopbackIp(hextetsToIpv4(h, 6));
    }
    // ::/96 (IPv4-compatible IPv6, excluding :: itself)
    if (
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 &&
      h[4] === 0 && h[5] === 0 && (h[6] !== 0 || h[7] !== 0)
    ) {
      return isLoopbackIp(hextetsToIpv4(h, 6));
    }
    return false;
  }
  const int = ipv4ToInt(clean);
  if (int === null) return false;
  return inCidr4(int, "127.0.0.0", 8);
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const h = parseIpv6Hextets(clean);
  if (h) {
    const h0 = h[0]!;
    const h1 = h[1]!;
    const h2 = h[2]!;
    const h3 = h[3]!;
    const h4 = h[4]!;
    const h5 = h[5]!;
    const h6 = h[6]!;
    const h7 = h[7]!;

    // ::/128 (unspecified) and ::1/128 (loopback) and ::/96 (IPv4-compatible IPv6)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6): extract embedded IPv4 and test it too, block prefix
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      if (isPrivateOrReservedIp(hextetsToIpv4(h, 6))) return true;
      return true;
    }
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return true;
    }
    // 64:ff9b:1::/48 (NAT64 local-use prefix)
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
      return true;
    }
    // 2002::/16 (6to4): extract embedded IPv4 and test it too, block prefix
    if (h0 === 0x2002) {
      if (isPrivateOrReservedIp(hextetsToIpv4(h, 1))) return true;
      return true;
    }
    // 2001:0::/32 (Teredo)
    if (h0 === 0x2001 && h1 === 0x0000) {
      return true;
    }
    // 2001:db8::/32 (Documentation)
    if (h0 === 0x2001 && h1 === 0x0db8) {
      return true;
    }
    // 100::/64 (Discard-only)
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
      return true;
    }
    // fc00::/7 (Unique local), fe80::/10 (Link-local), ff00::/8 (Multicast)
    if ((h0 & 0xfe00) === 0xfc00) return true;
    if ((h0 & 0xffc0) === 0xfe80) return true;
    if ((h0 & 0xff00) === 0xff00) return true;
    // Catch any unused zero-filled weirdness only if literally unspecified (already covered)
    void h6;
    void h7;
    return false;
  }

  // If net says it's IPv6 but our parser rejected it, fail closed
  if (clean.includes(":")) return true;

  const int = ipv4ToInt(clean);
  if (int === null) return true;

  return (
    inCidr4(int, "0.0.0.0", 8) ||
    inCidr4(int, "10.0.0.0", 8) ||
    inCidr4(int, "100.64.0.0", 10) ||
    inCidr4(int, "127.0.0.0", 8) ||
    inCidr4(int, "169.254.0.0", 16) ||
    inCidr4(int, "172.16.0.0", 12) ||
    inCidr4(int, "192.168.0.0", 16) ||
    inCidr4(int, "224.0.0.0", 4) ||
    inCidr4(int, "240.0.0.0", 4)
  );
}

export interface UrlValidationOptions {
  allowLocal?: boolean;
  skipDnsLookup?: boolean;
}

export interface ResolvedAuditTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

export async function resolveAndValidateAuditHost(
  rawUrl: string,
  options: UrlValidationOptions = {},
): Promise<ResolvedAuditTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SecurityError("INVALID_INPUT", `Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SecurityError(
      "SSRF_BLOCKED",
      `Blocked disallowed protocol '${parsed.protocol}'. Only http: and https: are permitted.`,
    );
  }

  const allowLocal =
    options.allowLocal === true && process.env.MCP_ALLOW_LOCALHOST_AUDIT !== "false";

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new SecurityError("SSRF_BLOCKED", "URL hostname is empty.");
  }

  const isLocalHostName =
    hostname === "localhost" || hostname.endsWith(".localhost") || isLoopbackIp(hostname);

  if (isLocalHostName && !allowLocal) {
    throw new SecurityError(
      "SSRF_BLOCKED",
      `Blocked localhost/loopback URL '${parsed.hostname}'. Pass --allow-local in local CLI mode to inspect localhost.`,
    );
  }

  if (net.isIP(hostname) !== 0 || hostname.includes(":")) {
    const ipFamily: 4 | 6 = hostname.includes(":") ? 6 : 4;
    const h6 = parseIpv6Hextets(hostname);
    const v4Int = ipv4ToInt(hostname);
    // Only allow pure IPv4/IPv6 loopback when allowLocal is explicitly enabled
    const isPureLoopback =
      hostname === "127.0.0.1" ||
      (v4Int !== null && inCidr4(v4Int, "127.0.0.0", 8)) ||
      (h6 !== null &&
        h6[0] === 0 && h6[1] === 0 && h6[2] === 0 && h6[3] === 0 &&
        h6[4] === 0 && h6[5] === 0 && h6[6] === 0 && h6[7] === 1);

    if (isPureLoopback) {
      if (!allowLocal) {
        throw new SecurityError("SSRF_BLOCKED", `Blocked loopback IP '${hostname}'.`);
      }
      return { url: parsed, address: h6 ? "::1" : hostname, family: ipFamily };
    }
    if (isLoopbackIp(hostname)) {
      throw new SecurityError(
        "SSRF_BLOCKED",
        `Blocked non-canonical loopback/mapped IP address '${hostname}'.`,
      );
    }
    if (isPrivateOrReservedIp(hostname)) {
      throw new SecurityError(
        "SSRF_BLOCKED",
        `Blocked private or reserved IP address '${hostname}'.`,
      );
    }
    return {
      url: parsed,
      address: h6 ? (canonicalizeIpv6(hostname) ?? hostname) : hostname,
      family: ipFamily,
    };
  }

  if (options.skipDnsLookup) {
    return { url: parsed, address: hostname, family: 4 };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new SecurityError("SSRF_BLOCKED", `DNS resolution failed for hostname '${hostname}'.`);
  }

  if (records.length === 0) {
    throw new SecurityError("SSRF_BLOCKED", `No DNS records found for '${hostname}'.`);
  }

  for (const rec of records) {
    if (isLoopbackIp(rec.address)) {
      if (!allowLocal) {
        throw new SecurityError(
          "SSRF_BLOCKED",
          `Hostname '${hostname}' resolved to loopback address '${rec.address}'.`,
        );
      }
    } else if (isPrivateOrReservedIp(rec.address)) {
      throw new SecurityError(
        "SSRF_BLOCKED",
        `Hostname '${hostname}' resolved to private/reserved IP '${rec.address}'.`,
      );
    }
  }

  const chosen = records[0]!;
  return {
    url: parsed,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

export async function validateAuditUrl(
  rawUrl: string,
  options: UrlValidationOptions = {},
): Promise<URL> {
  const resolved = await resolveAndValidateAuditHost(rawUrl, options);
  return resolved.url;
}

export interface PinnedFetchResult {
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * Fetches a URL in Node by pinning each request (and each redirect hop)
 * to the exact pre-validated DNS IP address, eliminating DNS-rebinding TOCTOU
 * between validation and Chromium navigation/subresource requests.
 */
export async function fetchUrlWithPinnedIp(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    allowLocal?: boolean;
    timeoutMs?: number;
    maxRedirects?: number;
    maxBytes?: number;
  } = {},
): Promise<PinnedFetchResult> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? MAX_FETCH_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs ?? 10_000;
  let currentUrl = rawUrl;
  let method = options.method ?? "GET";

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = await resolveAndValidateAuditHost(currentUrl, {
      allowLocal: options.allowLocal,
    });

    const res = await new Promise<{
      status: number;
      headers: http.IncomingHttpHeaders;
      body: Buffer;
    }>((resolve, reject) => {
      const client = target.url.protocol === "https:" ? https : http;
      const reqHeaders: Record<string, string> = {};
      if (options.headers) {
        for (const [k, v] of Object.entries(options.headers)) {
          const kl = k.toLowerCase();
          if (
            kl === "host" ||
            kl === "connection" ||
            kl === "accept-encoding" ||
            kl === "content-length"
          ) {
            continue;
          }
          reqHeaders[k] = v;
        }
      }

      const pinnedLookup: Parameters<typeof http.request>[1] extends { lookup?: infer L } ? L : never =
        ((_hostname: string, _opts: unknown, cb: (err: Error | null, addr: unknown, family?: number) => void) => {
          if (typeof _opts === "object" && _opts !== null && (_opts as { all?: boolean }).all) {
            cb(null, [{ address: target.address, family: target.family }]);
          } else {
            cb(null, target.address, target.family);
          }
        }) as never;

      const req = client.request(
        {
          protocol: target.url.protocol,
          hostname: target.url.hostname.replace(/^\[|\]$/g, ""),
          port: target.url.port || (target.url.protocol === "https:" ? 443 : 80),
          path: `${target.url.pathname}${target.url.search}`,
          method,
          headers: reqHeaders,
          lookup: pinnedLookup,
          servername:
            target.url.protocol === "https:" && net.isIP(target.url.hostname.replace(/^\[|\]$/g, "")) === 0
              ? target.url.hostname
              : undefined,
          timeout: timeoutMs,
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          let total = 0;
          incoming.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              req.destroy(new SecurityError("INVALID_INPUT", `Response exceeded ${maxBytes} bytes.`));
              return;
            }
            chunks.push(chunk);
          });
          incoming.on("end", () => {
            resolve({
              status: incoming.statusCode ?? 0,
              headers: incoming.headers,
              body: Buffer.concat(chunks),
            });
          });
          incoming.on("error", reject);
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error(`Pinned fetch timed out after ${timeoutMs}ms`));
      });
      req.on("error", reject);
      req.end();
    });

    if ([301, 302, 303, 307, 308].includes(res.status) && typeof res.headers.location === "string") {
      if (hop === maxRedirects) {
        throw new SecurityError("SSRF_BLOCKED", `Too many redirects (max ${maxRedirects}).`);
      }
      currentUrl = new URL(res.headers.location, target.url).toString();
      if (res.status === 303) method = "GET";
      continue;
    }

    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) {
      const kl = k.toLowerCase();
      if (
        kl === "transfer-encoding" ||
        kl === "connection" ||
        kl === "content-length" ||
        kl === "content-encoding" ||
        v === undefined
      ) {
        continue;
      }
      flatHeaders[kl] = Array.isArray(v) ? v.join(", ") : v;
    }

    return {
      finalUrl: target.url.toString(),
      status: res.status,
      headers: flatHeaders,
      body: res.body,
    };
  }

  throw new SecurityError("SSRF_BLOCKED", "Redirect validation exhausted.");
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16) || 32),
    )
    .replace(/&#(\d+);?/g, (_m, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10) || 32),
    )
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

function isDangerousUri(rawValue: string): boolean {
  const decoded = decodeHtmlEntities(rawValue).replace(/[\s\u0000-\u001f]+/g, "").toLowerCase();
  return (
    decoded.startsWith("javascript:") ||
    decoded.startsWith("vbscript:") ||
    decoded.startsWith("data:text/html")
  );
}

/**
 * Sanitizes inline HTML before rendering in headless Chromium:
 * - enforces 512 KB cap
 * - tags onclick attributes on non-semantic elements with data-copygate-onclick="true"
 * - strips script/iframe/object/embed/meta-refresh and inline JS event handlers
 * - neutralizes raw and entity-encoded javascript:/vbscript:/data:text/html URIs
 */
export function sanitizeInlineHtml(html: string): string {
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > MAX_INLINE_HTML_BYTES) {
    throw new SecurityError(
      "INVALID_INPUT",
      `Inline HTML size (${bytes} bytes) exceeds 512 KB limit (${MAX_INLINE_HTML_BYTES} bytes).`,
    );
  }

  let out = html;
  // Preserve clickability signal on non-semantic elements before stripping inline handlers
  out = out.replace(
    /<(div|span|li|img|svg|p)\b([^>]*?)\bonclick\s*=/gi,
    '<$1$2 data-copygate-onclick="true" data-stripped-onclick=',
  );
  // Strip executable and redirect tags (including whitespace inside closing tags)
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
  out = out.replace(/<script\b[^>]*\/?>/gi, "");
  out = out.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "");
  out = out.replace(/<iframe\b[^>]*\/?>/gi, "");
  out = out.replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, "");
  out = out.replace(/<object\b[^>]*\/?>/gi, "");
  out = out.replace(/<embed\b[^>]*\/?>/gi, "");
  out = out.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
  // Strip remaining inline event handlers
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Neutralize javascript:/vbscript:/data:text/html URIs (including HTML-entity-encoded forms)
  out = out.replace(
    /\b(href|src|action|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, attr: string, dq?: string, sq?: string, bare?: string) => {
      const val = dq ?? sq ?? bare ?? "";
      if (isDangerousUri(val)) {
        return `${attr}="#"`;
      }
      return full;
    },
  );

  return out;
}
