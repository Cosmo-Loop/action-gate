# Contributing to ActionGate

This page covers what a change must respect, how to set the repository up, how a change is made and reviewed, and how versions and releases work. What the project stands for is in [docs/DESIGN.md](docs/DESIGN.md).

## Ground rules

- **Model output is a proposal, never a call.** Everything a model returns is shape-normalised and judged by the gate before anything is done with it. A change that lets model output reach an executor without passing the gate, or lets a command run without a person outside the two opt-in paths of the host contract ([docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md) §5), will not be merged, however convenient.
- **No model in a verdict.** The gate is ordinary code: the same inputs and the same state give the same verdict. A check that asks a model, or draws a random number, does not belong in it.
- **Deny wins, fail closed.** A new check refuses when its input is missing or ambiguous. Where the evidence for an answer is real but incomplete, the claim is kept and marked for a person (`requiresConfirm`); nothing is accepted without a mark or dropped without a code.
- **The core imports no host code.** Whatever is specific to a host or a domain enters `packages/core` as an argument; `scripts/build-check.mjs` checks the imports. If a change seems to need domain knowledge in the core, open an issue first so that the seam can be discussed.
- **A changed verdict is a versioned change.** If a verdict can change for an existing input, the change is listed in `CHANGELOG.md` under *Changed* with the bench cases that show it, and the version follows [Versioning](#versioning).
- **Documents state mechanisms.** A sentence in a document must be checkable against the code: write what the code does and which code it returns, not that something is safe. A limit of the gate goes into [docs/LIMITS.md](docs/LIMITS.md), and other documents refer to its row.

## Setup

```bash
git clone https://github.com/Cosmo-Loop/action-gate.git
cd action-gate
npm ci
npm run build          # builds the core and the ui: the suites and the examples import their dist
npm test               # every regression suite, the worst-case bench included; the PostgreSQL suites run only with ACTIONGATE_TEST_DB=1 (see examples/README.md)
npm run hooks:install  # optional: run the regression suites before every push
```

Node.js 22.13 or newer is required (the reference host uses `node:sqlite`).

No test calls a model or needs an API key. Three suites need PostgreSQL (`hospital-smoke`, `library-smoke`, `school-smoke`) and run only with `ACTIONGATE_TEST_DB=1`: they connect to `localhost:5432` as `postgres` with the password in `PGPASSWORD` (`1` when it is not set), and each drops and recreates a schema of its own. Without the variable they are reported as `SKIP`, and nothing touches a database.

`npm test -- <word>` runs the suites whose name, domain or kind contains the word; the suite table and the other options are at the top of `scripts/test-all.mjs`.

Other checks CI runs, each available locally:

```bash
npm run typecheck          # every workspace and the hand-written declarations
npm run commands:check     # every `npm run <name>` in a tracked document, source file or workflow names an existing script, and TypeScript runs through tsx
npm run packages:check     # the published files, licence copies and metadata of every package
npm run packages:consumer  # the packed tarballs installed into an empty project, type-checked and loaded, audited (needs the registry)
npm run scan               # forbidden patterns in the working tree (in a source archive without git it walks the directory)
npm run scan:history       # the same over every reachable commit, path, commit message and author identity; prints the identities a push would publish
```

Style follows `.editorconfig` and the surrounding code. No formatter is part of the build, and pull requests that only reformat are not accepted.

## Making a change

1. Open an issue that describes the problem or the proposal, unless the change is a typo-level fix.
2. Branch from `main`.
3. Add or update tests. A change to what the gate decides must come with a test that fails without it. Tests live next to what they check (`examples/<dir>/`, `apps/<app>/test/`, `scripts/`); [examples/README.md](examples/README.md) explains each example directory. Register a new test file in the `SUITES` table of `scripts/test-all.mjs`: a full `npm test` fails while a test file is neither registered nor listed in `NOT_SUITES` with its reason.
4. Run `npm run build && npm test`; nothing that passed before may fail. For a change that touches a verdict, also run `npm run bench:replay`, which judges the committed model recordings again.
5. Update the documents that describe the behaviour you touched.
6. Open a pull request with the template. Keep it to one topic.

### Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, with an optional scope (`fix(core): …`). One summary line, then an optional body that says *why*.

### Licence of contributions

By opening a pull request you agree that your contribution is licensed under the project licence (Apache-2.0; see section 5 of [LICENSE](LICENSE)) and that you have the right to submit it.

## Versioning

The packages follow [SemVer](https://semver.org/). For `@cosmo-loop/action-gate`, a breaking change is any of these:

- A verdict becomes more permissive for an existing input: accepted where it was refused, or accepted without a mark where it was marked for a person. *Narrowing* the deny side in this way is a major change. *Widening* it — refusing, or marking for a person, what was accepted before — is a minor change, listed under *Changed* with the bench cases that show it.
- A reason code, claim code or result code is removed or renamed. Adding one is a minor change.
- A public export — a name exported by one of the five entry points (`packages/core/src/index.ts`, `pdp/index.ts`, `ingest/index.ts`, `advise/index.ts`, `cite/index.ts`) and listed in [docs/API.md](docs/API.md) — is removed, or its signature changes. A change that adds or removes an export updates docs/API.md and `packages/core/README.md` in the same pull request; the `api-surface` suite fails while the documents and the built declarations disagree.
- An environment variable is removed or renamed. A rename may ship in a minor release while the old name is still read as an alias; the alias is removed in the next major version.

Message texts are not part of the contract: hosts branch on codes.

The five published packages are released in lockstep: one repository tag `vX.Y.Z`, the same version in every package, one `CHANGELOG.md` entry per release. A breaking change in any of them is therefore a major release of all five.

## Releasing

For maintainers.

1. Update `CHANGELOG.md` (move *Unreleased* under a `## [X.Y.Z]` heading) and set the same version in the root `package.json` and in the five packages.
2. Merge to `main`. The commit that will be tagged is linked from the npm provenance, so its author address is published with it: use one you are willing to publish (a GitHub noreply address, for example). `npm run scan:history` lists the identities a push would publish.
3. Tag that commit `vX.Y.Z` and push the tag. The `release` workflow runs the ci workflow (its public scan needs the `FORBIDDEN_PATTERNS` secret), refuses a tag that is not on `main` or whose version differs from the root package, from any of the five packages or from the changelog heading (`scripts/release-pack.mjs`), packs the packages in dependency order and publishes the tarballs from the protected `npm-release` environment, with provenance. A version that is already on the registry is skipped, so the workflow can be run again after a partial failure.
4. Create the GitHub release from the tag, with the changelog section as its notes.

For the first release, in this order:

1. Create the `npm-release` environment with required reviewers, and configure either npm trusted publishing for this repository and `release.yml` or an `NPM_TOKEN` secret in that environment (the header of `.github/workflows/release.yml` describes both). The `@cosmo-loop` scope must exist on npmjs.com.
2. Check that every account named in `.github/CODEOWNERS` can write to the repository: a review is requested only from an owner who can.
3. Make the repository public. npm refuses provenance from a private repository, so the tag is pushed only after this step.
4. Turn on private vulnerability reporting (repository settings → *Advanced Security*), open the reporting link of [SECURITY.md](SECURITY.md) once to see that the form appears, and make sure the maintainers receive security alerts for the repository: GitHub notifies only administrators and security managers who watch it.
5. Make sure [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) names a contact the maintainers read: the release check refuses a tag while the placeholder `CONDUCT_CONTACT_NOT_SET` stands in its place. Choose under *Moderation options → Reported content* who may report content to them.
6. Push the tag.

## Review

Maintainers aim to answer a pull request within a week. A review looks at the ground rules above, at a test for the changed path, at new dependencies and the reason for each, and at whether the documents still match the code. CI runs the build, the type check, the package and command checks, the regression suites with the worst-case bench, the bench replay, the reference host's demo and the public scan on Node.js 22.13, 22 and 24, and the packed-tarball consumer check, on every pull request.

## Conduct and security

Participation is covered by the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are reported privately, never through a public issue: see [SECURITY.md](SECURITY.md).
