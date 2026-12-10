"""Deploys the media worker to its Hugging Face Space.

    python hf-worker/deploy.py                         # upload the worker (removes files the worker no longer has)
    python hf-worker/deploy.py --secrets               # also set the Space's secrets and variables from .env.local
    python hf-worker/deploy.py --secrets --dev-origins # ... and accept sign-ins from localhost and workers.dev too
    python hf-worker/deploy.py --dry-run               # show what would be uploaded, removed and set; changes nothing
    python hf-worker/deploy.py --prune-secrets         # list Space secrets this script does not set
    python hf-worker/deploy.py --prune-secrets --yes   # ... and delete them
    python hf-worker/deploy.py --stage DIR             # write the Space's file set into DIR (local typecheck or run)

The Space gets: hf-worker/{Dockerfile,.dockerignore,README.md,package.json,package-lock.json,tsconfig.json,.gitignore,
server.ts} at its root, every repo file server.ts imports (followed through `@/` and relative imports), the voice samples, and
the worker-only copies under hf-worker/overrides/ (they replace the repo file of the same path).
"""

import argparse
import json
import os
import re
import secrets
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKER = os.path.join(REPO, "hf-worker")
SPACE = "helo-ayush/Compiler3"
ROOT_FILES = ["Dockerfile", ".dockerignore", "README.md", "package.json", "package-lock.json", "tsconfig.json", ".gitignore",
              "server.ts"]
DATA_DIRS = ["lib/audio/voices"]
# The credit code every paid run depends on (found by the import trace; lib/billing also holds browser-only
# files, which stay out). Deploying or staging stops if one of these is missing from the file set.
REQUIRED_FILES = ["lib/billing/worker-billing.ts", "lib/billing/ledger-client.ts", "lib/billing/prices.ts"]
KEEP_ON_SPACE = {".gitattributes"}

# .env.local name -> Space secret name. Only what the worker reads. Values never leave this script except to the Space.
SECRETS = {
    "CLERK_SECRET_KEY": "CLERK_SECRET_KEY",
    # Public key of the Clerk instance: sign-in tokens are checked without a call to Clerk.
    "CLERK_JWT_KEY": "CLERK_JWT_KEY",
    # Clerk user ids allowed the admin-only actions (forced GPU redeploys, studio diagnostics).
    "ADMIN_USER_IDS": "ADMIN_USER_IDS",
    "DEEPGRAM_API_KEY": "DEEPGRAM_API_KEY",
    "NVIDIA_API_KEY": "NVIDIA_API_KEY",
    "OPENROUTER_API_KEY": "OPENROUTER_API_KEY",
    "MODELSCOPE_API_TOKEN": "MODELSCOPE_API_TOKEN",
    # Sent to our GPU studios as x-frebies-studio-key; each studio holds the same value as FREBIES_STUDIO_KEY.
    "MODELSCOPE_STUDIO_KEY": "MODELSCOPE_STUDIO_KEY",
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
    # Storage: the S3_* set is the Tigris bucket (endpoint t3.storage.dev); the storage code reads it first.
    # TIGRIS_* is the same bucket under the names Tigris hands out. Both are sent only when set in .env.local.
    "S3_ENDPOINT": "S3_ENDPOINT",
    "S3_REGION": "S3_REGION",
    "S3_BUCKET_NAME": "S3_BUCKET_NAME",
    "S3_ACCESS_KEY_ID": "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY": "S3_SECRET_ACCESS_KEY",
    "TIGRIS_ACCESS_KEY_ID": "TIGRIS_ACCESS_KEY_ID",
    "TIGRIS_SECRET_ACCESS_KEY": "TIGRIS_SECRET_ACCESS_KEY",
    "TIGRIS_BUCKET_NAME": "TIGRIS_BUCKET_NAME",
    "TIGRIS_ENDPOINT": "TIGRIS_ENDPOINT",
    # Credit ledger (ledger/ Worker): without LEDGER_URL and LEDGER_HMAC_SECRET every paid run answers 503.
    # LEDGER_GATE_TOKEN only when the ledger sets one. Sent only when set in .env.local, like the others.
    "LEDGER_URL": "LEDGER_URL",
    "LEDGER_HMAC_SECRET": "LEDGER_HMAC_SECRET",
    "LEDGER_GATE_TOKEN": "LEDGER_GATE_TOKEN",
}
PUBLIC_URL = "https://helo-ayush-compiler3.hf.space"
# Sites whose Clerk sign-ins this worker accepts (add a custom domain here when there is one).
PROD_ORIGINS = ["https://frebies.in", "https://www.frebies.in"]
# Only with --dev-origins: the workers.dev copy of the site and local dev servers.
DEV_ORIGINS = [
    "https://frebies.frebies.workers.dev",
    "http://localhost:3000",
    "http://localhost:8787",
    "http://127.0.0.1:8787",
]
NODE_BUILTINS = {
    "assert", "async_hooks", "buffer", "child_process", "crypto", "dns", "events", "fs", "http", "https", "net",
    "os", "path", "perf_hooks", "process", "querystring", "readline", "stream", "string_decoder", "timers", "tls",
    "url", "util", "vm", "worker_threads", "zlib",
}

