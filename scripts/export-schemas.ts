import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  ContentSpecSchema,
  FactLedgerSchema,
  IASpecSchema,
  VerificationReportSchema,
} from "../src/core/schemas.js";
import { getPackageRoot } from "../src/shared/paths.js";

const root = getPackageRoot();
const outDir = path.join(root, "schemas");
fs.mkdirSync(outDir, { recursive: true });

const targets: Array<{ filename: string; id: string; title: string; schema: z.ZodType }> = [
  {
    filename: "fact-ledger.schema.json",
    id: "https://copygate.dev/schemas/fact-ledger.schema.json",
    title: "FactLedger",
    schema: FactLedgerSchema,
  },
  {
    filename: "ia-spec.schema.json",
    id: "https://copygate.dev/schemas/ia-spec.schema.json",
    title: "IASpec",
    schema: IASpecSchema,
  },
  {
    filename: "content-spec.schema.json",
    id: "https://copygate.dev/schemas/content-spec.schema.json",
    title: "ContentSpec",
    schema: ContentSpecSchema,
  },
  {
    filename: "verification-report.schema.json",
    id: "https://copygate.dev/schemas/verification-report.schema.json",
    title: "VerificationReport",
    schema: VerificationReportSchema,
  },
];

for (const target of targets) {
  const jsonSchema = z.toJSONSchema(target.schema, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;

  const finalSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: target.id,
    title: target.title,
    ...jsonSchema,
  };

  const outPath = path.join(outDir, target.filename);
  fs.writeFileSync(outPath, `${JSON.stringify(finalSchema, null, 2)}\n`, "utf8");
}

process.stderr.write(`Exported ${targets.length} JSON Schema Draft 2020-12 files to ${outDir}\n`);
