---
title: Compiler3
emoji: 🎙️
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# frebies Media Worker

The browser talks to this worker directly: `POST /api/session` trades a Clerk sign-in for a short-lived worker token.
Source of truth: the `hf-worker/` folder of the frebies repo (deploy with `python hf-worker/deploy.py`).

Persistent Docker worker handling:
- Text-to-Speech queue & ModelScope Drama 3 GPU synthesis pool
- Video/Audio dubbing pipeline (ffmpeg audio prep, Deepgram Nova-2 STT, 20s VAD voice cloning, NVIDIA Nemotron 3 Ultra translation & semantic chunking, parallel TTS synthesis, timeline mixing)
- 24h private object persistence via Tigris S3

## Container

- Node 22 (`node:22-bookworm-slim`) with Debian's ffmpeg. It runs as uid 1000, the user Hugging Face starts Docker Spaces with, never as root.
- `npm ci --omit=dev` installs the exact versions in `package-lock.json`. `tsx` runs `server.ts` directly; TypeScript and the Node types are dev-only.
- After changing `package.json`, refresh the lockfile with `npm install --package-lock-only` in this folder and commit both files.

## Deploy (from the repo root)

| Command | What it does |
|---|---|
| `python hf-worker/deploy.py` | Uploads the worker and removes files it no longer has |
| `python hf-worker/deploy.py --secrets` | Also sets the Space's secrets and variables from `.env.local` |
| `python hf-worker/deploy.py --secrets --dev-origins` | Same, but also accepts sign-ins from localhost and workers.dev |
| `python hf-worker/deploy.py --dry-run [--secrets]` | Shows what would be uploaded, removed and set; changes nothing |
| `python hf-worker/deploy.py --prune-secrets [--yes]` | Lists Space secrets the script does not set; `--yes` deletes them |
| `python hf-worker/deploy.py --stage DIR` | Writes the exact file set the Space gets into DIR; no network |

The secrets are listed in `SECRETS` in deploy.py. Among them:
- `CLERK_JWT_KEY`: the Clerk instance's public key, so sign-in tokens are checked without a call to Clerk.
- `ADMIN_USER_IDS`: Clerk user ids allowed the admin-only actions.
- `MODELSCOPE_STUDIO_KEY`: sent to the GPU studios as `x-frebies-studio-key`. Each studio holds the same value as `FREBIES_STUDIO_KEY`.

`ALLOWED_ORIGINS` is `https://frebies.in,https://www.frebies.in` unless `--dev-origins` is given.

## Credits (billing)

