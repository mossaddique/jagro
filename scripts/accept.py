#!/usr/bin/env python3
"""Acceptance checks for Jagro, the site visit copilot. Owner-maintained: build agents
must not edit this file, fixtures/ or fixtures/expected/.

It drives the product through its command line on a made-up visit with known answers.
Usage: python3 scripts/accept.py [--cli "node packages/cli/dist/index.js"]

Contract with the product (docs/PRODUCT_SPEC.md, "Command line"):
  <cli> fill --visit <dir> --offline --out <file>
      Writes {"items": {id: {value, status, evidence, confidence}}, "flags": [...], "usage": {...}}
  <cli> correct --in <file> --item <id> --value <json> --out <file>
      Applies a human correction and writes the updated checklist.
"""
import argparse, json, pathlib, shlex, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATUSES = {"filled", "missing", "conflict", "needs human"}
results = []


def record(name, ok, detail=""):
    """Store one check result and print it."""
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + (("  | " + str(detail)[:240]) if detail and not ok else ""))


def run(cli, args, timeout=300):
    """Run the product command line and return (exit code, stdout, stderr)."""
    try:
        p = subprocess.run(shlex.split(cli) + args, cwd=ROOT, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, "", str(e)


def load(path):
    """Read a JSON file, or return None."""
    try:
        return json.loads(pathlib.Path(path).read_text())
    except (OSError, ValueError):
        return None


def as_list(v):
    """Normalise a value to a list of lower-case strings."""
    if v is None:
        return []
    if not isinstance(v, list):
        v = [v]
    return [str(x).strip().lower() for x in v]


def evidence_ok(ev, visit, transcript_lines):
    """An evidence entry must point at something that exists."""
    if not isinstance(ev, dict):
        return False
    t, ref = ev.get("type"), str(ev.get("ref", ""))
    if t == "photo":
        return (visit / "photos" / (pathlib.Path(ref).stem + ".observations.json")).exists()
    if t == "transcript":
        quote = str(ev.get("quote", "")).strip().lower()
        return bool(quote) and any(quote in line.lower() for line in transcript_lines)
    return t == "human"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cli", default="node packages/cli/src/index.ts")
    a = ap.parse_args()
    exp = load(ROOT / "fixtures" / "expected" / "v01.json")
    visit = ROOT / exp["visit"]
    transcript_lines = [seg["text"] for seg in load(visit / "transcript.json")["segments"]]

    with tempfile.TemporaryDirectory() as tmp:
        out = pathlib.Path(tmp) / "filled.json"
        code, so, se = run(a.cli, ["fill", "--visit", exp["visit"], "--offline", "--out", str(out)])
        data = load(out)
        record("fill: writes a filled checklist", code == 0 and isinstance(data, dict) and isinstance(data.get("items"), dict), se or so)
        if not (isinstance(data, dict) and isinstance(data.get("items"), dict)):
            data = {"items": {}, "flags": []}
        items, flags = data["items"], data.get("flags", [])

        shown = [k for k in exp.get("hidden_must_be_absent", []) if k in items]
        record("fill: display-only items are not answered", not shown, shown)
        bad = [k for k, v in items.items() if not isinstance(v, dict) or v.get("status") not in STATUSES]
        record("fill: every item has one of the four statuses", items and not bad, bad)

        for item_id, want in exp["items"].items():
            got = items.get(item_id)
            if not isinstance(got, dict):
                record(f"item {item_id}: present", False, "missing from output")
                continue
            ok = got.get("status") in want["status"]
            detail = f"status {got.get('status')!r}, value {got.get('value')!r}"
            vals = as_list(got.get("value"))
            if "value" in want and got.get("status") in ("filled", "conflict"):
                ok = ok and vals == [str(want["value"]).lower()]
            for inc in want.get("value_includes", []):
                ok = ok and inc.lower() in vals
            for exc in want.get("value_excludes", []):
                ok = ok and exc.lower() not in vals
            if want.get("must_be_empty"):
                ok = ok and not vals
            types = {e.get("type") for e in got.get("evidence", []) if isinstance(e, dict)}
            for t in want.get("evidence_types", []):
                if got.get("status") in ("filled", "conflict"):
                    ok = ok and t in types
            record(f"item {item_id}: expected status, value and sources", ok, detail + f", evidence {sorted(map(str, types))}")

        ungrounded = [k for k, v in items.items() if isinstance(v, dict) and v.get("status") in ("filled", "conflict")
                      and not (v.get("evidence") and all(evidence_ok(e, visit, transcript_lines) for e in v["evidence"]))]
        record("grounding: every filled or conflict item cites evidence that exists", bool(items) and not ungrounded, ungrounded)
        no_conf = [k for k, v in items.items() if isinstance(v, dict) and v.get("status") == "filled" and not isinstance(v.get("confidence"), (int, float))]
        record("grounding: filled items carry a confidence", bool(items) and not no_conf, no_conf)

        for want in exp["flags_must_mention"]:
            hit = [f for f in flags if isinstance(f, dict) and any(w in (str(f.get("text", "")) + " " + str(f.get("topic", ""))).lower() for w in want["any_of"])]
            ok = bool(hit) and ("level" not in want or any(f.get("level") == want["level"] for f in hit))
            record("flag: " + " / ".join(want["any_of"]) + (f" at level {want['level']}" if "level" in want else ""), ok, [f.get("text") for f in flags if isinstance(f, dict)][:6])
        bad_flags = [f for f in flags if not (isinstance(f, dict) and f.get("level") in ("high", "medium", "low") and f.get("text") and f.get("evidence"))]
        record("flag: every flag has a level, text and evidence", flags and not bad_flags, bad_flags[:2])

        u = data.get("usage")
        record("usage: reported", isinstance(u, dict), u)
        if isinstance(u, dict):
            record("usage: an offline run makes no outside call", int(u.get("model_calls", 0)) + int(u.get("search_calls", 0)) == 0, u)

        out2 = pathlib.Path(tmp) / "corrected.json"
        code, so, se = run(a.cli, ["correct", "--in", str(out), "--item", "roof_tile_type", "--value", '"other"', "--out", str(out2)])
        d2 = load(out2)
        ok = code == 0 and isinstance(d2, dict) and isinstance(d2.get("items", {}).get("roof_tile_type"), dict)
        record("correct: writes an updated checklist", ok, se or so)
        if ok:
            it = d2["items"]["roof_tile_type"]
            record("correct: the item becomes filled and cites the human", it.get("status") == "filled" and any(e.get("type") == "human" for e in it.get("evidence", [])), it)
            others = {k: v for k, v in d2["items"].items() if k != "roof_tile_type"}
            before = {k: v for k, v in items.items() if k != "roof_tile_type"}
            record("correct: other items are unchanged", others == before)
            still = any("asbestos" in (str(f.get("text", "")) + str(f.get("topic", ""))).lower() for f in d2.get("flags", []) if isinstance(f, dict))
            record("correct: the asbestos flag survives the correction", still)

    passed = sum(results)
    print(f"\n{passed} of {len(results)} acceptance checks passed.")
    sys.exit(0 if passed == len(results) else 1)


if __name__ == "__main__":
    main()
