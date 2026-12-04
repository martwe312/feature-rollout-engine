import { readFile } from "node:fs/promises";
import { createEngine } from "./engine.ts";

async function main(args) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
    console.log("Usage: node cli.mjs CONFIG ENVIRONMENT FLAG SUBJECT [ATTRIBUTES_JSON]");
    return;
  }
  if (args.length < 4 || args.length > 5) {
    throw new Error("Usage: node cli.mjs CONFIG ENVIRONMENT FLAG SUBJECT [ATTRIBUTES_JSON]");
  }

  const [path, environment, flag, subject, rawAttributes = "{}"] = args;
  const attributes = JSON.parse(rawAttributes);
  if (
    attributes === null || typeof attributes !== "object" || Array.isArray(attributes)
    || Object.values(attributes).some((value) => typeof value !== "string")
  ) {
    throw new Error("ATTRIBUTES_JSON must be a JSON object with string values");
  }

  const config = JSON.parse(await readFile(path, "utf8"));
  const engine = createEngine(config);
  const decision = await engine.evaluate(environment, flag, subject, attributes);
  console.log(JSON.stringify(decision, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
