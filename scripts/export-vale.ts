import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { getPackageRoot } from "../src/shared/paths.js";

const root = getPackageRoot();
const rulesDir = path.join(root, "rules");
const outDir = path.join(root, "vale-export");
fs.mkdirSync(outDir, { recursive: true });

for (const file of ["slop-en.yaml", "slop-ptbr.yaml"]) {
  const raw = fs.readFileSync(path.join(rulesDir, file), "utf8");
  const docs = YAML.parseAllDocuments(raw);
  const localeDir = path.join(outDir, file.replace(".yaml", ""));
  fs.mkdirSync(localeDir, { recursive: true });

  for (const doc of docs) {
    const obj = doc.toJSON() as Record<string, unknown> | null;
    if (!obj || typeof obj !== "object") continue;
    const ruleId = String(obj.x_rule_id ?? "RULE").replace(/[^A-Za-z0-9_.-]/g, "_");
    const valeDoc: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (!k.startsWith("x_")) {
        valeDoc[k] = v;
      }
    }
    fs.writeFileSync(path.join(localeDir, `${ruleId}.yml`), YAML.stringify(valeDoc), "utf8");
  }
}

process.stderr.write(`Exported Vale-compatible rule files to ${outDir}\n`);
