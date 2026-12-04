const BUCKET_COUNT = 10_000;
const UINT32_RANGE = 2 ** 32;
const encoder = new TextEncoder();

type JsonObject = Record<string, unknown>;

interface Rule {
  attribute: string;
  equals: string;
  enabled: boolean;
}

interface Flag {
  enabled: boolean;
  salt: string;
  rolloutBasisPoints: number;
  overrides: ReadonlyMap<string, boolean>;
  rules: readonly Rule[];
}

export type Decision =
  | { enabled: false; reason: "unknown_environment" | "unknown_flag" | "flag_disabled" }
  | { enabled: boolean; reason: "subject_override" }
  | { enabled: boolean; reason: "attribute_rule"; ruleIndex: number }
  | { enabled: boolean; reason: "rollout"; bucket: number; threshold: number };

export interface Engine {
  evaluate(
    environment: string,
    flagName: string,
    subjectId: string,
    attributes?: Readonly<Record<string, string>>,
  ): Promise<Decision>;
}

function objectValue(input: unknown, path: string): JsonObject {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError(`${path}: expected an object`);
  }
  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${path}: expected a plain object`);
  }
  return input as JsonObject;
}

function allowKeys(input: JsonObject, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${path}.${key}: unknown field`);
    }
  }
}

function stringValue(input: unknown, path: string): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new TypeError(`${path}: expected a non-empty string`);
  }
  return input;
}

function booleanValue(input: unknown, path: string): boolean {
  if (typeof input !== "boolean") {
    throw new TypeError(`${path}: expected a boolean`);
  }
  return input;
}

function parseRules(input: unknown, path: string): Rule[] {
  if (!Array.isArray(input)) {
    throw new TypeError(`${path}: expected an array`);
  }

  return Array.from(input, (entry: unknown, index) => {
    const rulePath = `${path}[${index}]`;
    const rule = objectValue(entry, rulePath);
    allowKeys(rule, ["attribute", "equals", "enabled"], rulePath);
    return {
      attribute: stringValue(rule.attribute, `${rulePath}.attribute`),
      equals: stringValue(rule.equals, `${rulePath}.equals`),
      enabled: booleanValue(rule.enabled, `${rulePath}.enabled`),
    };
  });
}

function parseFlag(input: unknown, path: string): Flag {
  const config = objectValue(input, path);
  allowKeys(config, ["enabled", "salt", "rolloutBasisPoints", "overrides", "rules"], path);
  const threshold = config.rolloutBasisPoints;
  if (
    typeof threshold !== "number" || !Number.isInteger(threshold)
    || threshold < 0 || threshold > BUCKET_COUNT
  ) {
    throw new TypeError(`${path}.rolloutBasisPoints: expected an integer from 0 to 10000`);
  }

  const overrides = new Map<string, boolean>();
  if (config.overrides !== undefined) {
    for (const [subject, value] of Object.entries(objectValue(config.overrides, `${path}.overrides`))) {
      stringValue(subject, `${path}.overrides key`);
      overrides.set(subject, booleanValue(value, `${path}.overrides[${JSON.stringify(subject)}]`));
    }
  }

  return {
    enabled: booleanValue(config.enabled, `${path}.enabled`),
    salt: stringValue(config.salt, `${path}.salt`),
    rolloutBasisPoints: threshold,
    overrides,
    rules: config.rules === undefined ? [] : parseRules(config.rules, `${path}.rules`),
  };
}

async function bucketFor(environment: string, flagName: string, salt: string, subjectId: string) {
  const input = encoder.encode(JSON.stringify([environment, flagName, salt, subjectId]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  const prefix = new DataView(digest).getUint32(0);
  return Math.floor(prefix * BUCKET_COUNT / UINT32_RANGE);
}

export function createEngine(input: unknown): Engine {
  const config = objectValue(input, "config");
  allowKeys(config, ["environments"], "config");
  const environments = new Map<string, ReadonlyMap<string, Flag>>();
  for (const [environment, value] of Object.entries(objectValue(config.environments, "config.environments"))) {
    stringValue(environment, "environment name");
    const path = `config.environments[${JSON.stringify(environment)}]`;
    const flags = new Map<string, Flag>();
    for (const [name, definition] of Object.entries(objectValue(value, path))) {
      stringValue(name, `${path} flag name`);
      flags.set(name, parseFlag(definition, `${path}[${JSON.stringify(name)}]`));
    }
    environments.set(environment, flags);
  }

  return {
    async evaluate(environment, flagName, subjectId, attributes = {}) {
      stringValue(subjectId, "subjectId");
      const flags = environments.get(environment);
      if (flags === undefined) {
        return { enabled: false, reason: "unknown_environment" };
      }
      const flag = flags.get(flagName);
      if (flag === undefined) {
        return { enabled: false, reason: "unknown_flag" };
      }
      if (!flag.enabled) {
        return { enabled: false, reason: "flag_disabled" };
      }

      const override = flag.overrides.get(subjectId);
      if (override !== undefined) {
        return { enabled: override, reason: "subject_override" };
      }

      const ruleIndex = flag.rules.findIndex(
        (rule) => Object.hasOwn(attributes, rule.attribute) && attributes[rule.attribute] === rule.equals,
      );
      if (ruleIndex !== -1) {
        return { enabled: flag.rules[ruleIndex]!.enabled, reason: "attribute_rule", ruleIndex };
      }

      const bucket = await bucketFor(environment, flagName, flag.salt, subjectId);
      const threshold = flag.rolloutBasisPoints;
      return { enabled: bucket < threshold, reason: "rollout", bucket, threshold };
    },
  };
}
