# examples/guard — core suites: input guard, permissions and scope, advice

Regression suites for `packages/core/src/guard` and `packages/core/src/pdp`. Each file imports the core from its source and
replaces the database with an in-memory stand-in; no PostgreSQL is needed.

| file | suite | checks |
|---|---|---|
| `input-guard.ts` | `input-guard` | guard profiles per database handle, reasons that describe only the caller's own value, the numeric block |
| `openset-guard.ts` | `openset-guard` | an observed value alone never blocks (only a declared closed set does); quantity slips are still found |
| `pdp-policy.ts` | `pdp-policy` | the permission and scope engine: deny wins, unknown policy fails closed, cache per handle (uses casbin) |
| `a3-advise.ts` | `a3-advise` | advice never blocks, one intervention per action and session, labels, the promotion threshold |
| `a3-feedback.ts` | `a3-feedback` | labels feed the learner; declared verdicts are never lowered by labels |
| `learning-loop.ts` | `guard-learning-loop` | the learning loop over the audit history: labels feed the profiles, only recent rows are read, expired profiles are served while they refresh in the background |

`learning-loop.ts` is a registered suite: its stale-while-revalidate case sets the TTL from the time that has passed, so it
does not depend on the speed of the machine.

```
npx tsx examples/guard/pdp-policy.ts
```
