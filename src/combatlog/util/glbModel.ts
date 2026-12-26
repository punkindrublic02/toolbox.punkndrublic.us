import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { Mesh, MeshStandardMaterial, Vector3, Matrix3, Color } from "three";

// Convert static glTF parts to the existing replay shader's vertex layout.
export async function decodeModel(bytes: ArrayBuffer) {
  const { scene } = await new GLTFLoader().parseAsync(bytes, "");
  scene.updateMatrixWorld(true);
  const result: number[] = [];
  const point = new Vector3(),
    normal = new Vector3(),
    color = new Color();
  scene.traverse((obj) => {
    if (!(obj instanceof Mesh)) return;
    const g = obj.geometry,
      m = obj.material as MeshStandardMaterial;
    if (!g.attributes.normal) g.computeVertexNormals();
    const matrix = new Matrix3().getNormalMatrix(obj.matrixWorld);
    const light = m.userData.light ?? Math.min(1, Math.max(...m.emissive.toArray()));
    const count = g.index?.count ?? g.attributes.position.count;
    for (let i = 0; i < count; i++) {
      const j = g.index ? g.index.getX(i) : i;
      point.fromBufferAttribute(g.attributes.position, j).applyMatrix4(obj.matrixWorld);
      normal.fromBufferAttribute(g.attributes.normal, j).applyNormalMatrix(matrix);
      color.copy(m.color);
      if (g.attributes.color)
        color.multiply(new Color().fromBufferAttribute(g.attributes.color, j));
      color.convertLinearToSRGB();
      result.push(
        point.x,
        point.y,
        point.z,
        normal.x,
        normal.y,
        normal.z,
        color.r,
        color.g,
        color.b,
        light,
      );
    }
  });
  if (!result.length || result.length % 30 || !result.every(Number.isFinite))
    throw Error("Invalid replay mesh");
  return new Float32Array(result);
}
