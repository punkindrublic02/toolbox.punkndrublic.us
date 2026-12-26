import type { FleetRenderer, FleetModel, Camera } from "./fleetRenderer";
import type { Hull } from "./hulls";
import type { Replay } from "./replay";
import type { Cue } from "./replayCues";
type C = CanvasRenderingContext2D;
const fmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
export const num = (v: number) => (Number.isFinite(v) ? fmt.format(v) : "-");
const tau = Math.PI * 2;
function glow(c: C, x: number, y: number, r: number, color: string) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, color.slice(0, 7) + "00");
  c.fillStyle = g;
  c.fillRect(x - r, y - r, 2 * r, 2 * r);
}
function line(c: C, x: number, y: number, u: number, v: number, color: string, width: number) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(u, v);
  c.stroke();
}
function vessel(c: C, t: number, color: string, enemy: boolean) {
  c.fillStyle = enemy ? "#925868" : "#91abc8";
  const wing = enemy ? 52 : 36;
  for (const side of [-1, 1]) {
    c.beginPath();
    c.moveTo(36, 0);
    c.lineTo(-58, side * wing);
    c.lineTo(-22, 0);
    c.fill();
    const y = side * wing;
    glow(c, -58, y, 20 + 3 * Math.sin(t * 5), color);
    line(c, -57, y, -8, y, "#536785", 10);
    line(c, -57, y, -8, y, color, 3);
  }
  line(c, -36, 0, 36, 0, "#adc0d6", 17);
  c.beginPath();
  c.ellipse(29, 0, enemy ? 25 : 38, enemy ? 15 : 29, 0, 0, tau);
  c.fillStyle = enemy ? "#b07b77" : "#b4c5d9";
  c.fill();
  c.strokeStyle = color;
  c.lineWidth = 2;
  c.stroke();
  glow(c, 25, 0, 14, color);
}
export function render(
  c: C,
  frame: Replay["frames"][number],
  p: number,
  time: number,
  labels: Map<number, string>,
  caption: string,
  weapon: string | undefined,
  result: string,
  images: Map<number, HTMLImageElement>,
  portraits: Map<number, HTMLImageElement>,
  scene?: { renderer: FleetRenderer; hulls: Map<number, Hull>; camera: Camera },
  playerShips = new Set<number>(),
  reducedMotion = false,
  cues: Cue[] = [],
) {
  const { event: e, amount, round } = frame;
  const hit = "target" in e,
    repair = "hull_repaired" in e,
    crit = "crit" in e && e.crit;
  const fleet = p < 0.46 ? frame.before : frame.after;
  const target = hit ? e.target : e.ship;
  const colors = ["#49ddff", "#ff866c"];
  const t = reducedMotion ? 0 : time / 1000;
  c.fillStyle = "#050c1c";
  c.fillRect(0, 0, 1200, 660);
  glow(c, 260, 280, 660, "#13498970");
  glow(c, 930, 380, 530, "#732e574d");
  for (let i = 1; i < 460; i++) {
    c.fillStyle = i % 6 ? "#a5c9fd66" : "#def2ffbb";
    c.fillRect((i * 771.39 + t * ((i % 4) + 1)) % 1200, (i * i * 12.376) % 660, i % 6 ? 1 : 2, 1.5);
  }
  function text(
    s: string,
    x: number,
    y: number,
    size: number,
    color = "#e6f4ff",
    align: CanvasTextAlign = "center",
    width = 1100,
  ) {
    c.font = "600 " + size + "px system-ui";
    c.textAlign = align;
    c.textBaseline = "middle";
    c.fillStyle = color;
    c.fillText(s, x, y, width);
  }
  const elevation = Math.sin(scene?.camera.pitch ?? 0.8);
  const phase = (scene?.camera.yaw ?? 0) + t * 0.28;
  for (const r of [100, 170, 240]) {
    c.beginPath();
    c.ellipse(600, 302, r, r * 0.8 * Math.abs(elevation), 0, 0, tau);
    c.strokeStyle = "#75beff21";
    c.lineWidth = 1;
    c.stroke();
  }
  const models: FleetModel[] = [];
  const points = new Map<number, number[]>();
  for (const side of [0, 1]) {
    const group = fleet.filter((s) => s.side === (side ? "target" : "initiator"));
    const color = colors[side],
      anchor = side ? 1168 : 32,
      align = side ? "right" : "left";
    text(side ? "TARGET" : "INITIATOR", anchor, 40, 17, color, align);
    text(num(group.reduce((a, b) => a + b.dealt, 0)) + " dealt", anchor, 69, 22, "#fff", align);
    const gap = 442 / Math.max(group.length, 1);
    group.forEach((s, i) => {
      const y = 88 + gap * (i + 0.5),
        lane = (i + 0.5) / group.length - 0.5;
      const angle = phase + side * Math.PI + lane * 2.45;
      const depth = -Math.sin(angle) * Math.cos(scene?.camera.pitch ?? 0.8);
      const x = 600 - 240 * Math.cos(angle);
      const sy =
        302 -
        192 * Math.sin(angle) * elevation +
        (side ? 1 : -1) * (48 + lane * 75) * (1 - Math.abs(elevation));
      const heading = Math.PI / 2 - angle;
      points.set(s.id, [x, sy]);
      const active = s.id === e.ship || s.id === target;
      const lost = s.hull === 0 || (s.hull < 0 && s.maxHull > 0);
      const k = Math.min(1, gap / 102);
      c.save();
      c.translate(anchor, y);
      c.scale(k, k);
      const portrait = portraits.get(s.id);
      if (portrait && gap > 135) {
        const size = Math.min(132, gap - 105),
          offset = side ? -size : 0;
        c.translate(0, Math.max(0, (size + 94 - gap / 2) / 2));
        c.save();
        c.beginPath();
        c.roundRect(offset, -size - 46, size, size, 10);
        c.clip();
        c.drawImage(portrait, offset, -size - 46, size, size);
        c.restore();
        c.strokeStyle = color;
        c.lineWidth = 1.5;
        c.stroke();
      }
      text(labels.get(s.id) || "Ship", 0, -21, 18, active ? "#fff" : "#aec2da", align, 208);
      const start = side ? -205 : 0;
      [s.shield, s.hull].forEach((hp, j) => {
        const max = j ? s.maxHull : s.maxShield;
        const a = j ? "#56e0ad" : "#54aaff";
        const barY = j * 13 - 7;
        line(c, start, barY, start + 205, barY, "#243752", 6);
        if (max > 0 && hp > 0)
          line(c, start, barY, start + 205 * Math.min(1, hp / max), barY, a, 6);
        if (hit && s.id === target && p >= 0.46 && max > 0) {
          const prev = frame.before.find((b) => b.id === s.id);
          const old = j ? prev?.hull : prev?.shield;
          if (old != null && old > hp) {
            c.globalAlpha = Math.max(0, (1 - p) / 0.54);
            line(
              c,
              start + 205 * Math.max(0, hp / max),
              barY,
              start + 205 * Math.min(1, old / max),
              barY,
              j ? "#ff8346" : "#bcfaff",
              7,
            );
            c.globalAlpha = 1;
          }
        }
      });
      text(
        lost ? "DESTROYED" : "S " + num(s.shield) + "   H " + num(s.hull),
        0,
        30,
        15,
        lost ? "#ff9378" : "#c2d6ec",
        align,
        205,
      );
      text(num(s.dealt) + " dealt", 0, 49, 14, color, align, 205);
      c.restore();
      if (!lost) {
        const size = scene ? Math.min(1.06, gap / 220) * (1 + depth * 0.15) : k;
        models.push({ id: s.id, x, y: sy, heading, enemy: !!side, size });
        if (active) glow(c, x, sy, 125 * size, color + "38");
      }
    });
  }
  if (!scene || !scene.renderer.draw(c, models, scene.hulls, scene.camera, t)) {
    for (const m of models) {
      c.save();
      c.translate(m.x, m.y);
      c.rotate(Math.atan2(Math.sin(m.heading!) * elevation, Math.cos(m.heading!)));
      c.scale(m.size, m.size);
      const art = images.get(m.id);
      if (art) {
        const scale = Math.min(165 / art.naturalWidth, 148 / art.naturalHeight),
          w = art.naturalWidth * scale,
          h = art.naturalHeight * scale;
        c.drawImage(art, -w / 2, -h / 2, w, h);
      } else vessel(c, t, colors[m.enemy ? 1 : 0], m.enemy);
      c.restore();
    }
  }
  if (hit && amount > 0 && playerShips.has(target) && p >= 0.46 && p < 0.96) {
    const [tx, ty] = points.get(target) ?? [600, 300];
    c.save();
    if (!reducedMotion) {
      c.globalAlpha = Math.pow(1 - (p - 0.46) / 0.5, 1.4);
      glow(c, tx, ty, 155, "#ff1428cf");
      c.strokeStyle = "#ff273b";
      c.lineWidth = 8;
      c.strokeRect(4, 4, 1192, 652);
    }
    c.globalAlpha = 1;
    c.fillStyle = "#981326";
    c.fillRect(511, 62, 178, 30);
    text("RED ALERT", 600, 78, 18, "#fff");
    c.restore();
  }
  const a = points.get(e.ship),
    b = points.get(target);
  const shield = "damage_taken_shield" in e ? e.damage_taken_shield : 0;
  const hull =
    "damage_taken_hull" in e
      ? e.damage_taken_hull
      : "damage_taken_hhp" in e
        ? e.damage_taken_hhp
        : 0;
  if (a && b) {
    const [x, y] = a,
      [u, v] = b;
    const color = repair
      ? "#55efaf"
      : "damage_taken_hhp" in e
        ? "#ff783d"
        : weapon === "KINETIC"
          ? "#ff8346"
          : "#8aeaff";
    const angle = Math.atan2(y - v, x - u);
    const radius = scene ? 108 : 76;
    if ("damage_taken_hull" in e && p < 0.65) {
      const dx = u - x,
        dy = v - y,
        distance = Math.hypot(dx, dy);
      c.save();
      c.translate(x, y);
      c.rotate(Math.atan2(dy, dx));
      const muzzle = Math.min(scene ? 90 : 43, distance * 0.25);
      const end =
        distance -
        Math.min(
          distance * 0.35,
          shield > 0 ? radius * Math.hypot(Math.cos(angle), 0.72 * Math.sin(angle)) : radius * 0.33,
        );
      if (weapon === "ENERGY") {
        const pulse = 1 + Math.sin(42 * p) * 0.18;
        c.globalAlpha = Math.min(1, p * 18, (0.65 - p) * 6);
        c.shadowColor = color;
        c.shadowBlur = 18;
        line(c, muzzle, 0, end, 0, color + "55", 14 * pulse);
        line(c, muzzle, 0, end, 0, color, 6 * pulse);
        line(c, muzzle, 0, end, 0, "#ffffff", 2.5);
        glow(c, muzzle, 0, 23, color);
        glow(c, end, 0, 34 * pulse, color);
      } else if (p < 0.46) {
        const pos = muzzle + ((end - muzzle) * p) / 0.46;
        c.translate(pos, 0);
        const plume = c.createLinearGradient(-55, 0, 0, 0);
        plume.addColorStop(0, color + "00");
        plume.addColorStop(1, color);
        c.fillStyle = plume;
        c.fillRect(-55, -3, 55, 6);
        glow(c, 0, 0, 30, color);
        c.fillStyle = color;
        c.beginPath();
        c.ellipse(0, 0, 14, 8, 0, 0, tau);
        c.fill();
        c.fillStyle = "#fff9d6";
        c.beginPath();
        c.ellipse(2, 0, 9, 4.5, 0, 0, tau);
        c.fill();
      }
      c.restore();
    }
    if (!hit || p >= 0.46) {
      const q = hit ? (p - 0.46) / 0.54 : p,
        dead = hit && e.remaining_hull <= 0;
      const progress = reducedMotion ? 0.35 : q;
      const hx = u + Math.cos(angle) * radius * 0.33,
        hy = v + Math.sin(angle) * radius * 0.33;
      c.save();
      c.globalAlpha = 1 - q;
      if (shield > 0) {
        const rx = radius + 18 * progress,
          ry = rx * 0.72;
        const theta = Math.atan2(Math.sin(angle) / 0.72, Math.cos(angle));
        glow(c, u + rx * Math.cos(theta), v + ry * Math.sin(theta), 55, "#76ecff");
        c.beginPath();
        c.ellipse(u, v, rx, ry, 0, 0, tau);
        c.fillStyle = "#389cff30";
        c.fill();
        c.strokeStyle = "#59bcff";
        c.lineWidth = 2;
        c.stroke();
        c.beginPath();
        const spread = 0.25 + progress * 2.6;
        c.ellipse(u, v, rx, ry, 0, theta - spread, theta + spread);
        c.strokeStyle = "#c4faff";
        c.lineWidth = 6;
        c.stroke();
      }
      if (!hit) {
        glow(c, u, v, 80, color);
        c.beginPath();
        c.ellipse(u, v, radius, radius * 0.72, 0, 0, tau);
        c.strokeStyle = color;
        c.lineWidth = 3;
        c.stroke();
      }
      if (hull > 0) {
        glow(c, hx, hy, dead ? 155 * (progress + 0.45) : 52, "#ff5722");
        glow(c, hx, hy, 22, "#fff1ab");
        for (let i = 0; i < (dead ? 60 : 18); i++) {
          const d = (20 + (i % 11) * 10) * progress * (dead ? 1.7 : 1),
            dx = Math.cos(i * 4),
            dy = Math.sin(i * 4);
          line(
            c,
            hx + d * dx,
            hy + d * dy,
            hx + (d + 6) * dx,
            hy + (d + 6) * dy,
            i % 2 ? "#ffc97c" : "#ff652b",
            2,
          );
        }
      }
      c.restore();
      const labelX = u + (u > 600 ? -100 : 100),
        labelY = Math.max(121, v - 45 - 24 * progress);
      if (shield > 0) text("SHIELD −" + num(shield), labelX, labelY, 18, "#83deff");
      if (hull > 0) text("HULL −" + num(hull), labelX, labelY + (shield ? 22 : 0), 18, "#ffad75");
      if (repair) text("+" + num(amount), labelX, labelY, 21, color);
    }
  }
  if (!hit || p >= 0.46) {
    const q = reducedMotion ? 0.4 : hit ? (p - 0.46) / 0.54 : p;
    const rows = new Map<number, number>();
    for (const cue of cues) {
      const point = points.get(cue.ship);
      if (!point) continue;
      const [x, y] = point,
        row = rows.get(cue.ship) ?? 0;
      rows.set(cue.ship, row + 1);
      c.save();
      const tint =
        cue.name === "MORALE" ? "#54ffce" : cue.name === "BURNING" ? "#ff962f" : "#ff586d";
      if (cue.name === "MORALE") {
        for (let i = 0; i < 3; i++) {
          const h = y + 24 - 50 * q - i * 13;
          line(c, x - 24, h, x, h - 12, tint, 4);
          line(c, x, h - 12, x + 24, h, tint, 4);
        }
      } else if (cue.name === "BURNING") {
        for (let i = 0; i < 15; i++) {
          const life = (q * 1.6 + i * 0.37) % 1;
          const fx = x + Math.sin(i * 7) * 34 + Math.cos(i + life * 5) * 6;
          glow(c, fx, y - life * 56, 23 - life * 16, life < 0.4 ? "#ffda56" : "#ff561a");
        }
      } else {
        for (let i = 0; i < 6; i++) {
          const h = y + (i % 2 ? 9 : -9);
          line(c, x - 36 + i * 12, h, x - 24 + i * 12, 2 * y - h, tint, 4);
          glow(c, x - 36 + i * 12, h - q * 38, 12, tint);
        }
      }
      const base = Math.min(515 - 22 * (cues.length - 1), y + 71) + row * 22;
      c.fillStyle = "#071326ef";
      c.fillRect(x - 74, base - 11, 148, 22);
      text(cue.name, x, base, 16, tint);
      c.restore();
    }
  }
  text(result || "ROUND  " + String(round).padStart(2, "0"), 600, 49, 24, "#f3faff", "center", 550);
  c.fillStyle = "#061025ef";
  c.fillRect(0, 540, 1200, 120);
  line(c, 26, 540, 1174, 540, "#395574", 1);
  text(
    (labels.get(e.ship) || "Ship " + e.ship) +
      (hit ? "   →   " + (labels.get(target) || target) : ""),
    600,
    572,
    18,
    "#9cbadc",
  );
  text(caption, 600, 609, 25, crit ? "#ffce69" : "#ffffff");
  if (hit)
    text(
      "HULL  " +
        num(hull) +
        "     SHIELD  " +
        num(shield) +
        "     MITIGATED  " +
        num(frame.mitigated),
      600,
      640,
      16,
      "#91c6ec",
    );
}
