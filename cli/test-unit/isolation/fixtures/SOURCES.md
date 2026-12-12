# Fixture sources

- `v1-typeorm-0-testError.txt`: `testError` of cycle index 0 in `runs/orm/typeorm/benchmark-cycles.json`, copied byte for byte. v1.0 stored only the first 2000 characters plus "...".
- `v1-prisma-1-testError.txt`: `testError` of cycle index 1 in `runs/orm/prisma/benchmark-cycles.json`, copied byte for byte. v1.0 stored only the first 2000 characters plus "...".
- `v1-drizzle-2-testError.txt`: `testError` of cycle index 2 in `runs/orm/drizzle/benchmark-cycles.json`, copied byte for byte. v1.0 stored only the first 2000 characters plus "...".
- `synthetic-build-error.txt`: written for these tests. v1.0 recorded no `buildError` text in any `runs/orm/*/benchmark-cycles.json` (every value is null), so there is no real sample. The shape follows `next build` type-error output.
- `synthetic-playwright-full.txt`: written for these tests, in the shape of Playwright's `list` reporter. It adds what the v1.0 samples cut off: stack frames in several forms, an attachment block and the report hint. The paths are invented.
