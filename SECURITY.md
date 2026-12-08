# Security Policy

ActionGate sits between a language model and the actions of a business system and decides what may pass. A flaw that lets through what the gate should have refused is a security issue by definition.

## Supported versions

| version | supported |
|---|---|
| the latest release | yes |
| earlier minor versions | critical fixes only, for six months after the minor version that replaced them |

## Reporting a vulnerability

**Do not put the details of a security problem in a public issue.**

Report it through GitHub's private vulnerability reporting for this repository: <https://github.com/Cosmo-Loop/action-gate/security/advisories/new> (the *Report a vulnerability* button on the repository's security page). It needs a GitHub account. The report is not public: it goes to the maintainers, and you stay on it as a collaborator.

If that form is not available to you, open an ordinary issue — the *Question* form will do — that says only that you have a security report and asks for a private channel. Put no details in it.

The maintainers aim to acknowledge a report within 72 hours and to send a status update at least every 7 days until it is resolved.

Include, where you can:

- the component (`@cosmo-loop/action-gate`, `-ui`, `-authoring`, `-adapter-*`, the reference host, the Studio server or UI, the MCP server) and its version;
- a minimal reproduction: the request, the principal, the catalogue entry and the policy that produce the wrong verdict — the bench host (`bench/host`) is a good base;
- the impact you believe it has, for example a command executed without confirmation, a scope bypass, or a claim accepted without the evidence it cites.

## What counts

The threat model — who the attacker is, what is trusted and what is left to the host — is in [docs/DESIGN.md §3](docs/DESIGN.md#3-threat-model).

In scope:

- a proposal that reaches an executor although the gate should have refused it: a permission or scope bypass, an action outside the catalogue, input the action does not declare;
- a command that runs without a person's confirmation, outside the two opt-in paths of the host contract ([docs/HOST_CONTRACT.md](docs/HOST_CONTRACT.md) §5);
- a claim that is accepted without the citation or the observation the documentation says it needs, or that cites a node outside the audience's tier;
- identity or evidence taken from the model or from the client where the documentation says it is not;
- output of a model, or content of an observation, that makes the core throw, hang or run without bound: the model is untrusted input;
- credentials or prompts that leak through an error or a log of the core;
- unsafe defaults in the reference host, in Studio or in the MCP server, and anything wrong with what the published packages contain or how they are released.

Out of scope:

- behaviour that [docs/LIMITS.md](docs/LIMITS.md) declares. A false sentence that reuses the words of a verified node is accepted (L1): that is a stated limit of a lexical check, not a vulnerability. A new way to reach a declared limit is welcome as an ordinary issue or a bench case;
- the application that embeds ActionGate: its authentication, its decision function, its executor and its business rules;
- attacks that need the operator token of Studio, or control of the host's process, database, policy or knowledge base;
- request volume and cost: a turn has a step budget and a time budget, and rate limiting is the host's;
- outages of a model provider, and what a provider sees of a prompt.

## Dependencies

The core's one runtime dependency is `axios`; `casbin`, which only `@cosmo-loop/action-gate/pdp` needs, is an optional peer dependency that a project installs itself. The repository's own `overrides` do not apply to a project that installs the packages, so CI audits what such a project gets: `npm run packages:consumer` installs the packed tarballs with every peer, optional ones included, into an empty project, prints every advisory `npm audit --omit=dev` reports there, and fails on a high or critical one.

## Disclosure

We follow coordinated disclosure. Once a fix is released we publish a GitHub security advisory, with credit to the reporter unless they prefer otherwise.
