## What

<!-- One or two sentences: what changes and why. Link the issue. -->

## Gate behaviour

- [ ] No change to gate decisions
- [ ] Gate decisions change → described in CHANGELOG.md with the bench cases that show it; the version bump follows [CONTRIBUTING.md](../CONTRIBUTING.md#versioning) (narrowing the deny side is major)

## Checklist

- [ ] Tests added or updated; `npm run build && npm test` passes locally
- [ ] Docs updated where behaviour is described
- [ ] No domain-specific knowledge added to `packages/core`
- [ ] No credentials, internal hostnames or customer data in the diff
