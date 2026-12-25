"""Local example with five verified tasks. Reads the included configuration only."""

import argparse
import json
import time
from pathlib import Path

from build import build, validate
from doit_bridge import Pipeline, Step, atomic, digest
from monitor import Monitor

ROOT = Path(__file__).resolve().parent


def run(root, hold=False, pace=1.0, deadline=None):
    conf = json.loads((ROOT / "example.json").read_text(encoding="utf8"))
    conf.update(live=True, example=False, id="local-" + digest(str(root.resolve()))[:16])
    conf["budget"]["units"] = {
        k: max(0.01, v * pace)
        for k, v in dict(parse=1, clean=2, summarize=4, outline=2, report=1).items()
    }
    validate(conf)
    root.mkdir(parents=True, exist_ok=True)
    name = root / "index.html"
    if not (root / ".doit-workbench").exists() and any(root.iterdir()):
        raise RuntimeError("Select an empty working folder")
    # Small, deterministic computations leave enough time to inspect the live UI.
    values = [13, 7, 19, 7, 31]

    def read(k):
        return json.loads((root / (k + ".json")).read_text(encoding="utf8"))

    def output(k):
        if k == "parse":
            return list(values)
        if k == "clean":
            return sorted(set(read("parse")))
        if k == "outline":
            return {"rows": len(read("parse"))}
        if k == "summarize":
            return {"total": sum(read("clean"))}
        if k == "report":
            return dict(**read("outline"), **read("summarize"))
        raise ValueError(k)

    def make_step(spec):
        k = spec["k"]
        dest = root / (k + ".json")

        def check():
            try:
                return read(k) == output(k)
            except (ValueError, OSError):
                return False

        def execute(first):
            if pace:
                time.sleep(conf["budget"]["units"][k])
            atomic(dest, json.dumps(output(k)))
            first()

        return Step(
            k,
            spec["device"],
            tuple(spec["deps"]),
            digest(["example-v1", k, values]),
            execute,
            check,
            conf["text"][k],
            (dest.name,),
        )

    def permit(s):
        return "decision" if hold and s.key == "summarize" else ""

    steps = [make_step(item) for item in conf["steps"][conf["batch"]]]
    plan = Pipeline(
        root,
        steps,
        permit=permit,
        global_guard=lambda: "",
        deadline=deadline,
        channel=conf["batch"],
        capacity=conf["capacity"],
        offset=conf["offset"],
        sensors=Monitor(root),
    )
    conf["stepsPlan"] = {conf["batch"]: plan.plan}
    build(conf, name)
    print("Open", name.resolve().as_uri(), flush=True)
    return plan.run()


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--folder", type=Path, default=ROOT / "runs" / "example")
    cli.add_argument("--hold", action="store_true", help="Hold the summary for a decision")
    cli.add_argument(
        "--pace", type=float, default=1.0, help="Scale elapsed seconds. Use 0 for a quick check."
    )
    cli.add_argument("--limit", type=float, help="Optional dispatch window in seconds")
    args = cli.parse_args()
    if not 0 <= args.pace <= 360:
        cli.error("Expected 0 to 360")
    deadline = None if args.limit is None else time.time() + args.limit
    print(json.dumps(run(args.folder, args.hold, args.pace, deadline), ensure_ascii=False))
