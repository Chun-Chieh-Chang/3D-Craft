/**
 * OBJ and GLB output (ADR 0281): triangle meshes with vertex normals and the face colors of the part (C14.2), for rendering, web viewers and AR.
 * Both are written from the same scene: meshes (each part or body once), and the nodes that place them.
 */
import { t } from '@3db/i18n';
import { STL_UNIT_MM, transformPoint, type Pose, type StlUnit } from '@3db/model';

/** The color of a face nothing was chosen for: the grey bodies are drawn in. */
export const DEFAULT_MESH_COLOR = '#bcc3cc';

/** A mesh as the kernel gives it: `faceRanges` is (start index, index count, face) for each face. */
export interface FaceMesh {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  indices: ArrayLike<number>;
  faceRanges: ArrayLike<number>;
}

/** Triangles with one normal a vertex, grouped by color ("#rrggbb", or null where none was chosen). */
export interface ModelMesh {
  positions: number[];
  normals: number[];
  groups: { color: string | null; indices: number[] }[];
}

/** Meshes (mm, y up) and where they are: a node without a pose is where its mesh is. */
export interface MeshScene {
  meshes: ModelMesh[];
  nodes: { name: string; mesh: number; pose?: Pose }[];
}

/** One mesh of these (the bodies of a part), each triangle in the group of its face's color: `colors[i]` is that of face i of that body. */
export function modelMesh(bodies: readonly { mesh: FaceMesh; colors: readonly (string | null)[] }[]): ModelMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const groups = new Map<string | null, number[]>();
  for (const { mesh, colors } of bodies) {
    const base = positions.length / 3;
    for (let i = 0; i < mesh.positions.length; i++) {
      positions.push(mesh.positions[i]!);
      normals.push(mesh.normals[i]!);
    }
    for (let r = 0; r + 2 < mesh.faceRanges.length; r += 3) {
      const [start, count, face] = [mesh.faceRanges[r]!, mesh.faceRanges[r + 1]!, mesh.faceRanges[r + 2]!];
      const color = colors[face]?.toLowerCase() ?? null;
      if (color !== null && !/^#[0-9a-f]{6}$/.test(color)) throw new Error(`not a #rrggbb color: ${color}`);
      let into = groups.get(color);
      if (!into) groups.set(color, (into = []));
      for (let k = start; k < start + count; k++) into.push(base + mesh.indices[k]!);
    }
  }
  return { positions, normals, groups: [...groups].filter(([, indices]) => indices.length > 0).map(([color, indices]) => ({ color, indices })) };
}

/** The nodes that have triangles; a scene with none is refused. */
function drawn(scene: MeshScene): MeshScene['nodes'] {
  const nodes = scene.nodes.filter((n) => scene.meshes[n.mesh]!.groups.length > 0);
  if (nodes.length === 0) throw new Error(t('export.meshNothing'));
  return nodes;
}

/** How many triangles the scene shows: those of a mesh placed twice count twice. */
export function sceneTriangles(scene: MeshScene): number {
  return scene.nodes.reduce((n, node) => n + scene.meshes[node.mesh]!.groups.reduce((k, g) => k + g.indices.length / 3, 0), 0);
}

const unitNormal = (x: number, y: number, z: number): [number, number, number] => {
  const length = Math.hypot(x, y, z);
  return length > 1e-12 ? [x / length, y / length, z / length] : [0, 0, 1]; // a vertex of triangles without area has no normal of its own
};

/** Names in a file that must tell its objects apart: the second of a name gets " (2)". */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((name) => {
    let out = name;
    for (let k = 2; seen.has(out); k++) out = `${name} (${k})`;
    seen.add(out);
    return out;
  });
}

