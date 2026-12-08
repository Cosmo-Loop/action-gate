# examples/ui — suites for @cosmo-loop/action-gate-ui

Both files import `packages/ui/src` and run without React, a DOM or a network.

| file | suite | checks |
|---|---|---|
| `turns.ts` | `ui-turns` | the pure layer: trace merge on resume, execution observations and their truncation, confirmation input seeding, outcomes |
| `controller.ts` | `ui-controller` | the state machine behind `useAgentTurns`: the confirmed input is the executed input, no double execution or resume, stale snapshots, clear/stop/unmount cancel, the cap on client actions |

```
npx tsx examples/ui/controller.ts
```
