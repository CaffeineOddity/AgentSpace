#!/usr/bin/env python3
"""Shared path and argument helpers."""
import argparse, os

SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def expand(p):
    return os.path.abspath(os.path.expanduser(p))

def positive_int(v):
    try:
        n = int(v)
    except ValueError:
        raise argparse.ArgumentTypeError("must be a positive integer")
    if n <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return n

def positive_float(v):
    try:
        n = float(v)
    except ValueError:
        raise argparse.ArgumentTypeError("must be a positive number")
    if not (0 < n < float("inf")):
        raise argparse.ArgumentTypeError("must be a positive finite number")
    return n

def inside_skill(p):
    p = os.path.realpath(p)
    root = os.path.realpath(SKILL_DIR)
    return p == root or p.startswith(root + os.sep)

def setup_paths(ap, args, task, default_name="candidates_latest.json", forbidden=()):
    d = expand(args.data_dir or os.path.join(os.getcwd(), "data", task))
    out = expand(args.output) if args.output else os.path.join(d, default_name)
    for p in (d, out):
        if inside_skill(p):
            ap.error("data and output must be outside the skill directory; use --data-dir or --output")
    protected = [os.path.join(d, n) for n in ("snapshot_latest.json", "appstore_reviews_cache.json")]
    protected += list(forbidden)
    if getattr(args, "prev", None):
        protected.append(args.prev)
    base = os.path.basename(out)
    if base.startswith("snapshot_") and base.endswith(".json"):
        ap.error("--output cannot overwrite a snapshot")
    for p in protected:
        if os.path.realpath(out) == os.path.realpath(expand(p)):
            ap.error("--output conflicts with input or snapshot/cache file: " + str(p))
    return d, out

def add_common(ap, task):
    ap.add_argument("--data-dir", "--dir", dest="data_dir",
                    help=f"data directory (default: ./data/{task} under the current working directory)")
    ap.add_argument("--output", help="candidate JSON output path")

def ensure_parent(p):
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
