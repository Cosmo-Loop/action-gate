# examples/studio — suites for the Studio adapters

These check the two adapter packages that ActionGate Studio (`apps/`) is built on, at the declaration layer; they are not a
Studio example to run. Both import the built core (`npm run build` first).

| file | suite | checks |
|---|---|---|
| `agent.mjs` | `studio-agent` | `@cosmo-loop/action-gate-adapter-studio`: the operations catalogue passes the core lint, there is no promotion action, queries reach the ports, commands are proposed only with requiresConfirm |
| `dev-path.mjs` | `dev-path` | `@cosmo-loop/action-gate-adapter-dev`: the development-request path on a temporary git repository with a stub pull-request forge — path policy, gates, commit and pull-request rules, cleanup |

`dev-path.mjs` needs `git` on the PATH; it creates and removes its own temporary repository and makes no network call.

```
node examples/studio/dev-path.mjs
```
