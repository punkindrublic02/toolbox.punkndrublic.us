import { mkdir, writeFile } from "node:fs/promises";
import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  MeshStandardMaterial,
  Group,
  DoubleSide,
  BoxGeometry,
  Color,
} from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { buildHull } =
  require("../src/combatlog/util/hulls.ts") as typeof import("../src/combatlog/util/hulls");
const { ships } =
  require("../src/combatlog/util/shipRegistry.ts") as typeof import("../src/combatlog/util/shipRegistry");

// Binary GLTFExporter uses the browser FileReader interface for its output.
Object.assign(globalThis, {
  FileReader: class {
    result?: ArrayBuffer;
    onloadend?: () => void;
    async readAsArrayBuffer(blob: Blob) {
      this.result = await blob.arrayBuffer();
      this.onloadend?.();
    }
  },
});
await mkdir("assets/replay-models", { recursive: true });
for (const art of [159, 47, 147, 130]) {
  const ship = ships.find((s) => s.art === art)!;
  const root = new Group();
  root.name = ship.name;
  const vertices = buildHull(ship);
  const groups = new Map<string, number[]>();
  for (let i = 0; i < vertices.length; i += 30) {
    if (Math.hypot(...vertices.slice(i + 3, i + 6)) < 0.001) continue;
    const part = vertices[i + 9] > 0 ? "Lighting" : vertices[i + 1] < 0 ? "Ventral" : "Dorsal";
    const key = part + "_" + vertices[i + 9].toFixed(2);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(...vertices.slice(i, i + 30));
  }
  for (const [key, values] of groups) {
    const geo = new BufferGeometry();
    const coords: number[] = [],
      colors: number[] = [];
    for (let i = 0; i < values.length; i += 10) {
      coords.push(...values.slice(i, i + 3));
      colors.push(...values.slice(i + 6, i + 9).map((x) => x ** 2.2));
    }
    geo.setAttribute("position", new Float32BufferAttribute(coords, 3));
    geo.setAttribute("color", new Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const mat = new MeshStandardMaterial({
      side: DoubleSide,
      vertexColors: true,
      metalness: 0.35,
      roughness: 0.46,
    });
    mat.userData.light = Number(key.split("_")[1]);
    const mesh = new Mesh(geo, mat);
    mesh.name = key;
    root.add(mesh);
  }
  function plate(
    name: string,
    x: number,
    y: number,
    z: number,
    l: number,
    h: number,
    w: number,
    angle: number,
    color: number,
    power = 0,
  ) {
    const mat = new MeshStandardMaterial({
      color,
      metalness: 0.52,
      roughness: 0.37,
      emissive: power ? color : 0,
      emissiveIntensity: power,
    });
    mat.userData.light = power;
    const m = new Mesh(new BoxGeometry(l, h, w), mat);
    m.name = name;
    m.position.set(x, y, z);
    m.rotation.y = angle;
    root.add(m);
  }
  for (const side of [-1, 1]) {
    if (art === 159) {
      for (let j = 0; j < 6; j++)
        plate(
          "Shoulder louver",
          8 + j * 4,
          10 - j * 0.23,
          side * (37 - j * 1.65),
          2,
          1.5,
          9,
          -side * 0.25,
          0x27313c,
        );
      plate("Engine spine", -55, 14, side * 34, 48, 2, 4, 0, 0x364454);
      plate("Blue conduit", -55, 15.2, side * 34, 38, 0.7, 1.4, 0, 0x2995ec, 0.85);
    } else if (art === 47) {
      for (let j = 0; j < 8; j++)
        plate("Inner rim", 10 + j * 6, 11, side * (44 + j * 0.35), 4, 2, 6, 0, 0x404655);
      plate("Lower strut", -23, -11, side * 10, 48, 4, 4, side * 0.22, 0x242a32);
    } else if (art === 147) {
      for (let j = 0; j < 7; j++)
        plate("Reactor grille", -15 + j * 4, 18, side * 10, 2, 1, 8, 0, 0x182632);
      plate("Copper rail", 29, 14, side * 36, 32, 1.5, 2, 0, 0xc79151);
    } else {
      for (let j = 0; j < 6; j++)
        plate("Spine vane", -35 + j * 8, 16 - j * 0.45, side * 9, 5, 3, 13, -side * 0.48, 0x284437);
      plate("Forward emitter", 52, 11, side * 6, 21, 1.6, 2, side * 0.12, 0x85ff40, 0.85);
    }
  }
  const glb = (await new GLTFExporter().parseAsync(root, { binary: true })) as ArrayBuffer;
  await writeFile("assets/replay-models/" + ship.hullId + ".glb", new Uint8Array(glb));
  console.log(ship.name, glb.byteLength);
}

