/**
 * OBJ and GLB output (ADR 0281). What this program writes is read back by three.js's own loaders (GLTFLoader, OBJLoader, MTLLoader), not by code of
 * this program: the same triangles, the volume of the solid, normals that face out, the face colors, and a component where the assembly puts it.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { DEFAULT_MESH_COLOR, isOwnMtl, modelMesh, placedParts, readPartFile, sceneTriangles, writeGlb, writeObj, type FaceMesh, type MeshScene } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { Regenerator } from '@3db/regen';

let kernel: Kernel;
let solver: PlaneGcsSolver;
const made: ShapeId[] = [];
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});
afterAll(() => made.forEach((id) => kernel.release(id)));

/** A block from the origin to (w, h, d). */
function box(w: number, h: number, d: number): ShapeId {
  const frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
  const corners = [[0, 0], [w, 0], [w, h], [0, h]];
  const outer = corners.map((a, i) => ({ kind: 'line', a, b: corners[(i + 1) % 4], source: `l${i}` }));
  return kernel.extrude(frame as never, [{ outer, holes: [] }] as never, [0, 0, d]).shape;
}

async function golden(name: string): Promise<ShapeId> {
  const file = await readPartFile(new Uint8Array(readFileSync(new URL(`../golden/${name}`, import.meta.url))));
  const regen = new Regenerator(kernel, solver);
  const shape = kernel.copy(regen.rebuild(file.doc).body!.shape);
  regen.dispose();
  made.push(shape);
  return shape;
}

/** What a reader sees: every triangle in world coordinates with its first vertex normal and its material's color. */
function triangles(root: THREE.Object3D): { v: THREE.Vector3[]; n: THREE.Vector3; color: string }[] {
  root.updateMatrixWorld(true);
  const out: { v: THREE.Vector3[]; n: THREE.Vector3; color: string }[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const position = g.getAttribute('position');
    const normal = g.getAttribute('normal');
    const count = g.index ? g.index.count : position.count;
    const at = (i: number) => (g.index ? g.index.getX(i) : i);
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    for (let k = 0; k < count; k += 3) {
      const group = g.groups.find((x) => k >= x.start && k < x.start + x.count);
      const material = materials[group?.materialIndex ?? 0] as THREE.MeshStandardMaterial;
      out.push({
        v: [0, 1, 2].map((j) => new THREE.Vector3().fromBufferAttribute(position, at(k + j)).applyMatrix4(o.matrixWorld)),
        n: new THREE.Vector3().fromBufferAttribute(normal, at(k)).applyMatrix3(normalMatrix).normalize(),
        color: `#${material.color.getHexString()}`,
      });
    }
  });
  return out;
}

const volume = (tris: ReturnType<typeof triangles>) => tris.reduce((s, { v }) => s + v[0]!.dot(new THREE.Vector3().crossVectors(v[1]!, v[2]!)) / 6, 0);
/** The share of triangles with area whose vertex normal is on the side the corners wind to. */
function facingOut(tris: ReturnType<typeof triangles>): number {
  const faces = tris.map(({ v, n }) => ({ f: new THREE.Vector3().crossVectors(v[1]!.clone().sub(v[0]!), v[2]!.clone().sub(v[0]!)), n })).filter((x) => x.f.length() > 1e-12);
  return faces.filter(({ f, n }) => f.dot(n) > 0).length / faces.length;
}

const readGlb = async (bytes: Uint8Array) => (await new GLTFLoader().parseAsync(bytes.slice().buffer, '')).scene;
function readObj(obj: Uint8Array, mtl: Uint8Array | null): THREE.Group {
  const loader = new OBJLoader();
  if (mtl) loader.setMaterials(new MTLLoader().parse(new TextDecoder().decode(mtl), ''));
  return loader.parse(new TextDecoder().decode(obj));
}

