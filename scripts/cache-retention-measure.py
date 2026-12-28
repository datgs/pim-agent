#!/usr/bin/env python3
"""Measure cold-turn rate after idle gaps — before/after PI_CACHE_RETENTION=long.

Usage: python3 scripts/cache-retention-measure.py [--since YYYY-MM-DD]

A "cold turn" = assistant turn with cacheRead < 5% of total input while
total input > 20k tokens. An "idle-gap cold turn" = cold turn preceded by
a gap of IDLE_MIN..LONG_MAX minutes since the previous turn (longer gaps
are session resumes, where eviction is expected regardless of retention).
"""
import json, glob, os, sys
from datetime import datetime

IDLE_MIN_MINUTES = 10   # below this, eviction shouldn't happen even with short retention
RESUME_MINUTES = 240    # above this it's a resume, not an in-session idle gap

def parse_ts(s):
    return datetime.fromisoformat(s.replace('Z', '+00:00'))

def scan(since=None):
    files = sorted(glob.glob(os.path.expanduser('~/.pi/agent/sessions/*/2026-*.jsonl')))
    rows = []
    for f in files:
        day = os.path.basename(f)[:10]
        if since and day < since:
            continue
        turns = []
        with open(f) as fh:
            for line in fh:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get('type') != 'message':
                    continue
                m = d.get('message', {})
                if m.get('role') != 'assistant':
                    continue
                u = m.get('usage') or {}
                if u.get('cacheRead') is None:
                    continue
                ts = e_ts = d.get('timestamp')
                turns.append({
                    'ts': parse_ts(ts) if ts else None,
                    'cr': u.get('cacheRead', 0) or 0,
                    'inp': u.get('input', 0) or 0,
                })
        for i in range(1, len(turns)):
            cur, prev = turns[i], turns[i-1]
            if not cur['ts'] or not prev['ts']:
                continue
            gap_min = (cur['ts'] - prev['ts']).total_seconds() / 60
            if IDLE_MIN_MINUTES <= gap_min <= RESUME_MINUTES:
                total = cur['cr'] + cur['inp']
                if total > 20000:
                    rows.append({
                        'file': os.path.basename(f)[:16],
                        'gap': round(gap_min),
                        'cold': cur['cr'] < total * 0.05,
                        'fresh_kb': cur['inp'] // 1000,
                        'day': day,
                    })
    return rows

def report(rows, label):
    if not rows:
        print(f"{label}: no idle-gap turns found")
        return
    cold = [r for r in rows if r['cold']]
    print(f"{label}: {len(rows)} idle-gap turns (10min-4h), {len(cold)} cold ({100*len(cold)/len(rows):.0f}%)")
    if cold:
        waste = sum(r['fresh_kb'] for r in cold)
        print(f"  re-prefilled volume in cold turns: ~{waste}k tokens")
    gaps_cold = [r['gap'] for r in cold]
    gaps_warm = [r['gap'] for r in rows if not r['cold']]
    if gaps_cold:
        print(f"  cold gaps: min {min(gaps_cold)}min, median {sorted(gaps_cold)[len(gaps_cold)//2]}min")
    if gaps_warm:
        print(f"  warm gaps: min {min(gaps_warm)}min, median {sorted(gaps_warm)[len(gaps_warm)//2]}min")

if __name__ == '__main__':
    since = None
    if '--since' in sys.argv:
        since = sys.argv[sys.argv.index('--since') + 1]
    rows = scan(since)
    report(rows, f"window since {since or 'beginning'}")
    print("\nsample rows (newest 8):")
    for r in rows[-8:]:
        print(f"  {r['day']} gap={r['gap']}min cold={r['cold']} fresh={r['fresh_kb']}k")