Every paid run is paid for in credits on the ledger (`ledger/`, a Cloudflare Worker). The code is
`lib/billing/worker-billing.ts`; prices come only from `lib/billing/prices.ts`, fed with what this server
measured itself (decoded image size, decoded or probed audio length, the script's characters), never with
sizes or lengths a browser sent.

| Run | Price | Reserved |
|---|---|---|
| Image Upscaler | `upscaleCost` by mode and output size (input size × scale, after the size-limit clamp) | after the image is measured |
| Vocal Remover | `vocalCost` by the decoded length | after the decode is measured |
| Text to Speech | `ttsCost` by the script's characters, plus the custom-voice extra | after the script and clip are checked |
| Speech to Text | `sttCost` by the length of our own encode | before Deepgram is called |
| Dubbing script (transcribe) | `dubScriptCost` by the decoded length | before Deepgram is called |
| Dubbing translate | free for the lines a paid script step gave this owner in the last day (remembered as hashes of the line text; the part's `tripOffsetSec` and line times never count), plus a small edit of them (15 % of their text, 300 to 2,000 characters); otherwise `dubScriptCost` for the new lines' length, once | before the LLM is called |
| Dubbing | `dubCost` per language, by the longer of the header's and the decoded length; one hold per language (hold id = that dub's id) | before the dubs are queued |
| Line re-voice | `dubRevoiceCost` by the characters it voices: the dub's first 3 re-voices are free up to 1,000 characters, then 1 credit per 500 characters (at least 1) | before the voice server is asked |

How a run is charged: the hold is reserved after the input is measured and before the run enters a queue
or calls anything outside (GPU studio, Deepgram, NVIDIA, OpenRouter). Success captures it; failure, a
timeout, a studio error, deleting a job that has not started, or a job dropped from the queue releases it.
A run its owner deletes after its work began (the image or audio was sent to the GPU, the voice server took
the TTS job, the dub left the queue, a re-voice was asked for) is captured, as the Terms and the Refund
policy say; the switch is `CHARGE_STOPPED_RUNS` in `lib/billing/worker-billing.ts`. Results are not served
while a run saves them: they are withheld (`GenerationStore.withhold`) until the run is done, and a delete
withholds them before anything is awaited, so a delete at the last moment never leaves a result to download.
A result saved while withheld is stored with `pending: true`; the run clears that mark (`reveal`, awaited)
before its credits are captured. A record still pending when the worker starts belongs to a run that never
completed and was never charged: it is deleted then, file and all, and never served or listed (its hold just
runs out). Each language of a dub run is settled when it ends; a language that waited over 12 hours in the
queue gets a fresh hold before it starts (the ledger ends a hold 24 hours after it was made). The script
step, translate and Speech to Text are plain requests: when the browser goes away the outside calls stop at
once and the credits go back (a lost connection can't be told from a Stop). A retry is a new job with a new
hold; a repeated request with the same `Idempotency-Key` gets the first answer back and is charged once.
The per-owner daily fair-use ceilings (`lib/billing/fair-use.ts`, enforced in `lib/security/usage-budget.ts`)
stay on top. Re-voice counts are kept with the dub's edit files (`state.json`), so a restart can't make them
free again; a dub without that file pays for every re-voice. Only a run that holds credits lets its owner
wake that GPU server for the next hour.

Before decoding an upload it can't price yet (Speech to Text, the script step, the Vocal Remover, a dub), the
worker refuses an owner who can't pay the run's smallest price: 402 before the upload is read. It keeps the
ledger's last refusal of an owner for 15 seconds and answers runs needing more than that balance itself,
so accounts with no credits can't drive the ledger's traffic or the decoders. A `no_account` refusal is not
kept, so a run sent right after the site opened the account goes through at once; such an owner gets 3
ledger answers in a row, then one every 15 seconds (the worker answers `no_account` itself in between).

Answers: 402 `{ error, code: "INSUFFICIENT_CREDITS", required, balance, reason }` (`reason: "no_account"`
when the person never opened the site), 403 `ACCOUNT_FROZEN`, 409 `PRICE_CHANGED { required, maxCredits }`
when the run costs more than the `X-Max-Credits` header the page sent (the price it showed; nothing is held
or started; without the header there is no ceiling), 429 `DAILY_LIMIT` with the wait in the message and in
`retryAfterSec`, 503 `BILLING_UNAVAILABLE` ("Paid tools are paused for a moment"; no Retry-After, so the site
shows it at once instead of sending the upload again), 401 for anything that is not a signed-in user. Job
JSON carries `credits: { amount, state }` (`held`, `captured`, `released`, `free`) while this process knows
the run.

| Variable | Meaning |
|---|---|
| `LEDGER_URL`, `LEDGER_HMAC_SECRET` | the ledger's address (https) and its signing secret (32+ characters). Without both every paid POST answers 503 `BILLING_UNAVAILABLE`, and start-up logs one line saying so. Set by `deploy.py --secrets` from `.env.local`. |
| `LEDGER_GATE_TOKEN` | optional; sent as `x-ledger-gate` when the ledger has one |
| `BILLING_HEARTBEAT_MS` | how often active holds are extended (default 240000 = 4 minutes) |
| `BILLING_HOLD_TTL_SEC` | the lease each hold gets on reserve and on every heartbeat (default 900; 30 to 86400) |
| `BILLING_SETTLE_RETRY_MS` | how long a release keeps trying while the ledger is down (default 20 minutes; a capture keeps trying, and its hold stays on the heartbeat, until the hold's 24-hour lifetime is over) |
| `BILLING_DUB_RENEW_AFTER_MS` | a dub that waited this long in the queue gets a fresh hold before it starts (default 12 hours; 1 s to 20 h, for tests) |
| `BILLING_DISABLED=1` | runs paid tools without charging, for local runs only; ignored (and logged) with `NODE_ENV=production` |

Heartbeat: one timer for the whole process (unref'd) sends `extend` for every active hold, 100 ids per call,
with the lease above. A hold the ledger reports as closed leaves the list with a `billing_hold_closed` log
line; the run goes on, its result is still delivered, and its capture is still sent (a hold whose lease just
ran out is reported `expired` before the ledger's cron closes it, and until then the capture lands).

When things fail:
- Ledger down when a run is asked for: 503, and nothing runs (the client also sends a best-effort release
  for a reserve whose answer was lost; never after a 429, which reserved nothing and is not retried).
- Ledger down when a run ends: a release is retried in the background for about 20 minutes; a capture until
  the hold's lifetime is over, its hold extended meanwhile. A capture that never lands leaves the user
  uncharged: the hold's lease runs out and the ledger's cron gives the credits back (`billing_capture_lost`
  in the log, with the hold id). The result is delivered anyway.
- Worker killed or restarted mid-run: nothing extends the hold any more, so it expires after its lease
  (15 minutes by default) and the ledger's cron (every 2 minutes) gives the credits back. A result the run
  was saving is deleted at start-up (see `pending` above), so nothing of it is served.
- Worker restarted while a dub waits in the queue (never started): the dub is picked up again at start-up,
  in its place in line, and takes over the hold it had (`onAdopt`: extended at once and kept on the heartbeat
  while it waits; tried again when it starts if the ledger could not be asked). When that hold ran out while
  the worker was away (the credits went back then), the dub reserves anew under `<dub id>.r<n>` when it
  starts; without credits it fails with the 402 and nothing is charged. Deleted before it starts, its hold
  is released at once. A dub that had started is marked failed ("Interrupted by server restart") and its
  hold runs out.
- A hold id the ledger already knows (`HOLD_CLOSED`, `HOLD_CONFLICT`) on a new run: 500 with an error id,
  and the run never starts.

Log events: `billing_held`, `billing_captured` (`reason=stopped` for a run deleted after its work began),
`billing_released`, `billing_capture_lost`, `billing_hold_closed`, `billing_capture_retry`,
`billing_release_retry`, `billing_reserve_unavailable`, `billing_reserve_conflict`, `billing_heartbeat_failed`,
`billing_precheck_skipped`, `billing_resumed` / `billing_resume_gone` / `billing_resume_unavailable` (a dub
picked up after a restart took its hold over / found it gone / could not ask the ledger).

For a local run without a ledger, set `BILLING_DISABLED=1`. To test against a real ledger locally, run
`npx wrangler dev --local` in `ledger/` and point `LEDGER_URL` at it (`http://127.0.0.1:<port>` is accepted).
Outside production, `DEEPGRAM_API_URL`, `NVIDIA_CHAT_URL` and `OPENROUTER_CHAT_URL` may point Deepgram and
the dubbing LLMs at a fake server on 127.0.0.1 (`lib/security/dev-endpoints.ts`); production always uses
the real hosts.

## Voice consent

A run that copies someone's voice needs the person's word that they have the right to use it
(`lib/security/voice-consent.ts`). Without it the answer is 400 `{ error, code: "VOICE_CONSENT_REQUIRED" }`,
before any credits are held, anything is stored or anything outside is called.

| Request | Copies a voice when | Consent |
|---|---|---|
| `POST /api/audio/tts/jobs` (JSON) | `customVoice` has audio | `voiceConsent: true` in the body |
| `POST /api/audio/tts/jobs/:id` (retry) | the first run had a voice clip | kept from the first run; a body that sends a `customVoice` must carry `voiceConsent: true`, and so must a retry of a clip saved before consent was asked |
| `POST /api/video/dub/jobs` (multipart, JSON in `payload`; or JSON) | `voiceMode` is `"clone"` (also when it is left out), a `customVoice`, or a `speakerVoices` entry whose `source` is `"auto"` (from the video) or `"custom"` (a sample) | `payload.voiceConsent: true` |
| `POST /api/video/dub/jobs/:id/lines` (re-voice) | reuses the dub's voices | none needed |

The record kept is the consent time alone, `voiceConsentAt` (ISO 8601): in the job's saved state, in its
stored result's meta, and in the meta of its credit hold. Nothing else about the person. A dub without
consent clones nobody, not even a speaker its cast leaves out: a studio voice of the cast stands in. The
dub script step (`/api/video/dub/transcribe`) cuts a reference sample of the speaker from the person's own
upload and returns it to them; it voices nothing, so it needs no consent (the dub that uses the sample does).

## AI label in files

Every file Text to Speech and Video Dubbing make (TTS MP3/WAV, the dubbed audio, a re-voiced dub) says
`AI-generated speech made with frebies.in` in its metadata, as its comment and its description
(`lib/media/ai-label.ts`). MP3: ID3v2 COMM and TXXX `description`; WAV: RIFF INFO ICMT and the BWF `bext`
description (ffprobe shows that one as the comment too). The tags are written by the ffmpeg command that
writes the file anyway; a WAV no encode touches is remuxed with its sound copied, so its length, rate and
channels stay as made. The site writes the same text into the files it makes in the browser (the dub's
MP4). Upscales, separated stems and transcripts are edits, not synthetic speech: no label.

## Saved dub state

A dub that is not finished is saved in `frebies-dub-cache/jobs/<id>.json` (a finished one lives in
storage). Voice audio is never written into it: no sample bytes and no data URLs. A dub still waiting in
the queue keeps its voice samples as files of its run (`voices/<run id>/<sha256>.wav`, deleted with the
run's uploaded audio) and only their names in the JSON, with its audio file's place and its hold
(`heldCredits`), which is what picking it up after a restart needs. A dub that has started keeps none of
them.

## Typecheck or run it locally

```
python hf-worker/deploy.py --stage ../worker-stage
cd ../worker-stage
npm ci
npm run typecheck
node --env-file=<path-to>/.env.local ./node_modules/tsx/dist/cli.mjs server.ts
```

A local run uses whatever `.env.local` holds, including the live storage bucket and GPU studios. For a plain start-up check, pass an env file with only `WORKER_SECRET` and `PORT`.

Give a local run its own `WORKER_SECRET` (64 random hex characters, for example from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), never the Space's. The worker refuses to start with a value that was once published. Outside production it listens on 127.0.0.1 only; set `HOST=0.0.0.0` to reach it from other machines.

`docker build .` in the stage folder builds the image the Space builds. `.dockerignore` keeps the local `node_modules` out of it.
