# ADR 0267 — Cavity discovery for imported bodies

**Date** 2026-12-02

空腔分布 replayed the document's cut history: it found cavities only where a combine-subtract feature made them. A part imported from STEP has no feature history, so the panel always answered 「找不到可顯示的空腔」 even on parts riddled with internal voids — and recognition could not rebuild the features either (B-spline free-form walls), a double gap this ADR closes on the display side.

`Kernel.cavitySystems(id)` discovers cavity solids from the shape itself, with no history. Exterior faces are marked by ray probes (vertex rays along 6 axes on a geometric ladder). Mouths are inner loops on exterior faces beyond their outer wire; a mouth rim is crossable when air reaches it from both sides through one connected region. Faces not marked exterior and reachable around blocked rims are grouped into regions by breadth-first search. Region borders without a face get knife-gap lids: free border edges are grouped vertex-keyed into closed loops, closed by a ladder — a planar face from the wire, a patch on the nearest adjacent exterior surface, then a BRepFill_Filling face. Each region yields seal variants (cap masks for mouths whose rims are shared with exterior faces, unknown flip masks up to 10, walls-reversed first), sewn with BRepBuilderAPI_Sewing at 4.5e-2 and closed with MakeSolid. Acceptance gates: an 8-point far-corner classifier gate (non-sewn) or a volume-bound gate against the material volume (sewn), plus a material-inclusion gate — 4000 seeded samples of the seal box must not fall inside the material. An accepted seal returns as an owning copy, measured with `massPropsExact`; duplicates with the exact same wall set are collapsed. `cavitySystems` sorts by volume descending and meshes each solid at the cavity overlay's existing settings.

The worker's `cavityGraphics` falls back to `cavitySystems` on the rebuilt body shape when the document has no subtract features to replay. Discovered graphics carry a generated name (「空腔 {n}」/“Cavity {n}”) shown by the panel and viewport markers when no feature owns the id.

Known limitation, documented in help and tested: a void fully enclosed in material with no opening to the outer surface is not listed — without a mouth there is nothing to seed the search from.

Verification: on the real part 3D_R1-10134 (41 B-spline free-form faces), discovery accepts exactly three systems, 493.986 / 378.376 / 194.742 mm³, matching the isolated probe to every printed digit; the two mouths leading into the same chamber collapse to one system. `liveShapes` is unchanged after releasing all seals, and 0 after releasing the import. One discovery of this part costs about 19 minutes (1145 s measured) — dominated by filling lids and sewing on the 199-wall chamber; the cost is recorded here, the existing progress state of the panel covers the wait, and no budget threshold is asserted in tests (§3.3). Unit tests: analytic tunnels are discovered with exact analytic volumes (relative error < 1e-4 over a 100-case fuzz), disjoint tunnels stay separate and sort by volume, the enclosed-void limitation holds, `liveShapes` is strictly equal across repeated runs, and the Heap gate asserts ground truth exists and prints growth without asserting it away (§3.1/§3.5).

## 2026-12-03 Performance optimization — certified mesh BVH & gate ordering

Profiling `discoverCavitySeals` on `3D_R1-10134` disproved the earlier assumption that `BRepFill_Filling` and `BRepBuilderAPI_Sewing` dominated runtime: on this host (634.8 s baseline), `BRepClass3d_SolidClassifier.Perform` accounted for **599.1 s (94.4%, 85,466 calls)**, `Kernel.massPropsExact` **26.4 s (4.2%, 4 calls)**, `BRepFill_Filling.Build` **5.1 s (0.8%, 4 calls)**, and `BRepBuilderAPI_Sewing.Perform` **0.12 s (1 call)**.

Optimizations applied with strict exact equivalence (zero relaxed tolerances or gates):
1. **Certified watertight-mesh BVH classifier (`buildSolidMeshBvh`, `classifyPointMesh` in `packages/kernel/src/rays.ts`)**: builds a BVH over an un-cleaned watertight triangle mesh (ignoring collapsed zero-area triangle edges) with per-triangle safety envelopes (`0.015` mm on planes, `max(2.5 * max(defl, 0.005), 0.015)` mm on curved faces) and branch-and-bound `nodeMaxMargin` pruning. Points outside the padded AABB return `'out'`; points inside any triangle's safety envelope or with grazing/disagreeing skewed rays return `'uncertain'` and fall back lazily to `BRepClass3d_SolidClassifier`. `farPts` continues to call OCCT's `BRepClass3d_SolidClassifier` directly because finite-mesh ray parity cannot detect an inside-out solid.
2. **Two-pass BVH-first `exteriorFaces` & `crossable` early-exit**: vertex initial states are deduplicated by `vertexKey`; each ray stops at its AABB exit distance and tests BVH before OCCT; `crossable` short-circuits with 0 OCCT calls when `< 2` air directions are possible or certified `'out'` directions already span `>= 2` components of `certOut ∪ uncertain`.
3. **Region deduplication before lid filling**: duplicate regions with the same wall set are skipped before computing `freeEdges` or `BRepFill_Filling` lids, while preserving BFS visit order on `region.walls` (since loop chaining and filling depend on face/edge order).
4. **Material-BVH-first inclusion gate & deferred `massPropsExact`**: `BRepGProp.VolumeProperties` checks positive volume first, the 4,000-point inclusion gate filters against the material BVH before constructing/querying the seal classifier on air-only candidates, and `massPropsExact` runs only after all gates pass.

