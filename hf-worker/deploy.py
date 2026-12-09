"""Deploys the media worker to its Hugging Face Space.

    python hf-worker/deploy.py                # upload the worker (removes files the worker no longer has)
    python hf-worker/deploy.py --secrets      # also set the Space's secrets from .env.local
    python hf-worker/deploy.py --dry-run      # list what would be uploaded and removed

The Space gets: hf-worker/{Dockerfile,README.md,package.json,tsconfig.json,.gitignore,server.ts} at its root,
every repo file server.ts imports (followed through `@/` and relative imports), the voice samples, and the
worker-only copies under hf-worker/overrides/ (they replace the repo file of the same path).
"""

import argparse
import os
import re
import secrets
import sys
import time

from huggingface_hub import CommitOperationAdd, CommitOperationDelete, HfApi

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER = os.path.join(REPO, "hf-worker")
SPACE = "helo-ayush/Compiler3"
ROOT_FILES = ["Dockerfile", "README.md", "package.json", "tsconfig.json", ".gitignore", "server.ts"]
DATA_DIRS = ["lib/audio/voices"]
KEEP_ON_SPACE = {".gitattributes"}

# .env.local name -> Space secret name. Values never leave this script except to the Space.
SECRETS = {
    "CLERK_SECRET_KEY": "CLERK_SECRET_KEY",
    "DEEPGRAM_API_KEY": "DEEPGRAM_API_KEY",
    "NVIDIA_API_KEY": "NVIDIA_API_KEY",
    "OPENROUTER_API_KEY": "OPENROUTER_API_KEY",
    "MODELSCOPE_API_TOKEN": "MODELSCOPE_API_TOKEN",
    "MODELSCOPE_OPENAPI_ENDPOINT": "MODELSCOPE_OPENAPI_ENDPOINT",
    "MODELSCOPE_TTS_STUDIOS": "MODELSCOPE_TTS_STUDIOS",
    "MODELSCOPE_TTS_URLS": "MODELSCOPE_TTS_URLS",
    "MODELSCOPE_MAX_CONCURRENT_PER_STUDIO": "MODELSCOPE_MAX_CONCURRENT_PER_STUDIO",
    "MODELSCOPE_WAKE_ALL_ON_VISIT": "MODELSCOPE_WAKE_ALL_ON_VISIT",
    "GENERATION_TTL_HOURS": "GENERATION_TTL_HOURS",
    "GENERATION_MAX_STORAGE_MB": "GENERATION_MAX_STORAGE_MB",
    "GENERATION_OWNER_MAX_STORAGE_MB": "GENERATION_OWNER_MAX_STORAGE_MB",
    # Its own signing secret, made once and kept in .env.local (see read_env).
    "COMPILER3_WORKER_SECRET": "WORKER_SECRET",
    # Storage: set any of these in .env.local and they go to the Space too.
    # The S3_* set is the Tigris bucket (endpoint t3.storage.dev); the storage code reads it first.
    "S3_ENDPOINT": "S3_ENDPOINT",
    "S3_REGION": "S3_REGION",
    "S3_BUCKET_NAME": "S3_BUCKET_NAME",
    "S3_ACCESS_KEY_ID": "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY": "S3_SECRET_ACCESS_KEY",
    "TIGRIS_ACCESS_KEY_ID": "TIGRIS_ACCESS_KEY_ID",
    "TIGRIS_SECRET_ACCESS_KEY": "TIGRIS_SECRET_ACCESS_KEY",
    "TIGRIS_BUCKET_NAME": "TIGRIS_BUCKET_NAME",
    "TIGRIS_ENDPOINT": "TIGRIS_ENDPOINT",
    "R2_ENDPOINT": "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID": "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY": "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME": "R2_BUCKET_NAME",
}
VARIABLES = {
    "PUBLIC_URL": "https://helo-ayush-compiler3.hf.space",
    # Sites whose Clerk sign-ins this worker accepts (add a custom domain here when there is one).
    "ALLOWED_ORIGINS": "https://frebies.in,https://www.frebies.in,https://frebies.frebies.workers.dev,http://localhost:3000,http://localhost:8787,http://127.0.0.1:8787",
}

IMPORT_RE = re.compile(r"""(?:from|import)\s*\(?\s*["']([^"']+)["']""")


