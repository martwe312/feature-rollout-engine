import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createEngine } from "../engine.ts";

function fixture(overrides = {}) {
  return {
    environments: {
      prod: {
        checkout: {
          enabled: true,
          salt: "checkout-v1",
          rolloutBasisPoints: 2500,
          ...overrides,
        },
      },
    },
  };
}

test("absent flags and environments are disabled", async () => {
  const engine = createEngine(fixture());
  assert.deepEqual(await engine.evaluate("preview", "checkout", "ada"), {
    enabled: false, reason: "unknown_environment",
  });
  assert.deepEqual(await engine.evaluate("prod", "unknown", "ada"), {
    enabled: false, reason: "unknown_flag",
  });
});

test("the kill switch supersedes overrides, rules, and rollout", async () => {
  const engine = createEngine(fixture({
    enabled: false,
    rolloutBasisPoints: 10000,
    overrides: { ada: true },
    rules: [{ attribute: "plan", equals: "staff", enabled: true }],
  }));
  assert.deepEqual(await engine.evaluate("prod", "checkout", "ada", { plan: "staff" }), {
    enabled: false, reason: "flag_disabled",
  });
});

test("false overrides take precedence and the first matching rule wins", async () => {
  const engine = createEngine(fixture({
    overrides: { ada: false },
    rules: [
      { attribute: "plan", equals: "staff", enabled: true },
      { attribute: "plan", equals: "staff", enabled: false },
    ],
  }));
  assert.deepEqual(await engine.evaluate("prod", "checkout", "ada", { plan: "staff" }), {
    enabled: false, reason: "subject_override",
  });
  assert.deepEqual(await engine.evaluate("prod", "checkout", "lin", { plan: "staff" }), {
    enabled: true, reason: "attribute_rule", ruleIndex: 0,
  });
  const inherited = Object.create({ plan: "staff" });
  assert.equal((await engine.evaluate("prod", "checkout", "lin", inherited)).reason, "rollout");
});

test("bucketing is stable across engine instances", async () => {
  const engine = createEngine(fixture());
  const expected = { enabled: true, reason: "rollout", bucket: 119, threshold: 2500 };
  assert.deepEqual(await engine.evaluate("prod", "checkout", "ada"), expected);
  assert.deepEqual(await createEngine(fixture()).evaluate("prod", "checkout", "ada"), expected);
});

test("increasing the rollout preserves each subject's bucket and enabled cohort", async () => {
  const low = createEngine(fixture({ rolloutBasisPoints: 2500 }));
  const high = createEngine(fixture({ rolloutBasisPoints: 7500 }));
  const ids = Array.from({ length: 64 }, (_, index) => `subject-${index}`);
  const comparisons = await Promise.all(ids.map(async (id) => [
    await low.evaluate("prod", "checkout", id),
    await high.evaluate("prod", "checkout", id),
  ]));

  for (const [before, after] of comparisons) {
    assert.equal(before.bucket, after.bucket);
    assert.ok(!before.enabled || after.enabled);
  }
  assert.ok(comparisons.some(([before, after]) => !before.enabled && after.enabled));
});

test("zero and full rollout have exact boundaries and environments are independent", async () => {
  const config = fixture({ rolloutBasisPoints: 0 });
  config.environments.preview = {
    checkout: { ...config.environments.prod.checkout, rolloutBasisPoints: 10000 },
  };
  const engine = createEngine(config);
  const off = await engine.evaluate("prod", "checkout", "ada");
  const on = await engine.evaluate("preview", "checkout", "ada");
  assert.equal(off.enabled, false);
  assert.equal(on.enabled, true);
  assert.notEqual(off.bucket, on.bucket);
});

test("configuration is validated and captured when the engine starts", async () => {
  assert.throws(() => createEngine(fixture({ rolloutBasisPoints: 10001 })), /rolloutBasisPoints/);
  assert.throws(() => createEngine(fixture({ rolloutBasisPoints: 1.5 })), /rolloutBasisPoints/);
  assert.throws(() => createEngine(fixture({ rolloutBasisPoint: 500 })), /unknown field/);
  assert.throws(() => createEngine(fixture({ overrides: { ada: 0 } })), /boolean/);
  assert.throws(() => createEngine(fixture({ rules: [{ attribute: "plan" }] })), /equals/);
  const config = fixture({ rolloutBasisPoints: 0 });
  const engine = createEngine(config);
  config.environments.prod.checkout.rolloutBasisPoints = 10000;
  assert.equal((await engine.evaluate("prod", "checkout", "ada")).enabled, false);
});

test("map lookups handle subject IDs that match prototype names", async () => {
  const engine = createEngine(fixture({
    overrides: JSON.parse('{"__proto__":true,"constructor":false}'),
  }));
  assert.equal((await engine.evaluate("prod", "checkout", "__proto__")).enabled, true);
  assert.equal((await engine.evaluate("prod", "checkout", "constructor")).enabled, false);
});

test("CLI emits JSON decisions and reports invalid inputs on stderr", () => {
  const args = [
    fileURLToPath(new URL("../cli.mjs", import.meta.url)),
    fileURLToPath(new URL("../example-config.json", import.meta.url)),
    "production", "new-checkout", "visitor",
  ];
  const result = execFileSync(process.execPath, [...args, '{"plan":"internal"}'], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(result), { enabled: true, reason: "attribute_rule", ruleIndex: 0 });
  const invalid = spawnSync(process.execPath, [...args, "[]"], { encoding: "utf8" });
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /string values/);
  assert.equal(invalid.stdout, "");
});