/** The 12 chunk-level rules of a GLB that a loader forgives and other programs do not. */
function checkContainer(bytes: Uint8Array): { json: any; bin: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.length);
  const jsonLength = view.getUint32(12, true);
  expect(jsonLength % 4).toBe(0);
  const bin = view.getUint32(20 + jsonLength, true);
  expect(bytes.length).toBe(28 + jsonLength + bin);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  expect(json.buffers[0].byteLength).toBe(bin);
  const data = bytes.slice(28 + jsonLength).buffer;
  for (const v of json.bufferViews) expect(v.byteOffset % 4 === 0 && v.byteOffset + v.byteLength <= bin).toBe(true);
  for (const mesh of json.meshes)
    for (const p of mesh.primitives) {
      const read = (i: number) => {
        const a = json.accessors[i];
        const v = json.bufferViews[a.bufferView];
        const n = a.count * (a.type === 'VEC3' ? 3 : 1);
        return a.componentType === 5126 ? new Float32Array(data, v.byteOffset, n) : new Uint32Array(data, v.byteOffset, n);
      };
      const position = json.accessors[p.attributes.POSITION];
      const xyz = read(p.attributes.POSITION);
      for (let axis = 0; axis < 3; axis++) {
        const values = Array.from(xyz).filter((_, i) => i % 3 === axis);
        expect(position.min[axis]).toBe(values.reduce((a, b) => Math.min(a, b), Infinity));
        expect(position.max[axis]).toBe(values.reduce((a, b) => Math.max(a, b), -Infinity));
      }
      expect(Array.from(read(p.indices)).reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(position.count);
    }
  return { json, bin };
}

const one = (mesh: FaceMesh, colors: (string | null)[] = []): MeshScene => ({ meshes: [modelMesh([{ mesh, colors }])], nodes: [{ name: '定位板 #1', mesh: 0 }] });

describe('real parts read by three.js (ADR 0281)', () => {
  for (const part of ['locating-plate.3dbx', 'v-block.3dbx', 'diamond-pin.3dbx']) {
    it(`${part}: GLB in metres and OBJ in mm have every triangle, the solid's volume and outward normals`, async () => {
      const shape = await golden(part);
      const mesh = kernel.mesh(shape, { relative: 1e-4, angular: 0.1 });
      const solid = kernel.massProps(shape).volume;
      const scene = one(mesh);
      expect(sceneTriangles(scene)).toBe(mesh.indices.length / 3);

      const glb = writeGlb(scene);
      checkContainer(glb);
      const fromGlb = triangles(await readGlb(glb));
      expect(fromGlb.length).toBe(mesh.indices.length / 3);
      expect(Math.abs((volume(fromGlb) * 1e9) / solid - 1)).toBeLessThan(2e-3);
      expect(facingOut(fromGlb)).toBeGreaterThan(0.999);

      const { obj, mtl } = writeObj(scene);
      expect(mtl).toBeNull();
      expect(new TextDecoder().decode(obj)).not.toContain('mtllib');
      const fromObj = triangles(readObj(obj, null));
      expect(fromObj.length).toBe(mesh.indices.length / 3);
      expect(Math.abs(volume(fromObj) / solid - 1)).toBeLessThan(2e-3);
      expect(facingOut(fromObj)).toBeGreaterThan(0.999);

      const inches = triangles(readObj(writeObj(scene, { unit: 'inch' }).obj, null));
      expect(Math.abs((volume(inches) * 25.4 ** 3) / solid - 1)).toBeLessThan(2e-3);
    });
  }
});

describe('face colors', () => {
  it('each face keeps its color in GLB and in OBJ + MTL; the others are grey', async () => {
    const shape = box(40, 30, 20);
    made.push(shape);
    const mesh = kernel.mesh(shape);
    const colors = ['#ff0000', '#0080FF', null, null, null, null];
    const scene = one(mesh, colors);
    // the color expected of a triangle: that of the face it came from, by where it is
    const key = (v: { x: number; y: number; z: number }[]) => [0, 1, 2].map((i) => Math.round(((v[i]!.x + v[i]!.y * 1000 + v[i]!.z * 1e6) * 10) / 10)).sort((a, b) => a - b).join(',');
    const want = new Map<string, string>();
    for (let r = 0; r < mesh.faceRanges.length; r += 3) {
      const [start, count, face] = [mesh.faceRanges[r]!, mesh.faceRanges[r + 1]!, mesh.faceRanges[r + 2]!];
      for (let k = start; k < start + count; k += 3) {
        const v = [0, 1, 2].map((j) => ({ x: mesh.positions[mesh.indices[k + j]! * 3]!, y: mesh.positions[mesh.indices[k + j]! * 3 + 1]!, z: mesh.positions[mesh.indices[k + j]! * 3 + 2]! }));
        want.set(key(v), (colors[face] ?? DEFAULT_MESH_COLOR).toLowerCase());
      }
    }
    const { obj, mtl } = writeObj(scene, { mtlFile: 'a b.mtl' });
    expect(new TextDecoder().decode(obj)).toContain('mtllib a_b.mtl\n');
    expect(isOwnMtl(new TextDecoder().decode(mtl!))).toBe(true);
    const glb = triangles(await readGlb(writeGlb(scene)));
    glb.forEach((t) => t.v.forEach((p) => p.multiplyScalar(1000)));
    for (const read of [triangles(readObj(obj, mtl)), glb]) {
      expect(read.length).toBe(12);
      expect(read.filter((t) => t.color === '#ff0000').length).toBe(2);
      expect(read.filter((t) => t.color === '#0080ff').length).toBe(2);
      expect(read.filter((t) => t.color === DEFAULT_MESH_COLOR).length).toBe(8);
      for (const t of read) expect(t.color).toBe(want.get(key(t.v)));
    }
  });
});

