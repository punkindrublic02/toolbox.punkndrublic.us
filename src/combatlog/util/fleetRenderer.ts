import { buildHull, type Hull, style } from "./hulls";
export type Camera = { yaw: number; pitch: number; zoom: number };
export type FleetModel = {
  id: number;
  x: number;
  y: number;
  size: number;
  heading?: number;
  enemy: boolean;
};
const vs = `
attribute vec3 pos,normal,paint;
attribute float light;
uniform vec4 pose;
uniform vec2 center;
varying vec3 n,base,localPos;
varying float emission;
void main(){
 float a=pose.x,b=pose.y;
 mat3 yaw=mat3(cos(a),0.,-sin(a),0.,1.,0.,sin(a),0.,cos(a));
 mat3 tilt=mat3(1.,0.,0.,0.,cos(b),sin(b),0.,-sin(b),cos(b));
 mat3 rot=tilt*yaw;
 vec3 p=rot*pos; n=rot*normal;
 base=paint;emission=light;localPos=pos;
 float w=1.-p.z/520.;
 gl_Position=vec4(center*w+p.xy*pose.z/vec2(600.,330.),-p.z/240.,w);
}`;
const fs = `
precision mediump float;
uniform vec4 finishColor;
varying vec3 n,base,localPos;
varying float emission;
void main(){
 // Object-space plating stays fixed to the hull as the camera turns.
 vec3 N=n*inversesqrt(max(dot(n,n),0.0001));
 if(N.z<0.)N=-N;
 vec3 L=normalize(vec3(-.45,.85,.55));
 float key=max(0.,dot(N,L));
 float fill=max(0.,dot(N,normalize(vec3(.7,-.5,.4))));
 float rim=pow(max(0.,1.-abs(N.z)),2.);
 float spec=pow(max(0.,dot(N,normalize(L+vec3(0.,0.,1.)))),30.);
 vec2 uv=vec2(localPos.x,abs(localPos.z)+localPos.y*.65)/vec2(15.,8.);
 uv.x+=.5*mod(floor(uv.y),2.);
 vec2 edge=abs(fract(uv)-.5);
 float seam=smoothstep(.425,.5,max(edge.x,edge.y));
 float plate=fract(dot(floor(uv),vec2(.37,.61)));
 vec3 painted=mix(base,finishColor.rgb*(.42+dot(base,vec3(.3,.6,.1))),finishColor.a);
 vec3 metal=painted*(.96+.09*plate-.15*seam);
 vec3 col=metal*(vec3(.30,.34,.43)+vec3(.79,.76,.69)*key+vec3(.16,.21,.30)*fill);
 col+=vec3(.19,.38,.64)*rim+.19*spec;
 gl_FragColor=vec4(mix(col,base*1.18+vec3(.04),emission),1.);
}`;
import { identify } from "./shipRegistry";
const modelIds = new Set([754460943, 782228494, 2066570441, 3682502332]);
export function createFleetRenderer(onChange: () => void = () => {}) {
  const loaded = new Map<number, Float32Array>();
  const requested = new Set<number>();
  const controller = new AbortController();
  async function load(id: number) {
    requested.add(id);
    try {
      const response = await fetch("/replay-models/" + id + ".glb", { signal: controller.signal });
      if (!response.ok) throw Error(String(response.status));
      const { decodeModel } = await import("./glbModel");
      const model = await decodeModel(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      loaded.set(id, model);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn("Using fallback for hull", id, error);
    }
    onChange();
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1800;
  canvas.height = 990;
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;
  const program = gl.createProgram()!;
  function shader(type: number, src: string) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(s) || "Shader failed");
    gl.attachShader(program, s);
    gl.deleteShader(s);
  }
  shader(gl.VERTEX_SHADER, vs);
  shader(gl.FRAGMENT_SHADER, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(gl.getProgramInfoLog(program) || "Program failed");
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  const finish = gl.getUniformLocation(program, "finishColor");
  const buffers = new Map<string, { buffer: WebGLBuffer; count: number }>();
  const attrs = ["pos", "normal", "paint", "light"].map((k) => gl.getAttribLocation(program, k));
  const center = gl.getUniformLocation(program, "center"),
    pose = gl.getUniformLocation(program, "pose");
  return {
    hasModel(h: Hull) {
      return loaded.has(identify(h)?.hullId);
    },
    draw(
      ctx: CanvasRenderingContext2D,
      fleet: FleetModel[],
      hulls: Map<number, Hull>,
      cam: Camera,
      time: number,
    ) {
      if (gl.isContextLost()) return false;
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      for (const [i, item] of fleet.entries()) {
        const h = hulls.get(item.id);
        if (!h) continue;
        const tint = /^#[0-9a-f]{6}$/i.test(h.tint ?? "") ? parseInt(h.tint.slice(1), 16) : null;
        gl.uniform4f(
          finish,
          (tint >> 16) / 255,
          ((tint >> 8) & 255) / 255,
          (tint & 255) / 255,
          tint === null ? 0 : 0.72,
        );
        const id = identify(h)?.hullId;
        if (modelIds.has(id) && !requested.has(id)) void load(id);
        const model = loaded.get(id);
        const key = model ? "glb:" + id : style(h) + ":" + (h.hullId || h.art) + ":" + h.name;
        let mesh = buffers.get(key);
        if (!mesh) {
          const data = model ?? buildHull(h),
            buffer = gl.createBuffer()!;
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
          mesh = { buffer, count: data.length / 10 };
          buffers.set(key, mesh);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffer);
        attrs.forEach((a, j) => {
          gl.enableVertexAttribArray(a);
          gl.vertexAttribPointer(a, j === 3 ? 1 : 3, gl.FLOAT, false, 40, j * 12);
        });
        gl.uniform2f(center, item.x / 600 - 1, 1 - item.y / 330);
        const yaw =
          (item.heading ?? cam.yaw + (item.enemy ? Math.PI : 0)) + 0.18 * Math.sin(time * 0.61 + i);
        gl.uniform4f(
          pose,
          yaw,
          cam.pitch + 0.09 * Math.cos(time * 0.76 + i),
          item.size * cam.zoom,
          0,
        );
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }
      ctx.drawImage(canvas, 0, 0, 1200, 660);
      return true;
    },
    dispose() {
      controller.abort();
      loaded.clear();
      buffers.forEach((m) => gl.deleteBuffer(m.buffer));
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
export type FleetRenderer = ReturnType<typeof createFleetRenderer>;
