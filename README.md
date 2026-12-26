# Quizbeam

Attested Wikipedia trivia. Every round, Quizbeam's server-side **Primus zkTLS** attestor fetches a real Wikipedia summary and signs its title, extract and page type. The app masks every mention of the answer inside the extract and builds a four-option question from a curated topic list — once you pick an option the sealed answer is revealed along with the proof, a link to the source article and your running score.

Local demo attestor works out of the box (no keys). Real Primus Network mode activates when `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` are configured.

## Run it

```bash
npm install
npm run dev        # http://localhost:5188 (Vite + /api mounted)
```

```bash
npm test           # 9 unit tests (topics/masking/options/daily rotation + API handler)
npm run build      # tsc --noEmit && vite build -> dist/
npm start          # tsx server/serve.ts: built dist + API on :5188 (override with PORT)
npm run preview    # Vite preview of dist on :5188
```

## How it works

- **24 curated topics** (Octopus, Honey bee, Great Barrier Reef, Mona Lisa, Jupiter, Coffee, Lightning, Machu Picchu, Sahara, Sushi, Colosseum, Moon, Ada Lovelace, Galápagos Islands, Tsunami, Piano, Eiffel Tower, Bicycle, Volcano, Penguin, Chocolate, Mount Everest, Vincent van Gogh, Amazon rainforest). Slugs are lowercase ASCII with hyphens (e.g. `galapagos-islands`). Unknown slugs return `404 unknown_topic` without an upstream call.
- **Daily question**: without `?topic=`, the API picks the topic for the current UTC day (`floor(now / 86,400,000) % 24`) and marks it `isDaily: true`. `?topic=daily` behaves the same. Picking a specific slug gives a practice question (`isDaily` is true only if it happens to be today's topic).
- **Upstream request**: `GET https://en.wikipedia.org/api/rest_v1/page/summary/<title>` with `Accept: application/json` and a descriptive `User-Agent` header (`Quizbeam/1.0 (Primus zkTLS demo; https://primuslabs.xyz)`), as Wikimedia etiquette expects.
- **Masking**: `maskTitle(extract, answer)` replaces every whole-word, case-insensitive occurrence of the answer with a block of `█` characters sized to the answer (4–12 blocks). Word boundaries are only applied on alphanumeric edges, so titles such as `C++` still mask cleanly, and plurals like `Octopuses` stay visible as a hint. Titles with accents (e.g. `Galápagos Islands`) are matched literally and with flexible whitespace.
- **Options**: `buildOptions(answer, seed)` deterministically shuffles a seeded FNV-1a/mulberry32 stream to pick three decoys from the other curated topics and place the answer among four unique choices. The seed is `"<UTC date>|<answer>"`, so the same daily question shows the same options all day.
- **Game UI**: score (correct/answered), current streak, round badge (Daily/Practice · topic n/24), masked excerpt, four lettered option buttons (A–D) with correct/wrong/dimmed states, feedback line with a Wikipedia link, **Next question** (advances to the next topic in list order) and **Skip**. **Re-attest** / `?fresh=1` requests a new attestation for the same topic.
- **Cache**: one attested question per topic slug for 24 hours, keyed with the UTC date; `fresh=1` bypasses the cache.
- **Errors**: `404 unknown_topic`, `404 topic_not_found` (Wikipedia 404 surfaced as `upstream_not_found`), `502` with the attestor error code for other failures, `405` for non-GET, `404 not_found` for unknown endpoints.

## Primus zkTLS

| Endpoint | Purpose |
| --- | --- |
| `GET /api/primus/status` | Attestor scope, configured mode, strict flag, PADO addresses, fallback reason. |
| `GET /api/primus/question?topic=<slug>&fresh=1` | Attested trivia question (omit `topic` or use `daily` for today's). |

**Signed fields** (JSONPath resolves against the Wikipedia summary response): `title` ← `$.title`, `extract` ← `$.extract`, `pageType` ← `$.type`. Condition: `extract != ""`. `additionParams`: `{ app: "quizbeam", purpose: "wiki-trivia", date }` where `date` is the UTC `YYYY-MM-DD`.

**Response shape**: `{ ok, date, topic, topicIndex, topicCount, isDaily, answer, maskedExtract, extractLength, options, sourceUrl, attestation, verification, mode, modeLabel, attestorAddress, fallbackReason, cachedAt }`. `sourceUrl` points at the desktop Wikipedia article; the signed data exposes the unmasked answer so the proof reveals it.

### Attestor modes

| Mode | When | Signer |
| --- | --- | --- |
| `local` | Default — no Primus credentials | Deterministic demo key derived from `keccak256("primus-local-demo-attestor:v1:quizbeam")`; performs the real HTTPS fetch, JSONPath extraction and verification. |
| `primus-network` | `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` set | Real `@primuslabs/zktls-core-sdk`; signed by the PADO attestor address. |

Environment variables read by `createPrimusServiceFromEnv("quizbeam")`:

| Variable | Meaning |
| --- | --- |
| `PRIMUS_APP_ID`, `PRIMUS_APP_SECRET` | Primus Network credentials; both required for network mode. |
| `PRIMUS_STRICT=1` | Disable fallback to the local attestor (network errors become HTTP 502). |
| `PRIMUS_ALGO_MODE` | `wasm` (default), `native` or `auto` for the SDK prover. |
| `PRIMUS_TIMEOUT_MS` | Attestation timeout in milliseconds (SDK default otherwise). |
| `PRIMUS_LOCAL_PRIVATE_KEY` | Optional EVM key for the local demo attestor (hex, with or without `0x`). |

Both modes use the same verification path (`verification.valid`, `signer`, `signerKind`); the top pill and proof panel label the signer as **Local demo attestor** or **Primus Network**.

## Project layout

```
server/
  primus.ts      Primus-format core: local + network attestors, ECDSA signing, verification
  api.ts         /api/primus/* handler (Wikipedia attestation, masking, options, daily rotation, cache)
  serve.ts       production server: dist/ + API on PORT (default 5188)
src/
  lib/primus.ts  typed client + TOPICS list (slugs and display titles) for the UI
  App.tsx        score bar, excerpt, option buttons, reveal feedback, proof panel
  styles.css     violet-night / lime-pink quiz aesthetic
tests/
  api.test.ts    topic/masking/option/daily helper tests + handler tests against a loopback wiki fixture
```

Excerpt source: [Wikipedia REST API](https://en.wikipedia.org/api/rest_v1/) (public, no key required). No client-side persistence.
