import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from doit_bridge import Pipeline, Retryable, Step, exclusive


class Run(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.done = set()
        self.fail = set()
        self.decide = set()
        self.wait = False
        self.graph = {"a": (), "b": ("a",), "c": ("b",), "d": (), "e": ("d",), "f": ("c", "e")}

    def tearDown(self):
        self.temp.cleanup()

    def plan(self, change=None):
        def step(k, deps):
            def execute(first):
                first()
                if k in self.fail:
                    return False
                self.done.add(k)

            return Step(
                k,
                "GPU" if k in "de" else "CPU",
                deps,
                "changed" if k == change else "v1",
                execute,
                lambda: k in self.done,
            )

        return Pipeline(
            self.root,
            [step(k, d) for k, d in self.graph.items()],
            permit=lambda s: "decision" if s.key in self.decide else "",
            global_guard=lambda: "paused" if self.wait else "",
            deadline=time.time() + 60,
        )

    def test_defer_and_continue(self):
        self.decide = {"b"}
        a = self.plan().run()
        self.assertEqual(a["decisions"], ["b"])
        self.assertEqual(set(a["launched"]), set("ade"))
        self.assertEqual(a["held"]["f"], "dependency")
        self.decide.clear()
        self.assertEqual(self.plan().run()["launched"], list("bcf"))
        self.assertEqual(self.plan().run()["launched"], [])
        self.assertEqual(self.plan("b").run()["launched"], list("bcf"))

    def test_fault(self):
        self.fail.add("b")
        self.assertEqual(set(self.plan().run()["accepted"]), set("ade"))
        self.fail.clear()
        self.assertEqual(self.plan().run()["launched"], list("bcf"))

    def test_protection(self):
        self.wait = True
        self.assertFalse(self.plan().run()["launched"])
        self.wait = False
        with exclusive(self.root):
            with self.assertRaises(RuntimeError):
                self.plan().run()
        self.assertEqual(len(self.plan().run()["accepted"]), 6)

    def test_acyclic(self):
        self.graph["a"] = ("c",)
        with self.assertRaises(ValueError):
            self.plan()

    def test_live_protection(self):
        p = self.root / "live.js"
        p.write_text("original", encoding="utf8")
        with self.assertRaises(RuntimeError):
            self.plan().run()
        self.assertEqual(p.read_text(encoding="utf8"), "original")

    def test_parallel_nonblocking(self):
        event = threading.Event()

        def slow(first):
            first()
            if not event.wait(4):
                return False
            self.done.add("slow")

        def fast(first):
            first()
            self.done.add("fast")

        def follow(first):
            first()
            self.done.add("follow")
            event.set()

        steps = [
            Step(k, device, deps, "1", fun, lambda key=k: key in self.done)
            for k, device, deps, fun in [
                ("slow", "CPU", (), slow),
                ("fast", "GPU", (), fast),
                ("follow", "GPU", ("fast",), follow),
            ]
        ]
        result = Pipeline(
            self.root,
            steps,
            permit=lambda _: "",
            global_guard=lambda: "",
            deadline=time.time() + 10,
        ).run()
        self.assertEqual(len(result["accepted"]), 3)
        print("Other lane continued before slow task ended", result)

    def test_complete_without_time_limit(self):
        calls = []

        def operation(first):
            calls.append(1)
            if len(calls) == 1:
                raise Retryable()
            first()

        job = Step("retry", "CPU", (), "1", operation, lambda: len(calls) == 2, retries=1)
        done = Pipeline(self.root, [job], permit=lambda _: "", global_guard=lambda: "").run()
        self.assertEqual(done["accepted"], ["retry"])
        live = json.loads((self.root / "live.js").read_text(encoding="utf8")[20:-3])
        self.assertEqual(live["workflow"]["batches"][0]["state"], "complete")
        self.assertIsNone(live["workflow"]["workspace"]["feed"]["pipeline"]["deadline"])
        self.assertGreater(live["runtime"]["seconds"], 0.9)
        self.assertAlmostEqual(
            live["runtime"]["seconds"], sum(live["runtime"]["by_day"].values()), places=4
        )
        self.assertEqual(len(calls), 2)

    def test_science_gate_is_not_retried(self):
        calls = []
        job = Step("check", "CPU", (), "1", lambda _: calls.append(1), lambda: False, retries=3)
        result = Pipeline(self.root, [job], permit=lambda _: "", global_guard=lambda: "").run()
        self.assertEqual(calls, [1])
        self.assertEqual(result["held"], {"check": "science"})

    def test_cutoff_and_pause(self):
        plan = self.plan()
        plan.deadline = time.time() - 1
        self.assertEqual(plan.run()["launched"], [])
        (self.root / "pause").touch()
        self.assertEqual(self.plan().run()["launched"], [])
        self.assertTrue((self.root / "pause").is_file())

    def test_old_and_paused_snapshots(self):
        plan = self.plan()
        self.wait = True
        self.assertEqual(plan.run()["launched"], [])
        self.wait = False
        self.assertEqual(len(self.plan().run()["accepted"]), 6)
        state = json.loads((self.root / "clock.json").read_text(encoding="utf8"))
        time.sleep(0.2)
        self.assertFalse(self.plan().run()["launched"])
        now = json.loads((self.root / "clock.json").read_text(encoding="utf8"))
        self.assertAlmostEqual(now["seconds"], state["seconds"], places=4)

    def test_ui_pair(self):
        from example import run

        resume = self.root / "example"
        x = run(resume, True, 0)
        self.assertEqual(x["decisions"], ["summarize"])
        self.assertIn("outline", x["accepted"])
        self.assertEqual(run(resume, False, 0)["launched"], ["summarize", "report"])
        self.assertFalse(run(resume, False, 0)["launched"])
        self.assertEqual(
            json.loads((resume / "report.json").read_text(encoding="utf8")),
            {"total": 70, "rows": 5},
        )

    def test_input_protection(self):
        plan = self.plan()
        self.assertRaises(
            ValueError,
            Pipeline,
            self.root,
            plan.seq,
            permit=lambda s: "",
            global_guard=lambda: "",
            deadline=float("nan"),
        )
        self.assertRaises(
            ValueError,
            Pipeline,
            self.root,
            plan.seq,
            permit=lambda s: "",
            global_guard=lambda: "",
            capacity={"GPU": 0},
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
