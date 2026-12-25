"""Optional read-only telemetry. Missing sensors stay blank."""

import shutil
import time


class Monitor:
    def __init__(self, folder):
        self.folder = folder
        self.primed = None
        try:
            import psutil
        except ImportError:
            self.ps = None
            return
        self.ps = psutil
        psutil.cpu_percent(percpu=True)
        psutil.cpu_percent()
        self.primed = time.monotonic()

    def __call__(self):
        info = {"free": shutil.disk_usage(self.folder).free / 2**30}
        ps = self.ps
        if not ps:
            return info
        if time.monotonic() - self.primed > 0.15:
            info.update(cpu=ps.cpu_percent(), cores=ps.cpu_percent(percpu=True))
        mem = ps.virtual_memory()
        info.update(
            mem=(mem.total - mem.available) / 2**30, total=mem.total / 2**30, mempc=mem.percent
        )
        try:
            battery = ps.sensors_battery()
            if battery:
                info["battery"] = battery.percent
                if isinstance(battery.power_plugged, bool):
                    info["ac"] = int(battery.power_plugged)
        except (AttributeError, NotImplementedError, OSError):
            pass
        try:
            devices = ps.sensors_temperatures()
            for name in ("coretemp", "k10temp", "cpu_thermal"):
                data = devices.get(name, [])
                if data:
                    info["ct"] = max(x.current for x in data if x.current is not None)
                    break
        except (AttributeError, NotImplementedError, OSError, ValueError):
            pass
        return info
