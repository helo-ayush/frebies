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
