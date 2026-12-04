# Feature Rollout Engine

[![CI](https://github.com/martwe312/feature-rollout-engine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/martwe312/feature-rollout-engine/actions/workflows/ci.yml)

A TypeScript library and CLI for releasing a feature to a stable percentage of users. Each evaluation returns a decision and the reason for it.

[Evaluation engine](engine.ts) · [Example flag configuration](example-config.json) · [Tests](test/engine.test.mjs)

## Run locally

Requires Node.js 24 or newer. Runtime and tests have no package dependencies.

```sh
node cli.mjs example-config.json production new-checkout qa-user
node cli.mjs example-config.json production new-checkout visitor '{"plan":"internal"}'
node --test
```

```json
{
  "enabled": true,
  "reason": "subject_override"
}
```

To type-check the library with npm:

```sh
npm exec --yes --package=typescript@5.8.3 -- tsc -p tsconfig.json
```

## Evaluation order

1. A missing environment or flag returns disabled. Setting a flag's `enabled` field to `false` disables it for everyone in that environment.
2. An explicit subject override returns its configured value.
3. The first matching attribute rule returns its configured value.
4. A SHA-256 hash of the environment, flag name, salt, and subject ID maps the subject to one of 10,000 buckets. The feature is enabled when the bucket falls below `rolloutBasisPoints`.

A rollout of 1,500 basis points targets about 15% of eligible subjects. Increasing the threshold adds subjects while preserving the earlier cohort. To keep assignments stable, preserve the environment name, flag name, salt, and subject ID.

## Embed in an application

```ts
import { createEngine } from "./engine.ts";

const engine = createEngine({
  environments: {
    production: {
      "new-checkout": {
        enabled: true,
        salt: "checkout-v1",
        rolloutBasisPoints: 1500,
      },
    },
  },
});

const decision = await engine.evaluate("production", "new-checkout", "user-42");
```

Validate a new configuration with `createEngine` before swapping it into the app. The engine captures values at initialization, so editing the input object does not change live decisions. Keep experiment assignments, metric collection, and configuration distribution in the application layer. Use application authorization to protect restricted features.

Tests cover precedence, both percentage boundaries, stable and growing cohorts, configuration validation, and CLI error handling.
