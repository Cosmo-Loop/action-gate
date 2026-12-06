# examples/knowledge — core suites: knowledge loader, retrieval, claim gate, citations

Regression suites for `packages/core/src/knowledge`. Each file imports the core from its source; no database, model or
network. `fixtures/kb` and `fixtures/kb-rq` are small knowledge bases (Markdown files with front matter) that the suites load
through `ACTIONGATE_KB_PATH`; their text is Korean on purpose, because tokenising and grounding must work on Hangul.

| file | suite | checks |
|---|---|---|
| `kb-loader.ts` | `kb-loader` | hand-written front matter, duplicate ids, one bad file never takes the corpus down, retrieval returns verified nodes unless asked, the refresh service |
| `retrieval-quality.ts` | `retrieval-quality` | idf weighting keeps generic words from pulling up unrelated nodes |
| `retriever-injection.ts` | `retriever-injection` | a replaced retriever changes which nodes the model sees, never whether a claim is accepted |
| `negation-guard.ts` | `negation-guard` | a claim that adds a negation its node does not contain goes to a person (requiresConfirm) |
| `hangul-overlap.ts` | `hangul-overlap` | two-character Hangul words count as content tokens in the claim gate |
| `cite-source.ts` | `cite-source` | the authoring citation check: every matching host rule points at an existing, verified node |

```
npx tsx examples/knowledge/kb-loader.ts
```
