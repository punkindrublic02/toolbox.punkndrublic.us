import * as discovery from "./discovery";
import { positions, triangles } from "./legionary";
import { identify, profile as style, type Hull } from "./shipRegistry";
export { style, type Hull };
type V = [number, number, number];
const tau = Math.PI * 2;
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: V) => v.map((n) => n / (Math.hypot(...v) || 1)) as V;
// Ship coordinates: bow +X, dorsal +Y, starboard +Z.
export function buildHull(h: Hull) {
  h = identify(h) ?? h;
  const out: number[] = [],
    kind = style(h);
  function tri(a: V, b: V, c: V, color: number, lit = 0) {
    const n = unit(cross(sub(b, a), sub(c, a)));
    for (const v of [a, b, c])
      out.push(
        ...v,
        ...n,
        (color >> 16) / 255,
        ((color >> 8) & 255) / 255,
        (color & 255) / 255,
        lit,
      );
  }
  function quad(a: V, b: V, c: V, d: V, color: number, lit = 0) {
    tri(a, b, c, color, lit);
    tri(a, c, d, color, lit);
  }
  function shell(
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    color: number,
    lit = 0,
    sides = 12,
  ) {
    const v = (i: number, j: number): V => {
      const a = (tau * i) / sides,
        b = Math.PI * (j / 6 - 0.5);
      return [
        x + rx * Math.cos(a) * Math.cos(b),
        y + ry * Math.sin(b),
        z + rz * Math.sin(a) * Math.cos(b),
      ];
    };
    for (let j = 0; j < 6; j++)
      for (let i = 0; i < sides; i++)
        quad(v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j + 1), color, lit);
  }
  function spar(a: V, b: V, w: number, d: number, color: number, lit = 0) {
    const dir = unit(sub(b, a)),
      u = unit(cross(dir, Math.abs(dir[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0])),
      v = cross(dir, u);
    const ring = (p: V) =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([i, j]) => p.map((n, k) => n + i * w * u[k] + j * d * v[k]) as V);
    const l = ring(a),
      r = ring(b);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      quad(l[i], l[j], r[j], r[i], color, lit);
    }
    quad(l[0], l[1], l[2], l[3], color, lit);
    quad(r[0], r[1], r[2], r[3], color, lit);
  }
  function beacon(x: number, y: number, z: number) {
    shell(x, y, z, 1.8, 1.25, 1.4, z < 0 ? 0xff3427 : 0x21ff99, 1, 6);
  }
  // Segmented exhaust collar around a luminous core, facing aft.
  function exhaust(x: number, y: number, z: number, r: number, color: number) {
    const point = (i: number, k: number): V => [
      x,
      y + r * k * Math.cos((i * tau) / 16),
      z + r * k * Math.sin((i * tau) / 16),
    ];
    for (let i = 0; i < 16; i++) {
      quad(
        point(i, 1),
        point(i + 1, 1),
        point(i + 1, 0.68),
        point(i, 0.68),
        i % 2 ? 0x42536b : 0x8496af,
      );
      tri(point(i, 0.68), point(i + 1, 0.68), [x - 0.6, y, z], color, 1);
    }
  }
  function disc(
    cx: number,
    y: number,
    rx: number,
    rz: number,
    inner: number,
    metal: number,
    trim: number,
  ) {
    const v = (i: number, r: number, dy: number): V => [
      cx + rx * r * Math.cos((i * tau) / 48),
      y + dy,
      rz * r * Math.sin((i * tau) / 48),
    ];
    for (let i = 0; i < 48; i++) {
      const tint = i % 4 === 0 ? metal - 0x111111 : metal;
      // Concentric armor seams, navigation strips and recessed windows.
      for (const r of [0.58, 0.72, 0.835, 0.94]) {
        if (r <= inner) continue;
        const height = (q: number) =>
          q < 0.86 ? 5 - (1.7 * (q - inner)) / (0.86 - inner) : 3.3 - (1.8 * (q - 0.86)) / 0.14;
        const a = (j: number, q: number) => v(j, q, height(q) + 0.12);
        quad(a(i, r), a(i + 0.985, r), a(i + 0.985, r + 0.012), a(i, r + 0.012), 0x26344d);
        if ((i + Math.floor(r * 100)) % 4 !== 0 && r !== 0.94)
          quad(
            a(i + 0.18, r + 0.02),
            a(i + 0.55, r + 0.02),
            a(i + 0.55, r + 0.036),
            a(i + 0.18, r + 0.036),
            i % 6 ? 0xdaefff : trim,
            1,
          );
      }
      // Ventral access plates and inset running lights.
      const underside = (j: number, r: number) =>
        v(j, r, -5 + (1.7 * (r - inner)) / (0.86 - inner) - 0.14);
      const band = inner + (0.86 - inner) * 0.56;
      quad(
        underside(i, band),
        underside(i + 1, band),
        underside(i + 1, band + 0.022),
        underside(i, band + 0.022),
        0x34485e,
      );
      if (i % 4 !== 0)
        quad(
          underside(i + 0.12, 0.79),
          underside(i + 0.63, 0.79),
          underside(i + 0.63, 0.815),
          underside(i + 0.12, 0.815),
          i % 3 ? 0xffe1ad : trim,
          0.88,
        );
      if (i === 12 || i === 36) beacon(cx, y, i === 12 ? rz : -rz);
      for (const s of [-1, 1]) {
        quad(
          v(i, inner, s * 5),
          v(i + 1, inner, s * 5),
          v(i + 1, 0.86, s * 3.3),
          v(i, 0.86, s * 3.3),
          tint,
        );
        quad(
          v(i, 0.86, s * 3.3),
          v(i + 1, 0.86, s * 3.3),
          v(i + 1, 1, s * 1.5),
          v(i, 1, s * 1.5),
          metal + 0x111111,
        );
      }
      quad(v(i, 1, 1.5), v(i + 1, 1, 1.5), v(i + 1, 1, -1.5), v(i, 1, -1.5), 0x36445a);
      if (inner)
        quad(v(i, inner, 5), v(i + 1, inner, 5), v(i + 1, inner, -5), v(i, inner, -5), 0x29334a);
      if (i % 3)
        quad(
          v(i, 1.005, 0.45),
          v(i + 0.48, 1.005, 0.45),
          v(i + 0.48, 1.005, -0.45),
          v(i, 1.005, -0.45),
          trim,
          1,
        );
    }
  }
  if (kind === "Escort" || kind === "Pathfinder") {
    const compact = kind === "Escort";
    const span = compact ? 39 : 31;
    shell(compact ? 3 : 24, 1, 0, compact ? 70 : 68, 12, span, 0x96adbd, 0, 28);
    shell(-17, -7, 0, 54, 10, 17, 0x53697c);
    shell(12, 12, 0, 17, 4, 10, 0x465e74);
    shell(16, 15, 0, 7, 2, 5, 0xc1e6ff, 0.55);
    shell(compact ? 70 : 62, compact ? 0 : -6, 0, 6, 4, 9, 0x48bbff, 0.9);
    for (const side of [-1, 1]) {
      const z = side * (compact ? 36 : 43);
      const y = compact ? 0 : 9;
      spar([-11, 0, side * 8], [-48, y, z], compact ? 19 : 8, 5, 0x667989);
      shell(-40, y, z, compact ? 40 : 49, 8, compact ? 12 : 6, 0x8398ae);
      spar([-71, y + 7, z], [-16, y + 7, z], 1.6, 0.8, 0x63deff, 1);
      shell(-3, y, z, 6, 5, 5, 0xff6c43, 1);
      exhaust(compact ? -80 : -89, y, z, 5, 0x43bbff);
      beacon(-46, y + 6, z + side * 5);
      for (let k = 0; k < 6; k++)
        shell(16 + k * 6, 9 - k * 0.36, side * (span * 0.62), 1.6, 1, 0.9, 0xffdfaa, 1);
    }
  } else if (kind === "Raptor") {
    shell(-14, 0, 0, 65, 17, 23, 0x295736);
    shell(42, 0, 0, 43, 11, 16, 0x518249);
    shell(76, -2, 0, 11, 2, 5, 0xea5221, 0.9);
    for (const side of [-1, 1]) {
      // A cambered wing with two tapered, forward-swept tips.
      const point = (i: number, edge: number, face: number): V => {
        const t = i / 16;
        return [
          -39 + 99 * t * t + edge * (22 - 20 * t),
          12 - 25 * Math.sin(t * 2.1) + face * (6 - 5 * t),
          side * (12 + 70 * Math.sin(t * 1.85)),
        ];
      };
      for (let i = 0; i < 16; i++) {
        for (const f of [-1, 1]) {
          quad(
            point(i, -1, f),
            point(i, 1, f),
            point(i + 1, 1, f),
            point(i + 1, -1, f),
            i % 4 === 0 ? 0x203c2c : 0x426742,
          );
          quad(point(i, f, -1), point(i, f, 1), point(i + 1, f, 1), point(i + 1, f, -1), 0x15291e);
        }
        spar(point(i, 0.72, 1), point(i + 1, 0.72, 1), 1, 0.7, 0x74ff42, 0.85);
      }
      spar([-64, 9, side * 15], [55, 9, side * 9], 4, 3, 0x477b43);
      spar([-50, 13, side * 15], [39, 13, side * 10], 1, 1, 0x66ff2f, 1);
      for (let j = 0; j < 5; j++)
        spar([-51 + j * 9, 15, side * 7], [-62 + j * 9, 19, side * 16], 2, 2, 0x23362d);
      exhaust(-72, 0, side * 9, 6, 0x67ff42);
    }
  } else if (kind === "Raider") {
    const light = 0x82ceff;
    const paint = 0x516278;
    shell(12, 0, 0, 67, 12, 17, paint);
    shell(47, 8, 0, 22, 6, 14, 0x263c48);
    for (const k of [-1, 1]) {
      const reach = h.art === 122 ? 65 : 52;
      const tip: V = [55, 6, k * reach];
      spar([30, 0, k * 10], tip, 11, 4, paint);
      spar([-45, 0, k * 8], tip, 8, 3, paint);
      spar([-48, 3, k * 12], [tip[0], tip[1] + 3, k * reach], 1, 1, light, 1);
      shell(...tip, 29, 5, 7, paint);
      shell(tip[0] + 27, tip[1], tip[2], 5, 3, 3, light, 1);
      shell(-51, 0, k * 17, 32, 7, 7, 0x354758);
      exhaust(-83, 0, k * 17, 6, light);
    }
  } else if (kind === "Bastion") {
    shell(0, 0, 0, 35, 44, 35, 0x536880);
    for (let i = 0; i < 8; i++) {
      const point = (j: number, r: number, y: number): V => [
        Math.cos((j * tau) / 8) * r,
        y,
        Math.sin((j * tau) / 8) * r,
      ];
      spar(point(i, 16, 4), point(i, 70, 4), 6, 5, 0x526379);
      spar(point(i, 69, 4), point(i + 1, 69, 4), 7, 9, 0x8091a3);
      spar(point(i, 76, 4), point(i + 0.7, 76, 4), 1, 1, 0xff9944, 1);
      shell(...point(i, 68, 13), 8, 10, 8, 0x384358);
    }
  } else if (kind === "Squadron") {
    for (const side of [-1, 0, 1]) {
      const x = side ? -32 : 36,
        z = side * 47;
      shell(x, 0, z, 38, 8, 12, 0x765899);
      for (const k of [-1, 1]) spar([x + 12, 0, z], [x - 33, 6, z + k * 19], 4, 2, 0xb6a3cf);
      exhaust(x - 38, 0, z, 5, 0xe277ff);
    }
  } else if (kind === "Probe" || kind === "Dreadnought") {
    const borg = kind === "Probe",
      color = borg ? 0x54ff9a : 0xff7636;
    for (let j = -3; j <= 3; j++) {
      const width = borg ? 21 : 42 - j * 5;
      spar([j * 25 - 11, 0, 0], [j * 25 + 11, 0, 0], width, 19, 0x394955);
      for (const k of [-1, 1])
        spar([j * 25 - 10, 6, k * width], [j * 25 + 6, 6, k * width], 1, 2, color, 1);
    }
    spar([-88, 0, 0], [88, 0, 0], 16, 15, 0x202e37);
    exhaust(-88, 0, 0, 11, color);
  } else if (kind === "Dauntless") {
    // Original tapered lifting body with a recessed ventral spine and swept engine pods.
    const sections = [
      [-68, 9, 5, -3],
      [-48, 17, 9, -2],
      [-19, 27, 12, 0],
      [8, 58, 13, 1],
      [43, 44, 10, 2],
      [77, 24, 6, 2],
      [96, 5, 2, 1],
    ];
    const ring = (i: number, j: number): V => {
      const [x, width, height, y] = sections[i];
      const a = (tau * j) / 32;
      return [x, y + height * Math.sin(a), width * Math.cos(a)];
    };
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < 32; j++) {
        const rim = j === 0 || j === 15 || j === 16 || j === 31;
        const panel = j === 6 || j === 9 || j === 23 || j === 24;
        const paint = rim ? 0x252932 : panel ? 0x424754 : j < 16 ? 0x686b71 : 0x353a42;
        quad(ring(i, j), ring(i, j + 1), ring(i + 1, j + 1), ring(i + 1, j), paint);
        for (const end of [0, sections.length - 1]) {
          if (i === 0)
            tri([sections[end][0], sections[end][3], 0], ring(end, j), ring(end, j + 1), 0x6887a2);
        }
      }
    }
    shell(12, 13, 0, 25, 4, 10, 0x363a40);
    shell(18, 17, 0, 8, 1.6, 5, 0x191f28, 0);
    shell(-9, -11, 0, 44, 6, 13, 0x415571);
    shell(31, -11, 0, 6, 3, 9, 0x43dfff, 1);
    for (const side of [-1, 1]) {
      spar([-10, 0, side * 21], [-57, 9, side * 34], 9, 2.4, 0x849db9);
      const z = side * 34;
      spar([-32, 7, side * 14], [10, 3, side * 55], 4, 2, 0x343942);
      spar([-4, 4, side * 40], [6, 3, side * 52], 2, 1.4, 0xff2919, 1);
      shell(8, 1, side * 56, 2, 1.5, 2, 0xff3a21, 1);
      spar([-52, 5, side * 5], [12, 15, side * 6], 2, 1.5, 0x555960);
      exhaust(-97, 9, z, 4.8, 0x58dfff);
      // Follow the tapered upper and lower surfaces with inset service strips.
      for (let i = 1; i < sections.length - 1; i++) {
        const edge = (k: number, j: number): V => {
          const [x, y, z] = ring(k, j);
          return [x, y * 1.025, z * 1.025];
        };
        for (const j of side > 0 ? [4, 28] : [12, 20]) {
          quad(edge(i, j), edge(i, j + 0.34), edge(i + 1, j + 0.34), edge(i + 1, j), 0x394f68);
          if (i < 5)
            quad(
              edge(i, j + 0.48),
              edge(i, j + 0.65),
              edge(i + 1, j + 0.65),
              edge(i + 1, j + 0.48),
              0x8597a8,
              0.12,
            );
        }
      }
      shell(-58, 9, z, 37, 6, 6, 0x272e38);
      shell(-58, 10, z + side * 4, 32, 2, 2.4, 0x42ceff, 1);
      shell(-26, 9, z, 6, 4, 4, 0x244a72, 1);
      shell(-94, 9, z, 3, 3, 3, 0x70eaff, 1);
      for (let i = 0; i < 5; i++)
        shell(3 + i * 5, 12.8 - i * 0.25, side * 14, 1.3, 0.55, 0.85, 0xfde2ac, 1);
    }
  } else if (kind === "Legionary" || kind === "Discovery") {
    const fed = kind === "Discovery";
    const xyz = atob(fed ? discovery.positions : positions),
      idx = atob(fed ? discovery.triangles : triangles);
    const read = (s: string, i: number) => s.charCodeAt(i) + 256 * s.charCodeAt(i + 1);
    const v = (i: number): V => {
      const off = read(idx, i) * 6;
      const coord = (j: number) => ((read(xyz, off + j) << 16) >> 16) / 256;
      return [coord(4), coord(2), coord(0)];
    };
    for (let i = 0; i < idx.length; i += 6) {
      const a = v(i);
      if (fed) {
        const engine = Math.abs(a[2]) > 30 && a[0] < 22;
        const band = engine && Math.abs(a[1]) < 0.65;
        const ring = Math.hypot(a[0] - 62, a[2]);
        const paint = band
          ? 0x40cfff
          : engine
            ? 0x58657a
            : a[0] > 33 && (ring < 12 || ring > 24)
              ? 0x997958
              : 0xb99c78;
        tri(a, v(i + 2), v(i + 4), paint, band ? 1 : 0);
        continue;
      }
      tri(a, v(i + 2), v(i + 4), a[1] > 8 ? 0x74a99b : Math.abs(a[2]) > 58 ? 0x426c5c : 0x477e72);
    }
  } else if (kind === "Survey") {
    const paint =
      h.faction === 2
        ? 0x897060
        : h.faction === 3
          ? 0x428774
          : h.faction === 1
            ? 0xacc6df
            : 0xa5987c;
    const pods = 2 + (Math.abs(h.art) % 3);
    spar([-78, 0, 0], [72, 0, 0], 13, 10, paint);
    shell(61, 4, 0, 27, 15, 24, paint);
    shell(69, 15, 0, 12, 5, 11, 0x425469);
    for (const side of [-1, 1]) {
      for (let i = 0; i < pods; i++) {
        const x = -66 + ((i + 0.5) * 104) / pods;
        spar([x, 0, side * 10], [x, 0, side * 37], 47 / pods, 13, paint);
        spar([x, 0, side * 36], [x, 0, side * 38], 36 / pods, 9, 0x314354);
        spar([x, 13, side * 17], [x, 13, side * 33], 2, 1, 0xefaf56);
      }
      shell(-66, 0, side * 18, 25, 9, 9, 0x435268);
      exhaust(-91, 0, side * 18, 7, 0x56dcff);
      beacon(60, 8, side * 20);
    }
  } else if (kind === "Explorer") {
    shell(20, 0, 0, 66, 14, 38, 0x91b7ce);
    shell(20, 12, 0, 29, 6, 14, 0x476982);
    for (const side of [-1, 1]) {
      spar([16, 0, side * 19], [-62, 6, side * 48], 9, 4, 0x577893);
      shell(-54, 6, side * 48, 35, 6, 7, 0x97bccd);
      exhaust(-89, 6, side * 48, 5, 0x4adaff);
    }
  } else if (["Vengeance", "Socrates", "Federation"].includes(kind)) {
    const dark = kind === "Vengeance",
      soc = kind === "Socrates",
      oval = /voyager|enterprise.d|titan/i.test(h.name);
    const metal = dark ? 0x262833 : soc ? 0x879399 : 0xb6c7da,
      trim = soc ? 0x52f9ff : 0x52baff;
    const radius = dark ? 69 : soc ? 59 : oval ? 58 : 49;
    disc(35, 6, dark ? 60 : soc ? 55 : oval ? 58 : 52, radius, dark ? 0.56 : 0, metal, trim);
    if (dark) {
      spar([30, 6, -40], [30, 6, 40], 5, 3, metal);
      for (const k of [-1, 1]) {
        spar([-14, 7, k * 18], [42, 8, k * 26], 2, 3, 0x414451);
        for (let j = 0; j < 6; j++)
          spar([7 + j * 4, 10, k * 18], [7 + j * 4, 10, k * 24], 0.9, 1, 0x85868b);
      }
      for (const s of [-1, 1]) spar([-14, 7, s * 17], [22, 7, s * 22], 3, 4, 0x243449);
    }
    if (soc) {
      disc(32, 11, 32, 33, 0.54, 0x26313b, trim);
      spar([82, 9, -8], [82, 9, 8], 4, 2, 0xb18b4f);
      for (const k of [-1, 1]) {
        spar([43, 5, k * 40], [88, 5, k * 40], 3, 2, 0x34424b);
        spar([65, 7, k * 40], [87, 7, k * 40], 1, 0.6, trim, 1);
        spar([-42, 16, k * 9], [19, 16, k * 9], 5, 2, 0x53616a);
      }
      shell(31, 13, 0, 15, 4, 14, metal);
      for (const s of [-1, 1]) {
        spar([-54, 6, 19 * s], [17, 10, 29 * s], 6, 3, metal);
        spar([-48, 9, 19 * s], [13, 13, 29 * s], 1, 0.6, trim, 1);
      }
    }
    shell(8, 10, 0, 23, 5, 10, metal);
    shell(9, 15, 0, 8, 2, 6, 0xd5eeff);
    shell(-17, -8, 0, 50, 11, 13, dark ? 0x354258 : metal);
    shell(28, -8, 0, 5, 7, 8, trim, 1);
    spar([-34, -7, 0], [7, 6, 0], 9, 5, metal);
    for (const side of [-1, 1]) {
      const z = side * (soc ? 48 : dark ? 43 : 34),
        y = soc ? 0 : dark ? 12 : 18;
      spar([-19, -6, 0], [-49, y, z], 7, 3, metal);
      spar([-30, -7, 0], [-60, y, z], 4, 2, 0x485c73);
      const nose = soc ? 32 : dark ? -10 : -22;
      shell((-92 + nose) / 2, y, z, (92 + nose) / 2, 7, soc ? 9 : 6, metal);
      spar([-83, y + 4, z], [nose - 12, y + 4, z], 3, 1.7, 0x283950);
      spar([-80, y + 5.6, z], [nose - 19, y + 5.6, z], 1.5, 0.55, trim, 1);
      for (const s of [-1, 1]) {
        spar([-75, y, z + s * 5], [nose - 15, y, z + s * 5], 1, 2, 0x1c2d42);
        spar([-72, y, z + s * 6], [nose - 19, y, z + s * 6], 0.5, 0.85, trim, 1);
      }
      for (let j = -72; j < nose - 16; j += 10)
        spar([j, y + 5, z - 4], [j, y + 5, z + 4], 0.68, 1, 0x3e516a);
      shell(nose - 4, y, z, 6, 4, 4, dark ? trim : 0xff6841, 1);
      shell(-87, y, z, 7, 4, 5, 0x30435e);
      exhaust(-94, y, z, 5, trim);
      beacon(-74, y + 6, z);
      for (let j = -43; j <= 5; j += 6) {
        const width = 13 * Math.sqrt(1 - ((j + 17) / 50) ** 2);
        shell(j, -9, side * width, 1.7, 0.65, 0.58, dark ? trim : 0xffe0ac, 0.95, 5);
      }
      if (soc) spar([-10, 4, z], [24, 5, side * 31], 5, 3, metal);
    }
  } else if (kind === "Cube" || kind === "Sphere") {
    if (kind === "Cube") spar([-52, 0, 0], [52, 0, 0], 52, 52, 0x23322d);
    else shell(0, 0, 0, 65, 65, 65, 0x42524c, 0, 32);
    for (let i = 0; i < 90; i++) {
      const a = i * 2.4,
        b = Math.acos(1 - (2 * i) / 90);
      const v = [Math.cos(a) * Math.sin(b), Math.sin(a) * Math.sin(b), Math.cos(b)];
      const scale = kind === "Cube" ? 52 / Math.max(...v.map(Math.abs)) : 64;
      const [x, y, z] = v.map((n) => n * scale);
      shell(x, y, z, 6, 2, 3, i % 4 ? 0x52615c : 0x61ff94, i % 4 ? 0 : 1, 5);
    }
  } else {
    const bird = kind === "Klingon",
      rom = kind === "Warbird",
      heavy = kind === "Battleship";
    const body = bird ? 0x697660 : rom ? 0x457e70 : heavy ? 0x687589 : 0x798ba1;
    const light = bird ? 0xff573c : rom ? 0x5bff98 : 0x4adfff;
    shell(-26, 0, 0, 51, 14, heavy ? 37 : 23, body);
    spar([-22, 0, 0], [70, 0, 0], bird ? 6 : 12, 5, body);
    shell(64, 1, 0, 23, 10, bird ? 20 : 15, body);
    shell(85, 1, 0, 4, 4, 5, light, 1);
    for (const s of [-1, 1]) {
      const tip: V = [bird ? -55 : -68, bird ? -21 : 4, s * (bird ? 78 : 61)];
      spar([-6, 2, s * 10], tip, 13, 3, body);
      spar([-52, 0, s * 9], tip, 8, 4, body);
      if (rom) spar([52, 4, 0], tip, 6, 4, body);
      if (bird) spar([-17, 4, s * 23], [-56, -16, s * 71], 3, 1.5, 0xa53c2d);
      shell(tip[0], tip[1], tip[2], 27, 5, 6, body);
      exhaust(tip[0] - 27, tip[1], tip[2], 4.5, light);
      beacon(tip[0], tip[1] + 4.8, tip[2]);
      for (let j = 0; j < 4; j++) {
        const x = 45 + j * 5;
        spar([x, 5, s * 6], [x + 2, 5, s * 6], 0.7, 0.6, light, 0.9);
      }
      shell(tip[0] + 24, tip[1], tip[2], 5, 3, 3, light, 1);
      shell(-71, 0, 13 * s, 10, 6, 6, light, 1);
    }
  }
  // Vary proportions within shared families. These dimensions are illustrative.
  const ship = identify(h);
  if (
    ship &&
    !["Discovery", "Legionary", "Vengeance", "Dauntless", "Socrates", "Cube", "Sphere"].includes(
      kind,
    )
  ) {
    const wide = [0.85, 1, 1.04, 1.09][ship.type] ?? 1;
    const sx = 0.94 + (ship.art % 13) * 0.01,
      sz = wide * (0.91 + Math.floor(ship.art / 13) * 0.014);
    const sy = ship.type === 3 ? 1.2 : ship.type === 0 ? 0.85 : 1;
    for (let i = 0; i < out.length; i += 10) {
      out[i] *= sx;
      out[i + 1] *= sy;
      out[i + 2] *= sz;
      out[i + 3] /= sx;
      out[i + 4] /= sy;
      out[i + 5] /= sz;
    }
  }
  return new Float32Array(out);
}
