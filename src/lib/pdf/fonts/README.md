# Bundled PDF fonts

These `.ttf` files are embedded into generated PDFs by `@react-pdf/renderer`
(see `src/lib/pdf/fonts.ts`). Both families are licensed under the SIL Open Font
License 1.1, which permits bundling and embedding in documents.

| File | Family | Source |
|---|---|---|
| `PlusJakartaSans-{Regular,SemiBold,Bold}.ttf` | Plus Jakarta Sans | https://github.com/tokotype/PlusJakartaSans |
| `JetBrainsMono-{Regular,Medium,Bold}.ttf` | JetBrains Mono | https://github.com/JetBrains/JetBrainsMono |

The web UI loads the same two faces through `next/font/google`; these files exist
so the server-side PDF engine can embed them without a network request at
render time.

They are traced into the standalone build by `outputFileTracingIncludes` in
`next.config.ts` — removing that entry breaks PDF generation in production only.
