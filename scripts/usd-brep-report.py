"""Convert OCCT .brep corpus to USD BrepArray and inspect every part with SMLib (usd-brep).

Usage (env vars, all paths must be absolute):
  USD_BREP_MANIFEST      Absolute path to corpus manifest.json
  USD_BREP_REPORT        Absolute path to output JSON report
  OCCT_TO_USD            Absolute path to occt_to_usd executable
  OMNISOLID_PLUGIN_PATH  Absolute path to schema/omniSolid/resources directory

Runs unhealed SmBrep::AssertValid (level 2) and import_breps(heal=False), then
collects is_manifold_solid, volume(relative_accuracy=1e-6), area, tight bounds,
and topology counts. Works identically on native Windows and Linux/WSL.
"""
import importlib.metadata
import json
import os
import platform
import subprocess
import time
from pathlib import Path

import usd_brep


def require_abs(var_name: str) -> Path:
    val = os.environ.get(var_name)
    if not val:
        raise RuntimeError(f"{var_name} must be set")
    p = Path(val)
    if not p.is_absolute():
        raise RuntimeError(f"{var_name} must be an absolute path: {val}")
    return p


def import_unhealed(usd_path: Path):
    fn = usd_brep.usd.import_breps
    try:
        return fn(str(usd_path), heal=False)
    except TypeError:
        return fn(str(usd_path))


def tight_bounds(brep):
    try:
        bb = brep.bounding_box(tight=True)
    except TypeError:
        bb = brep.bounding_box()
    if isinstance(bb, (tuple, list)) and len(bb) == 2:
        return {"min": [float(x) for x in bb[0]], "max": [float(x) for x in bb[1]]}
    return None


def main():
    manifest_path = require_abs("USD_BREP_MANIFEST")
    report_path = require_abs("USD_BREP_REPORT")
    occt_to_usd = require_abs("OCCT_TO_USD")
    schema_dir = require_abs("OMNISOLID_PLUGIN_PATH")

    if not manifest_path.is_file():
        raise RuntimeError(f"Manifest not found: {manifest_path}")
    if not occt_to_usd.is_file():
        raise RuntimeError(f"occt_to_usd not found: {occt_to_usd}")
    if not schema_dir.is_dir():
        raise RuntimeError(f"OMNISOLID_PLUGIN_PATH not found: {schema_dir}")

    corpus_dir = manifest_path.parent
    breps_dir = corpus_dir / "breps"
    usd_dir = corpus_dir / "usd"
    usd_dir.mkdir(parents=True, exist_ok=True)

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    env = os.environ.copy()
    env["OMNISOLID_PLUGIN_PATH"] = str(schema_dir)

    items = []
    for rec in manifest["records"]:
        name = rec["name"]
        brep_path = breps_dir / rec["brepFile"]
        usd_path = usd_dir / f"{name}.usda"

        t0 = time.perf_counter()
        proc = subprocess.run(
            [str(occt_to_usd), str(brep_path), str(usd_path)],
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        conv = {
            "exitCode": proc.returncode,
            "elapsedMs": round((time.perf_counter() - t0) * 1000.0, 1),
            "stdout": proc.stdout.strip(),
            "stderr": proc.stderr.strip(),
        }

        validate = None
        smlib = None
        if proc.returncode == 0 and usd_path.is_file():
            try:
                v_list = usd_brep.usd.validate_geometry_file(str(usd_path), level=2)
                validate = [
                    {
                        "primPath": str(v.prim_path),
                        "ok": bool(v.ok),
                        "failures": [str(f) for f in v.failures],
                        "message": str(getattr(v, "message", "")),
                    }
                    for v in v_list
                ]
            except Exception as exc:
                validate = {"error": repr(exc)}

            try:
                imported = import_unhealed(usd_path)
                brep_list = list(imported.breps) if hasattr(imported, "breps") else list(imported)
                brep_entries = []
                total_vol = 0.0
                total_area = 0.0
                all_manifold = len(brep_list) > 0
                for b in brep_list:
                    manifold = bool(b.is_manifold_solid())
                    if not manifold:
                        all_manifold = False
                    vol = None
                    vol_err = None
                    if manifold:
                        try:
                            vol = float(b.volume(relative_accuracy=1e-6))
                            total_vol += vol
                        except Exception as exc:
                            vol_err = repr(exc)
                    area = None
                    area_err = None
                    try:
                        area = float(b.area(relative_accuracy=1e-6))
                        total_area += area
                    except Exception as exc:
                        area_err = repr(exc)
                    brep_entries.append(
                        {
                            "isManifoldSolid": manifold,
                            "faces": int(b.face_count()),
                            "edges": int(b.edge_count()),
                            "vertices": int(b.vertex_count()),
                            "volume": vol,
                            "volumeError": vol_err,
                            "area": area,
                            "areaError": area_err,
                            "bounds": tight_bounds(b),
                        }
                    )
                smlib = {
                    "brepCount": len(brep_list),
                    "allManifoldSolid": all_manifold,
                    "totalVolume": total_vol if all_manifold else None,
                    "totalArea": total_area if brep_list else None,
                    "items": brep_entries,
                }
            except Exception as exc:
                smlib = {"error": repr(exc)}

        items.append(
            {
                "name": name,
                "usdFile": str(usd_path),
                "convert": conv,
                "validate": validate,
                "smlib": smlib,
            }
        )

    report = {
        "schemaVersion": 1,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "runtime": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "usdBrepVersion": importlib.metadata.version("usd-brep"),
        },
        "items": items,
    }
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