def read_env():
    path = os.path.join(REPO, ".env.local")
    env = {}
    for line in open(path, encoding="utf-8"):
        m = re.match(r"\s*([A-Za-z0-9_]+)\s*=\s*(.*)$", line)
        if m:
            env[m.group(1)] = m.group(2).strip().strip('"')
    if not env.get("COMPILER3_WORKER_SECRET"):
        value = secrets.token_urlsafe(48)
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"\n# Signing secret of the Compiler3 worker (made by hf-worker/deploy.py)\nCOMPILER3_WORKER_SECRET={value}\n")
        env["COMPILER3_WORKER_SECRET"] = value
    return env


def resolve(spec, from_file):
    if spec.startswith("@/"):
        base = os.path.join(REPO, spec[2:])
    elif spec.startswith("."):
        base = os.path.normpath(os.path.join(os.path.dirname(from_file), spec))
    else:
        return None
    for cand in (base + ".ts", base + ".tsx", os.path.join(base, "index.ts"), base):
        if os.path.isfile(cand):
            return cand
    return None


def collect():
    """Space path -> local file."""
    files = {name: os.path.join(WORKER, name) for name in ROOT_FILES}
    overrides = {}
    for root, _, names in os.walk(os.path.join(WORKER, "overrides")):
        for n in names:
            local = os.path.join(root, n)
            overrides[os.path.relpath(local, os.path.join(WORKER, "overrides")).replace("\\", "/")] = local
    todo = [os.path.join(WORKER, "server.ts")]
    seen = set()
    while todo:
        cur = todo.pop()
        if cur in seen:
            continue
        seen.add(cur)
        for spec in IMPORT_RE.findall(open(cur, encoding="utf-8").read()):
            target = resolve(spec, cur)
            if not target or not target.startswith(REPO):
                continue
            rel = os.path.relpath(target, REPO).replace("\\", "/")
            if rel.startswith("hf-worker/"):
                continue
            local = overrides.get(rel, target)
            files[rel] = local
            todo.append(local if local != target else target)
    for d in DATA_DIRS:
        for n in sorted(os.listdir(os.path.join(REPO, d))):
            files[f"{d}/{n}"] = os.path.join(REPO, d, n)
    for rel, local in overrides.items():
        files.setdefault(rel, local)
    return files


def body(local):
    data = open(local, "rb").read()
    return data if local.endswith((".wav", ".mp3", ".png")) else data.replace(b"\r\n", b"\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--space", default=SPACE)
    ap.add_argument("--secrets", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("-m", "--message", default="Deploy frebies media worker")
    args = ap.parse_args()

    env = read_env()
    api = HfApi(token=env["HF_TOKEN"])
    files = collect()
    on_space = set(api.list_repo_files(args.space, repo_type="space"))
    stale = sorted(f for f in on_space if f not in files and f not in KEEP_ON_SPACE)
    print(f"{len(files)} files to upload, {len(stale)} to remove from {args.space}")
    if args.dry_run:
        for f in sorted(files):
            print("  +", f)
        for f in stale:
            print("  -", f)
        return

    if args.secrets:
        for local_name, space_name in SECRETS.items():
            value = env.get(local_name, "")
            if value:
                api.add_space_secret(args.space, space_name, value)
        for name, value in VARIABLES.items():
            api.add_space_variable(args.space, name, value)
        print("secrets set:", ", ".join(sorted(s for l, s in SECRETS.items() if env.get(l))))

    ops = [CommitOperationAdd(path_in_repo=p, path_or_fileobj=body(l)) for p, l in sorted(files.items())]
    ops += [CommitOperationDelete(path_in_repo=p) for p in stale]
    info = api.create_commit(args.space, operations=ops, repo_type="space", commit_message=args.message)
    sha = info.oid
    print("uploaded", sha)

    time.sleep(20)
    stage = ""
    for _ in range(120):
        rt = api.get_space_runtime(args.space)
        stage = rt.stage
        raw = getattr(rt, "raw", {}) or {}
        if stage == "RUNNING" and raw.get("sha", sha) == sha:
            print("RUNNING at", sha)
            return
        if "ERROR" in stage:
            print("stage", stage, raw.get("errorMessage"))
            sys.exit(1)
        time.sleep(10)
    print("still not running; last stage", stage)
    sys.exit(1)


if __name__ == "__main__":
    main()
