# examples/ingest — core suite: the knowledge ingest pipeline

`verify.ts` (suite `ingest`) checks the pipeline in `packages/core/src/ingest` that turns sources into knowledge nodes:
the gate rules that refuse a capture, fingerprint-based increments and STALE marking, VERIFIED granted by people only and
never overwritten, the Markdown store (round trip, ids that never leave the root, cancellation) and promotion bound to the
fingerprint the reviewer saw. It writes only to temporary directories; no database, model or network.

```
npx tsx examples/ingest/verify.ts
```
