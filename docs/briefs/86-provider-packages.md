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

## speech/whisper

Sends: the audio (by its name; the host adds the bytes), `model=whisper-1`,
`response_format=verbose_json`, `timestamp_granularities[]` word and segment, the language (setting,
else the request's, primary subtag) and the terms as `prompt`.

- **OpenAI shuts `whisper-1` down on 2027-02-26.** Its replacement `gpt-transcribe` answers with
  text only, without times, so it cannot serve this role. The package needs a new decision before
  then.
- Limits: 25 MB per file. The manifest declares 25,000,000 bytes and 780 s (WAV at 32,000 bytes a
  second).
- Times are seconds, rounded to whole milliseconds. Segments are sorted, cut at the end of the
  audio, and at least 1 ms long; a word goes to the last segment starting before its middle and is
  cut to it. Dropped: blank segments and words, segments starting after the audio, the detected
  language (an English name, not a tag), probabilities and tokens.
- The prompt limit is 224 tokens; the package sends at most 224 UTF-8 bytes of whole terms, which
  cannot exceed it. Further terms are left out.
- 429 with a balance or spend limit code is `provider_rejected`, other 429 `provider_unavailable`.

Sources, read 2026-12-24:

- https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
  (fields, verbose_json)
- https://developers.openai.com/api/docs/guides/speech-to-text (25 MB, 224 tokens)
- https://developers.openai.com/api/docs/deprecations (shutdown date)
- https://developers.openai.com/api/docs/guides/error-codes (status and error codes)

Not confirmed: whether 25 MB means 10^6 or 2^20 bytes (the smaller is declared).

## speech/voxtral

Sends: the audio (by its name), `model` (`voxtral-mini-transcribe-3`, default, or
`voxtral-small-transcribe-3`), `timestamp_granularities=segment`, `diarize` (setting, on by
default), the language (setting, else the request's) and up to 100 terms as `context_bias`.

- Limits: Mistral takes up to 2 GB and more than an hour; the audio shares a 65,536-token context
  with the terms. The manifest declares what one host call can carry: 64 MiB and 30 minutes.
- No word times exist. Speaker labels (`speaker_1`) hold within one call only, so for audio sent in
  several pieces the same label need not be the same person.
- A language outside Voxtral's list is `unsupported_input` (`nb` and `nn` are sent as `no`, `fil` as
  `tl`). Without a language the model detects it, and a returned code is passed on.
- Times as in Whisper: whole milliseconds, sorted, inside the audio. Dropped: blank segments,
  `score`, `usage`, the full `text`.
- Spend limit codes 2300 and 2309 to 2313 are `provider_rejected`; other 429 `provider_unavailable`.

Sources, read 2026-12-24:

- https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-files (models, fields, response)
- https://docs.mistral.ai/api/endpoint/audio/transcriptions (response schema)
- https://docs.mistral.ai/studio/audio/specs-and-limits/limits (2 GB, 65,536 tokens, 413)
- https://docs.mistral.ai/studio/audio/specs-and-limits/languages.md (language codes)
- https://docs.mistral.ai/studio/audio/speech-to-text/diarize-speakers (speaker labels)
- https://docs.mistral.ai/resources/error-glossary.md (status and spend limit codes)

Not confirmed: the list of accepted audio formats (the examples upload WAV); a maximum number of
`context_bias` entries (the pages read differ, 100 is kept); whether the version names ending in
`-3-0` on the model pages are preferable to the names used here, which the transcription guide uses.
