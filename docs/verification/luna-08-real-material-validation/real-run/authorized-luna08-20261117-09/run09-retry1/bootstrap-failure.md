# run09-retry1 bootstrap failure

The first child-attempt launch made no provider or ASR request.

Command omitted:

```text
node --experimental-loader ./scripts/typescript-extension-loader.mjs
```

Node failed while resolving `lib/script-providers/openai-compatible` before entering
the retry workflow. Only `authorization.md` existed at that point. The same child
attempt was rerun with the required loader.