IMPORT_RE = re.compile(r"""(?:(?<![\w.$])from\s*|(?<![\w.$])import\s*\(?\s*)["']([^"']+)["']""")


def variables(dev_origins):
    origins = PROD_ORIGINS + (DEV_ORIGINS if dev_origins else [])
    return {"PUBLIC_URL": PUBLIC_URL, "ALLOWED_ORIGINS": ",".join(origins)}


def env_value(raw):
    value = raw.strip()
    if len(value) >= 2 and value[0] == value[-1] == '"':
        # Like dotenv and `node --env-file`: \n inside double quotes is a newline (CLERK_JWT_KEY is a PEM).
        return value[1:-1].replace("\\n", "\n")
    return value.strip('"')


def read_env(create_secret):
    """Reads .env.local. Writes to it only to add a missing COMPILER3_WORKER_SECRET, and only when create_secret."""
    path = os.path.join(REPO, ".env.local")
    env = {}
    for line in open(path, encoding="utf-8"):
        m = re.match(r"\s*([A-Za-z0-9_]+)\s*=\s*(.*)$", line)
        if m:
            env[m.group(1)] = env_value(m.group(2))
    if not env.get("COMPILER3_WORKER_SECRET"):
        if not create_secret:
            print("COMPILER3_WORKER_SECRET is missing; a real run would add a new one to .env.local")
            return env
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
    """Space path -> local file, plus the npm packages those files import."""
    files = {name: os.path.join(WORKER, name) for name in ROOT_FILES}
    packages = set()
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
        text = open(cur, encoding="utf-8").read()
        for spec in IMPORT_RE.findall(text):
            target = resolve(spec, cur)
            if not target:
                if not spec.startswith(("@/", ".", "node:")):
                    parts = spec.split("/")
                    packages.add("/".join(parts[:2]) if spec.startswith("@") else parts[0])
                continue
            if not target.startswith(REPO):
                continue
            rel = os.path.relpath(target, REPO).replace("\\", "/")
            if rel.startswith("hf-worker/"):
                continue
            local = overrides.get(rel, target)
            files[rel] = local
            todo.append(local)
    for d in DATA_DIRS:
        for n in sorted(os.listdir(os.path.join(REPO, d))):
            files[f"{d}/{n}"] = os.path.join(REPO, d, n)
    for rel, local in overrides.items():
        files.setdefault(rel, local)
    missing = [f for f in REQUIRED_FILES if f not in files]
    if missing:
        sys.exit("the worker's file set lacks the credit code: " + ", ".join(missing))
    return files, packages


def missing_packages(packages):
    """Imported packages that `npm ci --omit=dev` in the Dockerfile would not install."""
    deps = json.load(open(os.path.join(WORKER, "package.json"), encoding="utf-8")).get("dependencies", {})
    return sorted(p for p in packages if p not in deps and p not in NODE_BUILTINS)


def body(local):
    data = open(local, "rb").read()
    return data if local.endswith((".wav", ".mp3", ".png")) else data.replace(b"\r\n", b"\n")


def inside(child, parent):
    try:
        return os.path.commonpath([child, parent]) == parent
    except ValueError:  # different drives
        return False


def stage(files, dest):
    """Writes exactly the Space's file set into dest. node_modules/ in dest is kept so `npm ci` need not rerun."""
    dest = os.path.abspath(dest)
    if inside(dest, REPO) or inside(REPO, dest):
        sys.exit("--stage DIR must be outside the repo")
    if os.path.isdir(dest) and os.listdir(dest):
        if not all(os.path.isfile(os.path.join(dest, n)) for n in ("server.ts", "Dockerfile")):
            sys.exit(f"{dest} is not empty and is not an earlier stage; pick an empty or new folder")
    os.makedirs(dest, exist_ok=True)
    removed = 0
    for root, dirs, names in os.walk(dest, topdown=True):
        if root == dest:
            dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]
        for n in names:
            rel = os.path.relpath(os.path.join(root, n), dest).replace("\\", "/")
            if rel not in files:
                os.remove(os.path.join(root, n))
                removed += 1
    for root, dirs, _ in os.walk(dest, topdown=False):
        rel = os.path.relpath(root, dest).replace("\\", "/")
        if root != dest and not rel.startswith(("node_modules", ".git")) and not os.listdir(root):
            os.rmdir(root)
    for rel, local in sorted(files.items()):
        out = os.path.join(dest, *rel.split("/"))
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "wb") as f:
            f.write(body(local))
    print(f"staged {len(files)} files in {dest} ({removed} stale files removed)")
    print(f"next: cd \"{dest}\" && npm ci && npm run typecheck")