/** A name or file name as OBJ may hold it: its keywords are split at blanks, so none. */
export const objName = (name: string): string => name.trim().replace(/[\s#]+/g, '_') || '3D-Builder';

const MARK = '# 3D-Builder';
/** Whether a material file was written by this program, so that writing it again replaces nothing of someone else's. */
export const isOwnMtl = (text: string): boolean => text.startsWith(MARK);

/**
 * Wavefront OBJ: an object a node, `v` and `vn` for each vertex, `f v//vn` counter-clockwise seen from outside, in millimetres (the default) or inches
 * (OBJ does not say which). Colors go into the material file `mtlFile`, only when some face has one: null otherwise, and the OBJ names no file.
 */
export function writeObj(scene: MeshScene, options: { unit?: StlUnit; mtlFile?: string } = {}): { obj: Uint8Array; mtl: Uint8Array | null } {
  const unit = options.unit ?? 'mm';
  const scale = STL_UNIT_MM[unit];
  if (!scale) throw new Error(t('stl.badUnit', { unit: String(unit) }));
  const nodes = drawn(scene);
  const colored = nodes.some((n) => scene.meshes[n.mesh]!.groups.some((g) => g.color !== null));
  const material = (color: string | null) => (color === null ? 'default' : `color_${color.slice(1)}`);
  const used = new Set<string | null>();
  const num = (x: number) => String(Number(x.toFixed(8)) + 0); // + 0: no "-0"
  const names = uniqueNames(nodes.map((n) => objName(n.name))).map(objName);
  const lines = [`${MARK} OBJ (${unit}, y up)`];
  if (colored) lines.push(`mtllib ${objName(options.mtlFile ?? 'materials.mtl')}`);
  let base = 1; // OBJ counts vertices from 1, over the whole file
  nodes.forEach((node, at) => {
    const mesh = scene.meshes[node.mesh]!;
    const { pose } = node;
    const turn: Pose | undefined = pose && { position: [0, 0, 0], rotation: pose.rotation };
    lines.push(`o ${names[at]}`);
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const xyz = pose ? transformPoint(pose, [p[i]!, p[i + 1]!, p[i + 2]!]) : [p[i]!, p[i + 1]!, p[i + 2]!];
      lines.push(`v ${num(xyz[0]! / scale)} ${num(xyz[1]! / scale)} ${num(xyz[2]! / scale)}`);
    }
    const n = mesh.normals;
    for (let i = 0; i < n.length; i += 3) {
      const unit3 = unitNormal(n[i]!, n[i + 1]!, n[i + 2]!);
      const xyz = turn ? transformPoint(turn, unit3) : unit3;
      lines.push(`vn ${num(xyz[0]!)} ${num(xyz[1]!)} ${num(xyz[2]!)}`);
    }
    for (const g of mesh.groups) {
      if (colored) {
        used.add(g.color);
        lines.push(`usemtl ${material(g.color)}`);
      }
      for (let k = 0; k < g.indices.length; k += 3) {
        const [a, b, c] = [g.indices[k]! + base, g.indices[k + 1]! + base, g.indices[k + 2]! + base];
        lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
      }
    }
    base += p.length / 3;
  });
  lines.push('');
  const encoder = new TextEncoder();
  if (!colored) return { obj: encoder.encode(lines.join('\n')), mtl: null };
  const mtl = [`${MARK} materials`];
  for (const color of used) {
    const hex = color ?? DEFAULT_MESH_COLOR;
    const kd = [1, 3, 5].map((i) => num(parseInt(hex.slice(i, i + 2), 16) / 255));
    mtl.push(`newmtl ${material(color)}`, `Kd ${kd.join(' ')}`, 'illum 2', '');
  }
  return { obj: encoder.encode(lines.join('\n')), mtl: encoder.encode(mtl.join('\n')) };
}

/** An sRGB channel (what "#rrggbb" holds) as the linear value glTF asks of a color factor. */
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** glTF is in metres. */
const GLTF_SCALE = 1000;

/**
 * Binary glTF 2.0 (GLB): one file with the meshes, their normals, one material a color, and the nodes. As glTF requires, in metres with y up (the
 * model's up). A mesh several nodes use is written once.
 */
export function writeGlb(scene: MeshScene): Uint8Array {
  const nodes = drawn(scene);
  const chunks: ArrayBufferView[] = [];
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const materials: object[] = [];
  const materialAt = new Map<string, number>();
  let length = 0;
  const accessor = (data: Float32Array | Uint32Array, type: 'VEC3' | 'SCALAR', target: number, extra: object = {}): number => {
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: data.byteLength, target });
    chunks.push(data);
    length += data.byteLength; // floats and uint32: every view starts on a multiple of 4
    accessors.push({ bufferView: bufferViews.length - 1, componentType: data instanceof Float32Array ? 5126 : 5125, count: data.length / (type === 'VEC3' ? 3 : 1), type, ...extra });
    return accessors.length - 1;
  };
  const material = (color: string | null): number => {
    const hex = color ?? DEFAULT_MESH_COLOR;
    let at = materialAt.get(hex);
    if (at === undefined) {
      at = materials.length;
      materials.push({
        name: hex,
        pbrMetallicRoughness: { baseColorFactor: [...[1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255)), 1], metallicFactor: 0, roughnessFactor: 0.6 },
        doubleSided: true, // a surface body has one side only
      });
      materialAt.set(hex, at);
    }
    return at;
  };

  const meshes: object[] = [];
  const meshAt = new Map<number, number>();
  const meshOf = (index: number, name: string): number => {
    let at = meshAt.get(index);
    if (at !== undefined) return at;
    const mesh = scene.meshes[index]!;
    const positions = Float32Array.from(mesh.positions, (x) => x / GLTF_SCALE);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3]!, positions[i]!);
      max[i % 3] = Math.max(max[i % 3]!, positions[i]!);
    }
    const normals = new Float32Array(mesh.normals.length);
    for (let i = 0; i < normals.length; i += 3) normals.set(unitNormal(mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!), i);
    const attributes = { POSITION: accessor(positions, 'VEC3', 34962, { min, max }), NORMAL: accessor(normals, 'VEC3', 34962) };
    at = meshes.length;
    meshes.push({ name, primitives: mesh.groups.map((g) => ({ attributes, indices: accessor(Uint32Array.from(g.indices), 'SCALAR', 34963), material: material(g.color) })) });
    meshAt.set(index, at);
    return at;
  };

  const names = uniqueNames(nodes.map((n) => n.name));
  const gltfNodes = nodes.map((node, i) => ({
    name: names[i],
    mesh: meshOf(node.mesh, names[i]!),
    ...(node.pose ? { translation: node.pose.position.map((x) => x / GLTF_SCALE), rotation: [...node.pose.rotation] } : {}),
  }));
  const json = new TextEncoder().encode(
    JSON.stringify({ asset: { version: '2.0', generator: '3D-Builder' }, scene: 0, scenes: [{ nodes: gltfNodes.map((_, i) => i) }], nodes: gltfNodes, meshes, materials, accessors, bufferViews, buffers: [{ byteLength: length }] }),
  );

  const jsonLength = Math.ceil(json.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(json, 20);
  view.setUint32(20 + jsonLength, length, true);
  view.setUint32(24 + jsonLength, 0x004e4942, true); // "BIN\0"
  let write = 28 + jsonLength;
  for (const c of chunks) {
    out.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), write);
    write += c.byteLength;
  }
  return out;
}