Verification after optimization:
- `3D_R1-10134` fresh import: **57,721 ms (57.7 s)** — 11.0× faster than the 634.8 s baseline (19.8× faster than 1145.3 s), with identical systems (`493.986 / 378.376 / 194.742 mm³`), anchors (`(7.74,26.24,0.00)`, `(-53.16,10.04,-0.98)`, `(-3.76,26.24,0.00)`), triangle counts (`1154 / 29944 / 676`), and `liveShapes` `1 → 0`.
- `3D_R1-10134` pre-meshed Web UI flow (`kernel.mesh` before `kernel.cavitySystems`): **78,935 ms (78.9 s)** with the same exact volumes, anchors, triangle counts, and `liveShapes` 0.
- `tests/phase3/cavity-systems.test.ts`: 8/8 passed in 8.67 s (100-case fuzz 35 s → 6.0 s; 0 mismatches on certified points vs `BRepClass3d_SolidClassifier` on a curved OCCT solid).
- `packages/kernel`: 33/33 test files passed (307 passed, 3 pre-existing skipped); `npm run prepush` passed all 5 checks.

## 2026-12-07 Correction — Exterior-skin leak, G1 filling ballooning, and anchor containment

Visual inspection of `3D_R1-10134.STEP` in `v0.9.0` exposed a severe defect in the original `exteriorFaces` and lid-acceptance logic: the `378.376 mm³` system (199 walls, 29,944 triangles, anchor `(-53.16, 10.04, -0.98)`) was **not** the real vertical luer/spike bore — BFS had leaked out of the spike bevel onto 199 exterior skirt/wing faces because vertex-rounded 6-axis rays (`faceAir.every`) failed on non-convex exterior faces, and `BRepFill_Filling` (`GeomAbs_G1`) ballooned 4.5 mm outside the body's bounding box while its `CentreOfMass` landed 38.8 mm outside the part in mid-air.

Root causes fixed in `packages/kernel/src/cavity.ts`:
1. **BVH hemisphere-openness exterior flood-fill**: replace the 6-axis vertex-rounding heuristic with per-face outward-normal 64-direction Fibonacci hemisphere visibility (`anyHit` against the solid BVH), computed after `mouths`/`allRims`. Exterior seeds are faces touching the solid's bounding box with `openFrac >= 0.45`, flood-filled across non-`allRims` edges through faces with `openFrac >= 0.38`. Blocking at `allRims` preserves shallow blind holes and wide short through-bores.
2. **Per-axis `BRepFill_Filling` overshoot guard**: reject any candidate filling lid whose optimal bounding box exceeds the loop's bounding box by more than `max(0.25, span * 0.15)` along any axis (preventing `GeomAbs_G1` pole explosions).
3. **Seal bounding-box containment gate**: reject any candidate cavity solid whose optimal bounding box protrudes outside the host body's bounding box (`max(0.5, diag * 0.01)`).
4. **Verified interior anchor (ADR 0180 / AGENTS.md §4)**: verify `props.center` lies inside both the host bounding box and the cavity solid (`sealClassifier.one(anchor) === 'in'`), falling back to the nearest verified interior `airPts` sample when `CentreOfMass` falls outside.

Verification on `3D_R1-10134.STEP` after fix:
- Discovers **4** clean internal cavity systems in ~42.6 s (total **846.543 mm³**, all `outsideBodyBox: false`, all anchors inside their cavities):
  - `493.986 mm³` (main horizontal tube, anchor `(7.74, 26.24, 0.00)`, 1,154 tris)
  - `194.742 mm³` (side horizontal tube, anchor `(-3.76, 26.24, 0.00)`, 676 tris)
  - `136.738 mm³` (vertical luer-to-spike needle bore, anchor `(-0.41, 30.49, 0.00)`, 3,126 tris)
  - `21.077 mm³` (spike vent channel, anchor `(0.98, 8.84, 0.00)`, 2,240 tris)
- `tests/phase3/cavity-systems.test.ts`: 10/10 passed (added shallow blind-hole protection and non-convex exterior shroud/wing regression tests).
