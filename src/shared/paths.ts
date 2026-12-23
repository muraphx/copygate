import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the package root regardless of whether code runs from dist/ or .build-tools/src/.
 */
export function getPackageRoot(): string {
  let current = __dirname;
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(current, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string };
        if (parsed.name === "copygate") {
          return current;
        }
      } catch {
        // continue walking up
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

export function resolveRulesDir(customDir?: string): string {
  if (customDir) return path.resolve(customDir);
  return path.join(getPackageRoot(), "rules");
}

export function resolveSchemasDir(): string {
  return path.join(getPackageRoot(), "schemas");
}

export function resolveCorpusDbPath(customPath?: string): string {
  if (customPath) return path.resolve(customPath);
  if (process.env.COPYGATE_CORPUS_DB) return path.resolve(process.env.COPYGATE_CORPUS_DB);
  const root = getPackageRoot();
  const distPath = path.join(root, "dist", "corpus.sqlite");
  if (fs.existsSync(distPath)) return distPath;
  const corpusPath = path.join(root, "corpus", "corpus.sqlite");
  if (fs.existsSync(corpusPath)) return corpusPath;
  return distPath;
}
