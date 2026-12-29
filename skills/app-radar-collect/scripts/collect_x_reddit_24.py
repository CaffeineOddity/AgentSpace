#!/usr/bin/env python3
"""Plan X searches and filter Reddit data for the strict 24-hour hot-discussion monitor."""
import argparse, json, os, sys
sys.dont_write_bytecode = True
from common import add_common, setup_paths, positive_int, positive_float
from social import add_reddit_options, gather_files, fetch_reddit, filter_reddit, plan

def main():
    ap = argparse.ArgumentParser(description="Without input files, print the X and Reddit collection plan. With Reddit files, write filtered hot-discussion candidates.")
    add_common(ap, "x-reddit-24")
    add_reddit_options(ap)
    ap.add_argument("--hours", type=positive_float, default=24.0, help="strict Reddit cutoff, at most 24 hours (default: 24)")
    ap.add_argument("--min-comments", type=positive_int, default=10, help="preferred Reddit comment count (default: 10)")
    ap.add_argument("--max-bytes", type=positive_int, default=10000, help="Reddit output size cap (default: 10000)")
    args = ap.parse_args()
    if args.hours > 24:
        ap.error("x-reddit-24 only allows a window of at most 24 hours")
    if args.print_plan:
        print(json.dumps(plan("hot"), ensure_ascii=False, indent=2))
        return
    files = gather_files(ap, args)
    d, out = setup_paths(ap, args, "x-reddit-24", "reddit_candidates_latest.json", forbidden=files)
    if not files and not args.fetch_reddit:
        p = plan("hot")
        p["dataDir"] = d
        p["redditOutput"] = out
        p["nextStep"] = "Run the X queries through an X connector. Save Reddit JSON to files and rerun this command with those files. No data was written."
        print(json.dumps(p, ensure_ascii=False, indent=2))
        return
    errors = []
    if args.fetch_reddit:
        fetched, errors = fetch_reddit("hot", d)
        files.extend(fetched)
    try:
        result = filter_reddit(files, "hot", out, args.hours, args.reddit_limit, args.min_comments, args.max_bytes, errors)
    except ValueError as e:
        ap.error(str(e))
    print(json.dumps(result, ensure_ascii=False))
    if not result["ok"]:
        sys.exit(2)

if __name__ == "__main__":
    main()
