# OCYRA first-party plugins

This repository owns the v3 first-party plugin packages. SubRip now uses the sole API-v1
ES-module entry and explicit results. The synthetic foundation audit package also uses API v1,
including the structured host.data.read response. A development-only builder now produces signed fixture catalogs/archives; the app proof installs
those in a temporary profile. Product broker/host and release publication remain open.

Format packages: SubRip, WebVTT, ASS/SSA, SBV, SAMI, MicroDVD, XLIFF, CSV, i18n JSON, TMX, glossary CSV, PDF, Word and Excel; see docs/briefs/88-format-packages.md.
The PDF package is built from sources/pdf: run npm ci --ignore-scripts and npm run build there, then commit
plugins/format/pdf/handler.js. npm run check says whether the committed script is the built one. It contains
PDF.js, pdf-lib and fontkit, listed with their licences in plugins/format/pdf/NOTICES.txt.
The Word and Excel packages are built the same way from sources/office and contain fflate for the archive.
Both also hold pages.wasm, which draws a document as pages for the preview, inside the app and without any other program.
It is built from sources/pages with node build.mjs (Rust, see rust-toolchain.toml there), which also writes the licence
list into NOTICES.txt; commit both. Word is read and laid out by parts of WordCraft, Excel by parts of GridCraft, each
at a fixed commit. The protocol is in the app's docs/spec/PLUGIN_API.md, "Page drawer".
plugins/audit/foundation-adapter is a synthetic text adapter: it joins repeated spaces and questions repeated
marks, and makes no accessibility or standards claim.
plugins/audit/documents (WCAG 2.1 AA and PDF/UA-1) and plugins/audit/eaa (EN 301 549 V3.2.1, behind the European
Accessibility Act) say what a program can tell and leave the rest to a person; neither claims conformity. Below the
line "From here on" their handlers are the same, and a test keeps them so. See the app's docs/briefs/156-accessibility-audits.md.
Provider packages: DeepL and Voxtral (cloud), Ollama and whisper.cpp (programs on this computer that the user starts); see docs/briefs/86-provider-packages.md.
llama.cpp, Parakeet and Speaker recognition bring their program and models along: the app loads them on request and runs them in its sandbox (brief 157 of the app).

Run npm run verify, then npm run test:reference -- --reference <app GP02 directory>.
Also npm run test:reference:gp03 -- --reference <app GP03 directory>. The reference path is an explicit checkout argument; no app source is copied here.

npm run test:harness -- <plugin-harness> runs every package and example in the app's own engine and behind its checks.
The program is built in the app's repository with cargo build -p plugin_runtime --bin plugin-harness; its guide for authors
is docs/plugins/README.md there. A package without a case fails. examples/ holds packages to start from; none is a product
and none is in the catalog.

Historical Q1.5 evidence uses commit 0856ba3, not the current package tree. Supply a detached
checkout of that commit to the historical spike; there is no runtime compatibility adapter.
The app brief 38 owns end-to-end acceptance and the pinned product-package revision.


Build a development fixture (Git and Node built-ins only):

~~~sh
npm run build:development -- --out <new-directory> --base-url <https-artifact-base/> --sequence 1 --issued-at 2026-10-23T00:00:00Z --expires-at 2026-10-24T00:00:00Z
~~~

Commit package changes first. The builder reads exact HEAD blobs, defaults to internal,
requires an unused output path, and returns the source commit/catalog digest. Choose explicit
fixture times and sequence; no current date, timestamped filename or live fetch affects bytes.
The built-in signing seed is PUBLIC RFC test data, never an operational publisher identity;
release admission refuses it. No catalog URL is changed or artifact automatically published.

## The test channel

The app installs from `catalog/internal`, signed with a test key. This is not a release: before release 1 a final key and
the stable channel take its place, and the two never share a key.

~~~sh
node tools/create-key.mjs <new file outside any repository>      # once; prints the public key for the app
node tools/publish-catalog.mjs <that key file>                   # after every package change, and before 90 days pass
~~~

Commit package changes first, then commit and push what the second command wrote. Raise a package's version with every change.
The secret key file never enters a repository, a log or a build. Without it no further catalog can be signed for this channel.
The synthetic foundation packages are left out.