describe('an assembly: one mesh, placed more than once', () => {
  it('GLB shares the mesh; both formats put each component where it is, a mirrored part still faces out', async () => {
    const shape = box(10, 20, 30);
    const mirrored = kernel.transformed(shape, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
    made.push(shape, mirrored);
    const s = Math.SQRT1_2;
    const placed = placedParts(
      [
        { name: '塊<1>', part: 0, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } },
        { name: '塊<2>', part: 0, pose: { position: [100, 0, 0], rotation: [0, 0, s, s] } },
        { name: '鏡<1>', part: 1, pose: { position: [0, 200, 0], rotation: [0, 0, 0, 1] } },
      ],
      [],
    );
    const scene: MeshScene = {
      meshes: [shape, mirrored].map((id) => modelMesh([{ mesh: kernel.mesh(id), colors: [] }])),
      nodes: placed.map((p) => ({ name: p.path.join('/'), mesh: p.part, pose: p.pose })),
    };
    const glb = writeGlb(scene);
    expect(checkContainer(glb).json.meshes.length).toBe(2);
    expect(sceneTriangles(scene)).toBe(36);
    const roots = [await readGlb(glb), readObj(writeObj(scene).obj, null)];
    for (const [i, root] of roots.entries()) {
      const scale = i === 0 ? 1000 : 1;
      const read = triangles(root);
      read.forEach((t) => t.v.forEach((p) => p.multiplyScalar(scale)));
      expect(read.length).toBe(36);
      expect(volume(read)).toBeCloseTo(18000, 0);
      expect(facingOut(read)).toBe(1);
      const box = new THREE.Box3().setFromPoints(read.flatMap((t) => t.v));
      const original = kernel.extent(shape);
      expect(box.max.y).toBeCloseTo(200 + original.max[1], 3);
      // component 2 is the block turned 90° about z and moved 100 along x: its x runs back from 100
      expect(box.max.x).toBeCloseTo(Math.max(original.max[0], 100 - original.min[1], -original.min[0]), 3);
    }
  });
});

describe('refusals and edges', () => {
  it('nothing to draw, a wrong color and a wrong unit are said', () => {
    const empty: MeshScene = { meshes: [{ positions: [], normals: [], groups: [] }], nodes: [{ name: 'x', mesh: 0 }] };
    expect(() => writeGlb(empty)).toThrow();
    expect(() => writeObj(empty)).toThrow();
    const tri: FaceMesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 0], indices: [0, 1, 2], faceRanges: [0, 3, 0] };
    expect(() => modelMesh([{ mesh: tri, colors: ['red'] }])).toThrow();
    expect(() => writeObj(one(tri), { unit: 'cm' as never })).toThrow();
    // a zero normal is written as a unit one: glTF asks it
    checkContainer(writeGlb(one(tri)));
  });

  it('objects of the same name stay apart', async () => {
    const tri: FaceMesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], faceRanges: [0, 3, 0] };
    const scene: MeshScene = { meshes: [modelMesh([{ mesh: tri, colors: [] }])], nodes: [{ name: 'A', mesh: 0 }, { name: 'A', mesh: 0 }] };
    expect(checkContainer(writeGlb(scene)).json.nodes.map((n: { name: string }) => n.name)).toEqual(['A', 'A (2)']);
    expect(readObj(writeObj(scene).obj, null).children.map((c) => c.name)).toEqual(['A', 'A_(2)']);
  });
});
