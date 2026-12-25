"""Bundle a dependency-free read-only workstation. Python 3.10+, no HTTP server."""

import argparse
import json
import math
import os
from pathlib import Path

BASE = Path(__file__).resolve().parent


def text(name):
    return (BASE / name).read_text(encoding="utf-8-sig")


def encode(value):
    return (
        json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )


def validate(c):
    graph = c["steps"][c["batch"]]
    nodes = {entry["k"]: entry for entry in graph}
    if not nodes or len(nodes) != len(graph) or len(nodes) != c["target"]:
        raise ValueError("Inconsistent task list")
    units = c["budget"]["units"]
    groups = [k for part in c["parts"] for k in part["keys"]]
    if set(nodes) != set(groups) or len(groups) != len(nodes) or set(units) != set(nodes):
        raise ValueError("One planned duration and one group required per task")
    if any(type(v) not in (float, int) or not math.isfinite(v) or v <= 0 for v in units.values()):
        raise ValueError("Expected positive durations in seconds")
    devices = c.get("capacity", {"CPU": 1, "GPU": 1})
    if any(
        d not in ("CPU", "GPU") or type(n) is not int or not 1 <= n <= 64
        for d, n in devices.items()
    ):
        raise ValueError("Invalid device capacity")
    seen = set()

    def visit(key, path):
        if key in seen:
            return
        if key in path or key not in nodes:
            raise ValueError("Invalid dependency graph")
        if nodes[key]["device"] not in devices:
            raise ValueError("No slot for device")
        for parent in nodes[key]["deps"]:
            visit(parent, path | {key})
        seen.add(key)

    for k in nodes:
        visit(k, set())
    if c.get("example") and c.get("live"):
        raise ValueError("Choose a single feed")
    if not c.get("example") and not c.get("live"):
        raise ValueError("Missing feed")


def build(config, destination):
    validate(config)
    destination = Path(destination).resolve()
    destination.parent.mkdir(exist_ok=True, parents=True)
    src = text("src/index.html")
    blocks = {
        "LIB": text("vendor/uPlot.iife.min.js"),
        "STYLE": text("vendor/uPlot.min.css") + "\n" + text("src/styles.css"),
        "CONFIG": encode(config),
        "ICONS": encode(json.loads(text("vendor/lucide.json"))),
        "CORE": text("src/core.js"),
        "APP": text("src/ui.js"),
        "LICENSE": (text("LICENSE") + "\n" + text("vendor/NOTICE.txt")).replace("--", "—"),
    }
    for key, body in blocks.items():
        tag = "/*@" + key + "@*/"
        if src.count(tag) != 1:
            raise ValueError("Invalid template " + key)
        src = src.replace(tag, body)
    temp = destination.with_suffix(".building")
    temp.write_bytes(src.encode("utf-8"))
    os.replace(temp, destination)
    print(destination, destination.stat().st_size)


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--config", type=Path, default=BASE / "example.json")
    cli.add_argument("--output", type=Path, default=BASE / "dist/index.html")
    cli.add_argument(
        "--live", action="store_true", help="Connect only to the neighboring live.js"
    )
    args = cli.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8-sig"))
    if args.live:
        config["live"] = True
        config.pop("example", None)
    build(config, args.output)
