"""Finite local execution for trusted Python callbacks; never launch from the dashboard.

A host supplies a fixed graph, an authorization/safety check, and a scientific
receipt validator. Each Task is a real doit task. The device allocator is
deliberately outside the worker pool: held jobs cannot occupy a worker.
"""

from __future__ import annotations

import json
import math
import os
import re
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import Callable

from doit.control import TaskControl
from doit.task import Stream, Task


@dataclass(frozen=True)
class Step:
    key: str
    device: str
    deps: tuple
    # Version must cover inputs, runner, configuration and verification rule.
    version: str
    execute: Callable
    verify: Callable
    title: str = ""
    outputs: tuple = ()
    retries: int = 0


class Retryable(Exception):
    """Only explicitly idempotent, transient failures may request another try."""


def iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def digest(x):
    return sha256(json.dumps(x, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def atomic(p, s):
    tmp = p.with_suffix(p.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        f.write(s)
        f.flush()
        os.fsync(f.fileno())
    for n in range(10):
        try:
            os.replace(tmp, p)
            return
        except PermissionError:
            if n == 9:
                raise
            time.sleep(0.025)


@contextmanager
def exclusive(folder):
    folder.mkdir(exist_ok=True, parents=True)
    handle = (folder / ".run.lock").open("a+b")
    handle.seek(0)
    try:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as ex:
        handle.close()
        raise RuntimeError("Another executor owns this plan") from ex
    try:
        yield
    finally:
        handle.close()


class Pipeline:
    """Return a decision list only after the rest of the authorized graph drains.

    permit(step) -> '' to run, or 'decision', 'science', 'safety', 'permission'.
    global_guard() -> '' or an explicit stop reason. Both are required.
    step.execute(first_output) must persist an output. It may call first_output()
    exactly when a real first record arrives. step.verify() returns True only for
    an independently checked, complete output. No executable paths from a feed.
    """

    def __init__(
        self,
        folder,
        steps,
        *,
        permit,
        global_guard,
        deadline=None,
        channel="pipeline",
        capacity=None,
        offset=480,
        sensors=None,
    ):
        if not callable(permit) or not callable(global_guard):
            raise ValueError("Authorization and safety checks are required")
        self.zone = timezone(timedelta(minutes=offset))
        self.sensors = sensors
        self.seconds = 0.0
        self.days = {}
        self.running = {}
        self.timer = None
        self.path = Path(folder)
        self.seq = list(steps)
        if not self.seq or len({s.key for s in self.seq}) != len(self.seq):
            raise ValueError("Plan is empty or has duplicate nodes")
        self.permit, self.guard = permit, global_guard
        self.deadline = None if deadline is None else float(deadline)
        if self.deadline is not None and not math.isfinite(self.deadline):
            raise ValueError("Invalid deadline")
        self.channel = channel
        self.capacity = {"CPU": 1, "GPU": 1} if capacity is None else dict(capacity)
        if not self.capacity or set(self.capacity) - {"CPU", "GPU"}:
            raise ValueError("Unknown capacity")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,70}", channel) or channel in (
            "__proto__",
            "constructor",
            "prototype",
        ):
            raise ValueError("Invalid channel")
        if not all(type(count) is int and 1 <= count <= 64 for count in self.capacity.values()):
            raise ValueError("Invalid capacity")
        self.by = {s.key: s for s in self.seq}
        self.events = []
        self.records = {}
        self.states = {}
        self.holds = {}
        self.active = {}
        self.traces = []
        self.lock = Lock()
        targets = set()
        for s in self.seq:
            if (
                not re.fullmatch(r"[A-Za-z0-9_-]{1,70}", s.key)
                or not s.version
                or s.device not in self.capacity
            ):
                raise ValueError("Invalid step or device")
            if (
                s.key in ("__proto__", "constructor", "prototype")
                or type(s.retries) is not int
                or not 0 <= s.retries <= 4
            ):
                raise ValueError("Reserved name or invalid retry count")
            if any(k not in self.by for k in s.deps):
                raise ValueError("Missing dependency")
            for f in s.outputs:
                canonical = os.path.normcase(str(Path(f).resolve()))
                if canonical in targets:
                    raise ValueError("Duplicate output")
                targets.add(canonical)
        self.graph = TaskControl(
            [
                Task(
                    s.key,
                    actions=[(self._action, [s])],
                    task_dep=list(s.deps),
                    io={"capture": False},
                    verbosity=2,
                )
                for s in self.seq
            ]
        )
        self.signatures = {}

        def fingerprint(k, path):
            if k in path:
                raise ValueError("Cycle")
            if k in self.signatures:
                return self.signatures[k]
            node = self.by[k]
            deps = [fingerprint(dep, path | {k}) for dep in self.graph.tasks[k].task_dep]
            sig = digest([k, node.version, [str(v) for v in node.outputs], node.device, deps])
            self.signatures[k] = sig
            return sig

        for k in self.by:
            fingerprint(k, set())
        self.plan = digest(self.signatures)

    def _event(self, state, key="", reason=""):
        t = iso()
        row = {"at": t, "plan": self.plan, "state": state, "current": key, "reason": reason}
        with self.lock:
            with (self.path / "events.jsonl").open("a", encoding="utf8") as out:
                out.write(json.dumps(row, ensure_ascii=False) + "\n")
            self.events.append([t, key, state])
        return t

    def _action(self, step):
        first = True

        def first_output():
            nonlocal first
            if first:
                first = False
                self._event("first_output", step.key)

        # Safety and authority may have changed between dispatch and thread start.
        gate = self._protected() or self.permit(step)
        if gate:
            return {"held": str(gate)}
        if any(self.by[k].verify() is not True for k in step.deps):
            return {"held": "science"}
        for n in range(step.retries + 1):
            if n:
                self._event("retry", step.key, "transient")
                time.sleep(min(2 ** (n - 1), 4))
                gate = self._protected() or self.permit(step)
                if gate:
                    return {"held": str(gate)}
                if any(self.by[k].verify() is not True for k in step.deps):
                    return {"held": "science"}
            try:
                result = step.execute(first_output)
                break
            except Retryable:
                if n == step.retries:
                    return False
        if result is False:
            return False
        if step.verify() is not True:
            return {"held": "science"}
        return {"passed": True}

    def _protected(self):
        if self.deadline is not None and time.time() >= self.deadline:
            return "deadline"
        if (self.path / "pause").exists():
            return "paused"
        return self.guard()

    def _record(self, key, state, reason=""):
        self.states[key] = state
        if reason:
            self.holds[key] = reason
        self._event(state, key, reason)

    def _verified(self, key):
        p = self.path / (self.signatures[key] + ".ok")
        if not p.is_file():
            return False
        try:
            saved = json.loads(p.read_text(encoding="utf8"))
            if saved["version"] != self.signatures[key] or saved["key"] != key:
                return False
            if self.by[key].verify() is not True:
                return False
        except Exception:
            return False
        self.records[key] = saved["at"]
        self._record(key, "verified_existing")
        return True

    def _restore(self):
        # Never count time spent offline. The last heartbeat is a lower bound.
        state = self.path / "clock.json"
        if state.is_file():
            data = json.loads(state.read_text(encoding="utf8"))
            if data.get("plan") == self.plan:
                days = data["by_day"]
                if any(
                    type(v) not in (int, float) or not math.isfinite(v) or v < 0
                    for v in days.values()
                ):
                    raise ValueError("Invalid clock checkpoint")
                self.days = days
                self.seconds = sum(days.values())
                log = self.path / "events.jsonl"
                if log.is_file():
                    with log.open("rb") as stream:
                        stream.seek(max(0, log.stat().st_size - 1048576))
                        for line in stream:
                            if not line.endswith(b"\n"):
                                continue
                            try:
                                row = json.loads(line)
                            except ValueError:
                                continue
                            if row.get("plan") == self.plan:
                                self.events.append(
                                    [row["at"], row.get("current", ""), row["state"]]
                                )
                    self.events = self.events[-500:]
        self.timer = time.monotonic()

    def _tick(self):
        t = time.monotonic()
        span = t - self.timer if self.timer is not None else 0.0
        self.timer = t
        if not self.active or span <= 0 or span > 5:
            return
        self.seconds += span
        for key in self.active:
            self.running[key] = self.running.get(key, 0.0) + span
        end = time.time()
        start = end - span
        while start < end:
            local = datetime.fromtimestamp(start, self.zone)
            midnight = local.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(
                days=1
            )
            boundary = min(end, midnight.timestamp())
            key = local.date().isoformat()
            self.days[key] = self.days.get(key, 0.0) + boundary - start
            start = boundary

    def _publish(self):
        self._tick()
        now = time.time()
        at = datetime.fromtimestamp(now, timezone.utc).isoformat(timespec="milliseconds")
        complete = len(self.records) == len(self.seq)
        failed = [k for k, v in self.states.items() if v == "task_error"]
        state = (
            "complete"
            if complete
            else "running"
            if self.active
            else "failed"
            if failed
            else "blocked"
            if self.holds
            else "loading"
        )
        current = next(iter(self.active), "")
        entry = dict(
            name=self.channel,
            n=len(self.records),
            total=len(self.seq),
            key=current,
            at=at,
            active=bool(self.active),
            state=state,
            errors=len(failed),
            workers=[
                {"key": k, "device": self.by[k].device, "start": v}
                for k, v in self.active.items()
            ],
        )
        with self.lock:
            events = list(self.events[-500:])
        feed = {
            self.channel: dict(
                verify=self.records,
                done=list(self.records),
                plan=self.plan,
                events=events,
                errors=failed,
                start=self.active.get(current),
                holds=self.holds,
                hold=next(iter(self.holds.values()), ""),
                deadline=None
                if self.deadline is None
                else datetime.fromtimestamp(self.deadline, timezone.utc).isoformat(),
            )
        }
        clock = dict(
            at=now,
            revision="wall-1",
            plan=self.plan,
            seconds=self.seconds,
            by_day=self.days,
            running={k: self.running.get(k, 0.0) for k in self.active},
            moving=bool(self.active),
        )
        atomic(self.path / "clock.json", json.dumps(clock, allow_nan=False))
        body = dict(
            at=at,
            ts=now,
            period_ms=1000,
            job=dict(accepted=len(self.records)),
            runtime=clock,
            workflow=dict(batches=[entry], workspace=dict(version=1, feed=feed)),
        )
        if self.sensors:
            try:
                fields = self.sensors()
                keys = (
                    "cpu",
                    "cores",
                    "W",
                    "ct",
                    "mem",
                    "total",
                    "mempc",
                    "free",
                    "ac",
                    "battery",
                    "gpu",
                )
                sensors = {k: fields[k] for k in keys if k in fields}
                json.dumps(sensors, allow_nan=False)
                body.update(sensors)
            except Exception:
                body["sensor_issue"] = True
        atomic(
            self.path / "live.js",
            "window.refreshBoard("
            + json.dumps(body, ensure_ascii=True, allow_nan=False)
            + ");\n",
        )

    def run(self):
        if self.states or self.events:
            raise RuntimeError("Create a new instance for recovery")
        with exclusive(self.path):
            marker = self.path / ".doit-workbench"
            if (self.path / "live.js").exists() and not marker.is_file():
                raise RuntimeError("Existing collector protected. Select an isolated directory.")
            marker.touch()
            self._restore()
            self._event("resumed")
            futures = {}
            with ThreadPoolExecutor(max_workers=sum(self.capacity.values())) as pool:
                while True:
                    changed = False
                    self.holds = {k: v for k, v in self.holds.items() if k in self.states}
                    for s in self.seq:
                        k = s.key
                        if k in self.states or k in self.active:
                            continue
                        if not all(dep in self.records for dep in s.deps):
                            continue
                        if self._verified(k):
                            changed = True
                            continue
                        guard = self._protected() or self.permit(s)
                        if guard:
                            self.holds[k] = str(guard)
                            continue
                        if (
                            sum(self.by[u].device == s.device for u in self.active)
                            >= self.capacity[s.device]
                        ):
                            continue
                        self._tick()
                        self.active[k] = self._event("starting", k)
                        self.traces.append(k)
                        futures[pool.submit(self.graph.tasks[k].execute, Stream(2))] = k
                        changed = True
                    self._publish()
                    if not futures:
                        if changed:
                            continue
                        break
                    completed, _ = wait(futures, timeout=1, return_when=FIRST_COMPLETED)
                    for f in completed:
                        k = futures.pop(f)
                        self._tick()
                        self.active.pop(k)
                        try:
                            failure = f.result()
                        except Exception:
                            failure = True
                        values = self.graph.tasks[k].values
                        if failure:
                            self._record(k, "task_error", "execution")
                        elif values.get("held") or not values.get("passed"):
                            self._record(k, "blocked", values.get("held", "science"))
                        else:
                            accepted = iso()
                            atomic(
                                self.path / (self.signatures[k] + ".ok"),
                                json.dumps(
                                    {"version": self.signatures[k], "key": k, "at": accepted}
                                ),
                            )
                            self.records[k] = accepted
                            self._record(k, "between")
            for k in self.by:
                if k not in self.states and k not in self.holds:
                    self.holds[k] = "dependency"
            for k, why in self.holds.items():
                if k not in self.states:
                    self._record(k, "blocked", why)
            self._event(
                "complete"
                if not self.holds
                else "failed"
                if "execution" in self.holds.values()
                else "blocked"
            )
            self._publish()
            return {
                "accepted": list(self.records),
                "held": dict(self.holds),
                "launched": list(self.traces),
                "decisions": [k for k, v in self.holds.items() if v == "decision"],
            }
