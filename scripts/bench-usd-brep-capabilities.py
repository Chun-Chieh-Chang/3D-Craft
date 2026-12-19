"""Cross-kernel capability & memory benchmark for Benefit 6 (OCCT vs SMLib).

Usage (env vars, all paths must be absolute):
  USD_BREP_THREADED_USD   Absolute path to the B-spline internal threaded tube .usda
  USD_BREP_BENCH_REPORT   Absolute path to output JSON benchmark report

Measures:
  A. B-spline boolean memory behavior: 100 repeated boolean_difference calls on a real
     B-spline helical threaded solid, sampling process RSS at 0/25/50/75/100 iterations
     (directly comparable to AGENTS.md §3.5 OCCT WASM ~8.324 MiB/call leak).
  B. Known OCCT hard cases:
     - B1: Simultaneous 5-edge chamfer on internal thread entrance rim (ADR 0205).
     - B2: Circular fillet + chamfer on box edges (baseline sanity check).
"""
import ctypes
import gc
import importlib.metadata
import json
import os
import platform
import sys
import time
from pathlib import Path

import usd_brep


def rss_mib() -> float:
    if sys.platform == "win32":
        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]
        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = ctypes.c_void_p
        psapi = ctypes.windll.psapi
        psapi.GetProcessMemoryInfo.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            ctypes.c_ulong,
        ]
        psapi.GetProcessMemoryInfo.restype = ctypes.c_int
        handle = k32.GetCurrentProcess()
        if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return counters.WorkingSetSize / (1024.0 * 1024.0)
        return -1.0
    with open("/proc/self/status", "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) / 1024.0
    return -1.0


def require_abs(var_name: str) -> Path:
    val = os.environ.get(var_name)
    if not val:
        raise RuntimeError(f"{var_name} must be set")
    p = Path(val)
    if not p.is_absolute():
        raise RuntimeError(f"{var_name} must be an absolute path: {val}")
    return p


def main():
    threaded_usd = require_abs("USD_BREP_THREADED_USD")
    report_path = require_abs("USD_BREP_BENCH_REPORT")
    if not threaded_usd.is_file():
        raise RuntimeError(f"Threaded USD not found: {threaded_usd}")

    imported = usd_brep.usd.import_breps(str(threaded_usd), heal=False)
    brep_list = list(imported.breps) if hasattr(imported, "breps") else list(imported)
    if not brep_list:
        raise RuntimeError("Failed to import threaded B-spline solid")
    threaded = brep_list[0]

    # --- Benchmark A: 100 repeated B-spline boolean cuts ---
    iterations = int(os.environ.get("USD_BREP_BENCH_ITERS", "100"))
    gc.collect()
    rss_start = rss_mib()
    if not (rss_start > 0):
        raise RuntimeError(f"Invalid baseline RSS measurement: {rss_start}")

    samples = [{"iter": 0, "rssMiB": round(rss_start, 2)}]
    t0 = time.perf_counter()
    vol_check = None
    for i in range(1, iterations + 1):
        target = threaded.copy()
        cutter = usd_brep.primitives.create_box((4.0, -2.0, 2.0), 5.0, 4.0, 4.0)
        res = usd_brep.booleans.boolean_difference(target, cutter)
        if i == 1:
            vol_check = float(res.volume(relative_accuracy=1e-4))
        del res, cutter, target
        if i % max(1, iterations // 4) == 0 or i == iterations:
            gc.collect()
            samples.append({"iter": i, "rssMiB": round(rss_mib(), 2)})
    elapsed_s = round(time.perf_counter() - t0, 2)
    rss_end = samples[-1]["rssMiB"]
    delta_mib = round(rss_end - rss_start, 2)

    bench_a = {
        "name": "bspline_thread_boolean_memory",
        "iterations": iterations,
        "elapsedSec": elapsed_s,
        "firstResultVolume": vol_check,
        "rssStartMiB": round(rss_start, 2),
        "rssEndMiB": rss_end,
        "rssDeltaMiB": delta_mib,
        "avgDeltaPerIterMiB": round(delta_mib / iterations, 4),
        "occtWasmReferenceMiBPerIter": 8.324,
        "samples": samples,
    }

    # --- Benchmark B1: ADR 0205 threaded inner rim simultaneous 5-edge chamfer ---
    b1_target = threaded.copy()
    inner_edges = []
    for e in b1_target.edges():
        t_start, t_end = e.parameter_range()
        mid = e.point_at(0.5 * (t_start + t_end))
        r = (mid[0] ** 2 + mid[1] ** 2) ** 0.5
        if abs(mid[2]) < 1e-3 and r < 5.0:
            inner_edges.append(e)

    b1 = {
        "name": "adr0205_threaded_inner_rim_chamfer",
        "edgeCount": len(inner_edges),
        "radius": 0.2,
        "occtOutcome": "fails (refused in tests/phase3/thread-chamfer.test.ts; solved via ADR 0205 conical tool)",
        "smlibOk": False,
    }
    try:
        out = usd_brep.fillets.fillet_edges(b1_target, inner_edges, radius=0.2, xsect_type=0)
        b1["smlibOk"] = True
        b1["smlibManifold"] = bool(out.is_manifold_solid())
        b1["smlibVolume"] = float(out.volume(relative_accuracy=1e-6))
    except Exception as exc:
        b1["smlibError"] = str(exc)

    # --- Benchmark B2: Baseline box chamfer sanity check (proves chamfer API itself works) ---
    b2 = {"name": "baseline_box_chamfer", "smlibOk": False}
    try:
        box = usd_brep.primitives.create_box((0.0, 0.0, 0.0), 20.0, 30.0, 10.0)
        ch = usd_brep.fillets.chamfer_fillet(box, 1.0)
        b2["smlibOk"] = True
        b2["smlibManifold"] = bool(ch.is_manifold_solid())
        b2["smlibVolume"] = float(ch.volume(relative_accuracy=1e-6))
    except Exception as exc:
        b2["smlibError"] = str(exc)

    report = {
        "schemaVersion": 1,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "runtime": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "usdBrepVersion": importlib.metadata.version("usd-brep"),
        },
        "booleanMemory": bench_a,
        "capabilities": [b1, b2],
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
