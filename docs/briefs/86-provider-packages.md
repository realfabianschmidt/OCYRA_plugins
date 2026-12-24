# 86 Provider packages: what they send, limits and sources

App brief 86 (slices 4 and 5) owns this work. Each package is one `handler.js` whose only network
access is `host.http` to the hosts in its manifest. The key is a secret setting that the host puts
into the request; the plugin never sees it. A package cannot import a shared module, so each carries
a copy of one prelude; `tests/providers/packages.test.mjs` keeps the copies equal. No service was
called while building them: requests, responses and fixtures follow the documentation named below.

## Common

- Errors use the closed codes only: HTTP 400, 413, 415, 422 give `unsupported_input`; 408, 429 and
  5xx, and a provider that cannot be reached, give `provider_unavailable`; any other status (401,
  402, 403, 404, 456, redirects) and an answer of the wrong shape give `provider_rejected`. No key,
  text or response enters an error.
- The host never repeats a call, and neither does a package.
- Licence: these are first-party sources of this repository, like the other packages. They contain
  no third-party code or data.

## translation/deepl

Sends per request: the texts, source and target language, formality (unless default), the unit
context, matching terms as instructions, and for inline codes XML placeholders. The plan setting
picks `api-free.deepl.com` or `api.deepl.com`.

- Batches: at most 50 texts and a JSON body of at most 128 KiB. Units with different `context`, or
  with and without codes, go in separate requests. A single unit over the size is
  `unsupported_input` with its number.
- Inline codes: an opening `<n>` directly matched by `</n>` travels as `<g i="">`, every other code
  as `<x i=""/>`. Every code must come back exactly once and correctly nested, otherwise the whole
  call is `provider_rejected` with the unit's number: the artifact has no way to fail one unit.
- Terms: `custom_instructions` (10 of 300 characters) for target languages de, en, es, fr, it, ja,
  ko, zh and their variants; other targets get none, and terms that do not fit are left out. A
  setting switches this off. DeepL's Python library says instructions select the
  `quality_optimized` model. Glossaries are not used: they must be created on the account first.
- Not sent: `maxLength` (the API has no such field). Line breaks are not sentence breaks
  (`split_sentences: nonewlines`), so the translation may move or drop them.
- Cue texts without inline codes go as plain text, so formatting tags in them are not protected.

Sources, read 2026-12-24:

- https://developers.deepl.com/api-reference/translate/request-translation.md (fields, formality,
  128 KiB, custom instruction limits, response)
- https://developers.deepl.com/docs/resources/usage-limits (128 KiB)
- https://developers.deepl.com/docs/best-practices/error-handling (403, 413, 429, 456, 5xx, 529)
- https://developers.deepl.com/docs/getting-started/auth (hosts, `DeepL-Auth-Key `)
- https://developers.deepl.com/docs/translate/translating-xml.md (tag handling v2)
- https://raw.githubusercontent.com/DeepLcom/deepl-node/main/src/types.ts (language codes)
- https://github.com/DeepL/deepl-python (instruction target languages, model choice)

Not confirmed: the 50 texts per request (the current API reference names only the size limit; 50
is kept as the safe bound), whether custom instructions work on the free plan, and how DeepL
escapes characters in XML (standard XML escaping is assumed).
