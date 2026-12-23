// NDJSON structured logger writing strictly to stderr so stdout remains clean for JSON/JSON-RPC.

export type LogLevel = "debug" | "info" | "warn" | "error";

export function logStderr(
  level: LogLevel,
  component: string,
  msg: string,
  extra?: Record<string, unknown>,
): void {
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    component,
    msg,
    ...extra,
  };
  process.stderr.write(`${JSON.stringify(entry)}\n`);
}
