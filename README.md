# CeeCee

A browser extension that reads the job posting you're looking at, scores it
against your profile, and tracks the jobs you care about. Everything is stored
in your browser; the only outside service is Groq, called with your own API key
when you extract a posting or ask CeeCee to write something.

The design and every decision behind it are in
[docs/CeeCee Design Doc.md](docs/CeeCee%20Design%20Doc.md).

## Building

Requirements: Node.js 24 (built with 24.19.0) and npm 11.

```sh
npm ci
npm run build:firefox   # unpacked extension in .output/firefox-mv2/
npm run zip:firefox     # signed-upload zip and sources zip in .output/
npm run build           # Chrome build in .output/chrome-mv3/
```

The build is [WXT](https://wxt.dev) with Vite; no environment variables or
network access are needed beyond `npm ci`.

`public/onet/seed.json.gz` is generated (gzipped JSON) from the O*NET 31.0
database by `scripts/onet/build-seed.ts` and committed, so building doesn't need the raw
O*NET exports. See [lib/onet/README.md](lib/onet/README.md) to rebuild it, and
[lib/onet/NOTICE.md](lib/onet/NOTICE.md) for the CC BY 4.0 attribution.

## Developing

```sh
npm run dev:firefox   # Firefox with the extension loaded and reloading on change
npm run compile       # type-check
npx vitest run        # tests
```

The tests use captured job pages under `tests/fixtures/`, which aren't
included in the sources zip.