def prune(api, space, yes):
    managed = set(SECRETS.values())
    on_space = sorted(api.get_space_secrets(space).keys())
    extra = [k for k in on_space if k not in managed]
    print(f"{space} has {len(on_space)} secrets; {len(extra)} are not set by this script:")
    for k in extra:
        print("  -", k)
    unmanaged_vars = sorted(k for k in api.get_space_variables(space) if k not in variables(False))
    if unmanaged_vars:
        print("variables this script does not set (left alone):", ", ".join(unmanaged_vars))
    if not extra:
        return
    if not yes:
        print("Nothing deleted. Run again with --yes to delete them.")
        return
    for k in extra:
        api.delete_space_secret(space, k)
    print("deleted:", ", ".join(extra), "(the Space restarts with its new secrets)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--space", default=SPACE)
    ap.add_argument("--secrets", action="store_true", help="also set the Space's secrets and variables")
    ap.add_argument("--dev-origins", action="store_true", help="with --secrets: also accept sign-ins from localhost and workers.dev")
    ap.add_argument("--dry-run", action="store_true", help="show what would happen; change nothing")
    ap.add_argument("--prune-secrets", action="store_true", help="list Space secrets this script does not set")
    ap.add_argument("--yes", action="store_true", help="with --prune-secrets: delete them")
    ap.add_argument("--stage", metavar="DIR", help="write the Space's file set into DIR and stop (no network)")
    ap.add_argument("-m", "--message", default="Deploy frebies media worker")
    args = ap.parse_args()
    if args.yes and not args.prune_secrets:
        ap.error("--yes only goes with --prune-secrets")
    if args.dev_origins and not args.secrets:
        print("note: --dev-origins only matters with --secrets (ALLOWED_ORIGINS is set with the secrets)")

    files, packages = collect()
    print("credit code included:", ", ".join(sorted(f for f in files if f.startswith("lib/billing/"))))
    missing = missing_packages(packages)
    if missing:
        print("WARNING: the worker imports packages that are not in hf-worker/package.json dependencies:", ", ".join(missing))

    if args.stage:
        stage(files, args.stage)
        return

    real_run = not (args.dry_run or args.prune_secrets)
    env = read_env(create_secret=real_run)
    from huggingface_hub import CommitOperationAdd, CommitOperationDelete, HfApi

    api = HfApi(token=env["HF_TOKEN"])
    if args.prune_secrets:
        prune(api, args.space, args.yes)
        return

    on_space = set(api.list_repo_files(args.space, repo_type="space"))
    stale = sorted(f for f in on_space if f not in files and f not in KEEP_ON_SPACE)
    to_set = sorted(s for l, s in SECRETS.items() if env.get(l))
    not_set = sorted(s for l, s in SECRETS.items() if not env.get(l))
    print(f"{len(files)} files to upload, {len(stale)} to remove from {args.space}")
    if args.dry_run:
        for f in sorted(files):
            print("  +", f)
        for f in stale:
            print("  -", f)
        if args.secrets:
            print("secrets that would be set:", ", ".join(to_set))
            print("not in .env.local (left as they are on the Space):", ", ".join(not_set) or "none")
            for name, value in variables(args.dev_origins).items():
                print(f"variable {name} = {value}")
        return
    if missing:
        sys.exit("not deploying: add those packages to hf-worker/package.json (and its lockfile) first")

    if args.secrets:
        for local_name, space_name in SECRETS.items():
            value = env.get(local_name, "")
            if value:
                api.add_space_secret(args.space, space_name, value)
        for name, value in variables(args.dev_origins).items():
            api.add_space_variable(args.space, name, value)
        print("secrets set:", ", ".join(to_set))
        if not_set:
            print("not in .env.local (left as they are on the Space):", ", ".join(not_set))
        print("ALLOWED_ORIGINS =", variables(args.dev_origins)["ALLOWED_ORIGINS"])
        print("run with --prune-secrets to see Space secrets the worker no longer reads")

    ops = [CommitOperationAdd(path_in_repo=p, path_or_fileobj=body(l)) for p, l in sorted(files.items())]
    ops += [CommitOperationDelete(path_in_repo=p) for p in stale]
    info = api.create_commit(args.space, operations=ops, repo_type="space", commit_message=args.message)
    sha = info.oid
    print("uploaded", sha)

    time.sleep(20)
    stage_name = ""
    for _ in range(120):
        rt = api.get_space_runtime(args.space)
        stage_name = rt.stage
        raw = getattr(rt, "raw", {}) or {}
        if stage_name == "RUNNING" and raw.get("sha", sha) == sha:
            print("RUNNING at", sha)
            return
        if "ERROR" in stage_name:
            print("stage", stage_name, raw.get("errorMessage"))
            sys.exit(1)
        time.sleep(10)
    print("still not running; last stage", stage_name)
    sys.exit(1)


if __name__ == "__main__":
    main()
