import { identify, modelLabel, hostileFor, finishKey } from "../util/shipRegistry";
import { statusCues } from "../util/replayCues";
import { createFleetRenderer, type FleetRenderer } from "../util/fleetRenderer";
import { style as hullStyle, type Hull } from "../util/hulls";
import { CombatAssetLabel } from "./CombatAssetLabel";
import { shipAssetById, resolveShipAsset } from "../../util/gameAssets";
import * as React from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import {
  getShipName,
  lookupBattleLogAbility,
  lookupComponent,
  getWeaponDamageType,
  type CombatLogParsedData,
  type RawCombatLog,
  type GameData,
} from "../util/combatLog";
import type { ShipComponentWeapon } from "../../util/gameData";
import { makeReplay, frameAt } from "../util/replay";
import { render, num } from "../util/replayScene";
import type { CombatLogRoundEventAbility } from "../util/battleLog";

export function BattleReplay({
  parsedData,
  input,
  data,
  obs = false,
  battleId,
  onLoop,
}: {
  battleId?: string | number;
  onLoop?: () => Promise<void>;
  parsedData: CombatLogParsedData;
  input: RawCombatLog;
  data: GameData;
  obs?: boolean;
}) {
  const [modelVersion, modelChanged] = React.useReducer((n: number) => n + 1, 0);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const [playing, play] = React.useState(
    obs || !matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [speed, setSpeed] = React.useState(1);
  const [time, seek] = React.useState(0);
  const [clean, setClean] = React.useState(obs);
  const [message, setMessage] = React.useState("");
  const log = React.useMemo(
    () => makeReplay(parsedData.battleLog, parsedData.allShips),
    [parsedData],
  );
  const { frames, total } = log;
  const [preferred, setPreferred] = React.useState(
    () => localStorage.getItem("replay.player") || "",
  );
  const players = React.useMemo(
    () => new Map(parsedData.allShips.map((s) => [s.playerId, s.displayName])),
    [parsedData],
  );
  const player = players.has(preferred) ? preferred : input.initiator_id;
  const playerShips = React.useMemo(
    () =>
      new Set(
        parsedData.allShips
          .filter((s) => (players.has(player) ? s.playerId === player : s.side === "initiator"))
          .map((s) => s.shipId),
      ),
    [parsedData, players, player],
  );
  const labels = React.useMemo(
    () =>
      new Map(
        parsedData.allShips.map((s) => [
          s.shipId,
          getShipName(s, input, data) + " · " + s.displayName,
        ]),
      ),
    [parsedData, input, data],
  );
  const [finishes, refreshFinishes] = React.useReducer((n) => n + 1, 0);
  function changeFinish(key: string, value: string) {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    refreshFinishes();
  }
  const roster = React.useMemo(
    () =>
      parsedData.allShips.map((s) => {
        const hull =
          s.fleetData.hull_ids?.[s.infoIndex] ??
          s.fleetInfo.hull_ids?.[s.fleetInfo.ship_ids.indexOf(s.shipId)];
        const name = getShipName(s, input, data);
        const hostile = hostileFor(hull, s.fleetData.ref_ids);
        const cosmeticKey = finishKey(hull, s.fleetInfo.ship_cosmetics);
        const asset = hostile ? null : (shipAssetById(hull, data) ?? resolveShipAsset(name, data));
        const registered = hostile
          ? undefined
          : identify({ hullId: Number(hull), art: asset?.artId ?? -1, name });
        const art = registered?.art ?? asset?.artId;
        return {
          id: s.shipId,
          hull,
          name,
          player: s.displayName,
          cosmeticKey,
          cosmetics: Object.entries(s.fleetInfo.ship_cosmetics ?? {})
            .map(([slot, id]) => slot + "=" + id)
            .join(", "),
          design: {
            ...(hostile ??
              registered ?? {
                hullId: Number(hull),
                name,
                art: asset?.artId ?? -1,
                faction: (data.ship?.[hull] as any)?.faction?.loca_id,
                type: (data.ship?.[hull] as any)?.hull_type,
              }),
            tint: cosmeticKey ? localStorage.getItem(cosmeticKey) : undefined,
          } as Hull,
          portrait:
            art != null
              ? "/replay-cards/prefab_ship_" + String(art).padStart(3, "0") + "_card.png"
              : null,
          local: asset?.artId != null ? asset.localUrl : null,
          key: "/replay-art/" + encodeURIComponent(String(hull || name)),
        };
      }),
    [parsedData, input, data, finishes],
  );
  const hulls = React.useMemo(() => new Map(roster.map((r) => [r.id, r.design])), [roster]);
  const [renderer, setRenderer] = React.useState<FleetRenderer>(null);
  const [use3D, set3D] = React.useState(true);
  const standard = { yaw: -0.45, pitch: 0.74, zoom: 1 };
  const [camera, setCamera] = React.useState(standard);
  const drag = React.useRef<{ x: number; y: number; start: typeof camera; moved: boolean } | null>(
    null,
  );
  React.useEffect(() => {
    try {
      const gpu = createFleetRenderer(modelChanged);
      setRenderer(gpu);
      return () => gpu?.dispose();
    } catch {
      setMessage("WebGL unavailable. Showing the 2D replay.");
    }
  }, []);
  const scene = React.useMemo(
    () => (renderer && use3D ? { renderer, hulls, camera } : undefined),
    [renderer, use3D, hulls, camera, modelVersion],
  );
  const [portraits, setPortraits] = React.useState(new Map<number, HTMLImageElement>());
  React.useEffect(() => {
    let cancelled = false;
    setPortraits(new Map());
    for (const ship of roster) {
      if (!ship.portrait) continue;
      const img = new Image();
      img.onload = () => {
        if (!cancelled) setPortraits((prev) => new Map(prev).set(ship.id, img));
      };
      img.src = ship.portrait;
    }
    return () => {
      cancelled = true;
    };
  }, [roster]);
  const [images, setImages] = React.useState(new Map<number, HTMLImageElement>());
  const [revision, refresh] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    let cancelled = false;
    setImages(new Map());
    for (const ship of roster)
      void (async () => {
        const stored = await window.caches
          ?.open("battle-replay-art")
          .then((cache) => cache.match(ship.key))
          .catch(() => null);
        if (cancelled || (!stored && !ship.local)) return;
        const src = stored ? URL.createObjectURL(await stored.blob()) : ship.local;
        const image = new Image();
        image.src = src;
        try {
          await image.decode();
          if (!cancelled) setImages((prev) => new Map(prev).set(ship.id, image));
        } catch {
          /* Keep the procedural model when the cache has no artwork. */
        } finally {
          if (stored) URL.revokeObjectURL(src);
        }
      })();
    return () => {
      cancelled = true;
    };
  }, [roster, revision]);
  async function setArt(key: string, file?: File) {
    try {
      const cache = await caches.open("battle-replay-art");
      if (file) {
        if (!["image/png", "image/webp", "image/jpeg"].includes(file.type) || file.size > 8000000)
          throw Error();
        const check = await createImageBitmap(file);
        check.close();
        await cache.put(key, new Response(file, { headers: { "Content-Type": file.type } }));
      } else await cache.delete(key);
      refresh();
      setMessage(file ? "Ship artwork saved in this browser." : "Default ship restored.");
    } catch {
      setMessage("Use a PNG, WebP or JPEG under 8 MB in a browser with storage enabled.");
    }
  }
  const rounds = React.useMemo(
    () => frames.filter((f, i) => !i || f.round !== frames[i - 1].round),
    [frames],
  );
  const index = frameAt(log, time),
    f = frames[index];
  const e = f?.event;
  const cues = React.useMemo(() => statusCues(e, parsedData.allShips, data), [e, parsedData, data]);
  const ability = (a: CombatLogRoundEventAbility) => {
    const info = lookupBattleLogAbility(a.ability, a.officer, data);
    return (
      (info?.sourceDisplayName || "Source " + a.officer) +
      " · " +
      (info?.abilityDisplayName || "Ability " + a.ability)
    );
  };
  const detail = React.useMemo(() => {
    if (!e) return;
    if ("hull_repaired" in e) return { title: "Hull repair  +" + num(f.amount) };
    if ("damage_taken_hhp" in e) return { title: "Hull melt  −" + num(f.amount) };
    if (e.type === "ability") return { title: ability(e) };
    if (e.type === "charge") return { title: "Charging weapon " + e.weapon };
    const w = lookupComponent(e.weapon, data)?.component.data as ShipComponentWeapon;
    const kind = w?.weapon_type != null ? getWeaponDamageType(w) : "ATTACK";
    return {
      title: [
        e.crit ? "CRITICAL" : "",
        kind === "ENERGY" ? "ENERGY BEAM" : kind === "KINETIC" ? "KINETIC TORPEDO" : kind,
        e.damage_polaron ? "POLARON" : "",
        e.damage_infusion ? "INFUSION" : "",
        num(f.amount),
      ]
        .filter(Boolean)
        .join("   "),
      weapon: kind,
      triggers: e.triggers.map(ability),
    };
  }, [e, data]);
  React.useEffect(() => {
    if (!playing || !total) return;
    let last = performance.now(),
      id: number;
    function tick(now: number) {
      const dt = Math.min(100, now - last) * speed;
      last = now;
      seek((t) => Math.min(total, t + dt));
      id = requestAnimationFrame(tick);
    }
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, total, speed]);
  const done = time >= total;
  React.useEffect(() => {
    if (!done || !total) return;
    play(false);
    if (obs) {
      let cancelled = false;
      const id = setTimeout(async () => {
        try {
          await onLoop?.();
        } catch {
          /* Keep the current replay on network failure. */
        }
        if (!cancelled) {
          seek(0);
          play(true);
        }
      }, 3000);
      return () => {
        cancelled = true;
        clearTimeout(id);
      };
    }
  }, [done, total, obs]);
  React.useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context || !f) return;
    const result =
      input.initiator_wins == null
        ? "REPLAY COMPLETE"
        : input.initiator_wins
          ? "INITIATOR WINS"
          : "TARGET WINS";
    render(
      context,
      f,
      (time - f.start) / f.duration,
      time,
      labels,
      detail.title,
      detail.weapon,
      done ? result : "",
      images,
      portraits,
      scene,
      playerShips,
      matchMedia("(prefers-reduced-motion: reduce)").matches,
      cues,
    );
  }, [time, f, labels, detail, done, input, images, portraits, scene, playerShips, cues]);
  if (!f) return <Typography>No replay events in this log.</Typography>;
  function jump(t: number) {
    play(false);
    seek(Math.max(0, Math.min(t, total)));
  }
  function step(dir: number, attacks = false) {
    let n = index + dir;
    while (frames[n] && attacks && !("target" in frames[n].event)) n += dir;
    const dest = frames[n];
    jump(dest ? dest.start + dest.duration * 0.68 : dir > 0 ? total : 0);
  }
  async function streamLink(mode: string) {
    const url = location.origin + "/combatlog/" + battleId + "?replay=" + mode;
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Link copied. Open in a signed-in browser and capture that window in OBS.");
    } catch {
      setMessage(url);
    }
  }
  return (
    <Box
      ref={panel}
      sx={{
        background: "#050c1c",
        color: "#e8f6ff",
        borderRadius: obs ? 0 : 2,
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        ...(obs ? { position: "fixed", inset: 0, zIndex: 2000 } : {}),
        "&:fullscreen": { width: "100vw", height: "100vh", borderRadius: 0 },
        "& button": { color: "#9feaff", textTransform: "none" },
        "& select": {
          background: "#132444",
          color: "white",
          border: "1px solid #345575",
          borderRadius: 1,
          p: 1,
        },
      }}
    >
      <canvas
        ref={canvas}
        width={1200}
        height={660}
        aria-label={"Round " + f.round + " " + detail.title}
        style={{
          width: "100%",
          objectFit: "contain",
          minHeight: 0,
          maxHeight: clean ? "100vh" : "min(62vh, calc(100vh - 240px))",
          cursor: obs ? "default" : scene ? "grab" : "pointer",
          touchAction: scene ? "none" : "auto",
        }}
        onPointerDown={(ev) => {
          if (!obs && scene) {
            ev.currentTarget.setPointerCapture(ev.pointerId);
            drag.current = { x: ev.clientX, y: ev.clientY, start: camera, moved: false };
          }
        }}
        onPointerMove={(ev) => {
          const d = drag.current;
          if (!d || !ev.currentTarget.hasPointerCapture(ev.pointerId)) return;
          const dx = ev.clientX - d.x,
            dy = ev.clientY - d.y;
          if (Math.hypot(dx, dy) < 4 && !d.moved) return;
          d.moved = true;
          setCamera({
            ...d.start,
            yaw: d.start.yaw + dx * 0.01,
            pitch: Math.min(1.55, Math.max(-1.55, d.start.pitch + dy * 0.01)),
          });
        }}
        onPointerCancel={() => (drag.current = null)}
        onClick={() => {
          if (!obs && !drag.current?.moved) setClean(!clean);
          drag.current = null;
        }}
      />
      {!clean && (
        <Box sx={{ px: 2, py: 1 }}>
          <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
            <Button href="/combatlog?replay=hangar" target="_blank" rel="noopener">
              Ship hangar
            </Button>
            <Button disabled={!renderer} onClick={() => set3D((v) => !v)}>
              {scene ? "Switch to 2D" : renderer ? "Switch to 3D" : "2D · WebGL unavailable"}
            </Button>
            <label>
              Red alert for{" "}
              <select
                value={players.has(player) ? player : ""}
                onChange={(ev) => {
                  setPreferred(ev.target.value);
                  localStorage.setItem("replay.player", ev.target.value);
                }}
              >
                {!players.has(player) && <option value="">Initiator fleet</option>}
                {Array.from(players, ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {scene && (
              <>
                <Button onClick={() => setCamera(standard)}>Cinematic</Button>
                <Button onClick={() => setCamera({ yaw: 0, pitch: 1.52, zoom: 1 })}>
                  Top view
                </Button>
                <Button onClick={() => setCamera({ yaw: 0, pitch: 0.12, zoom: 1 })}>
                  Side view
                </Button>
                <Button onClick={() => setCamera({ ...camera, pitch: -1.52 })}>Below</Button>
                <label>
                  Elevation{" "}
                  <input
                    type="range"
                    min="-1.55"
                    max="1.55"
                    step=".01"
                    value={camera.pitch}
                    onChange={(ev) => setCamera({ ...camera, pitch: +ev.target.value })}
                  />
                </label>
                <label>
                  Zoom{" "}
                  <input
                    type="range"
                    min=".65"
                    max="1.2"
                    step=".05"
                    value={camera.zoom}
                    onChange={(ev) => setCamera({ ...camera, zoom: +ev.target.value })}
                  />
                </label>
                <Typography variant="caption">
                  Drag to orbit above or below · Reconstructed models
                </Typography>
              </>
            )}
          </Stack>
          <Stack direction="row" alignItems="center" gap={1}>
            <select
              aria-label="Round"
              value={f.round}
              onChange={(ev) => jump(rounds.find((r) => r.round === +ev.target.value).start)}
            >
              {rounds.map((r) => (
                <option key={r.round} value={r.round}>
                  Round {r.round}
                </option>
              ))}
            </select>
            <input
              aria-label="Replay position"
              type="range"
              min={0}
              max={total}
              step="any"
              value={time}
              style={{ flex: 1, minWidth: 0, accentColor: "#49ddff" }}
              onChange={(ev) => jump(+ev.target.value)}
            />
            <Typography variant="caption">
              Event {index + 1} / {frames.length}
            </Typography>
          </Stack>
          <Stack direction="row" flexWrap="wrap" alignItems="center" gap={0.5} my={1}>
            <Button
              onClick={() => {
                seek(0);
                play(true);
              }}
            >
              Restart
            </Button>
            <Button onClick={() => step(-1, true)}>Previous hit</Button>
            <Button onClick={() => step(-1)}>Back</Button>
            <Button
              variant="outlined"
              onClick={() => {
                if (done) seek(0);
                play(!playing);
              }}
            >
              {playing ? "Pause" : done ? "Replay" : "Play"}
            </Button>
            <Button onClick={() => step(1)}>Step</Button>
            <Button onClick={() => step(1, true)}>Next hit</Button>
            <select aria-label="Speed" value={speed} onChange={(ev) => setSpeed(+ev.target.value)}>
              {[0.5, 1, 2, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
            <Button
              onClick={async () => {
                try {
                  if (document.fullscreenElement) await document.exitFullscreen();
                  else await panel.current.requestFullscreen();
                } catch {
                  setMessage("Fullscreen unavailable in this browser.");
                }
              }}
            >
              Fullscreen
            </Button>
            <Button onClick={() => setClean(true)}>Hide controls</Button>
            {battleId && (
              <>
                <Button onClick={() => streamLink("obs")}>Copy stream link</Button>
                <Button
                  title="Switch to your latest battle after each replay"
                  onClick={() => streamLink("follow")}
                >
                  Copy auto-follow link
                </Button>
              </>
            )}
          </Stack>
          <Typography variant="body2" sx={{ minHeight: 23, color: "#ffda86" }}>
            {detail.triggers?.join("  •  ") || detail.title}
          </Typography>
          <Typography variant="caption" color="#a0b6d0">
            {message ||
              "S = shield · H = hull · Recorded events with reconstructed movement and timing. Click the scene to toggle controls."}
          </Typography>
          <details style={{ margin: "12px 0" }}>
            <summary style={{ cursor: "pointer", color: "#9feaff" }}>
              Ship artwork · {roster.length} ships
            </summary>
            <Typography variant="caption">
              Choose a right-facing ship image for 2D mode. Saved by hull in this browser for
              replays and stream views.
            </Typography>
            {roster.map((s) => (
              <Stack key={s.id} direction="row" alignItems="center" gap={1} flexWrap="wrap" my={1}>
                <CombatAssetLabel
                  kind="ship"
                  id={s.hull}
                  label={s.name}
                  data={data}
                  secondary={s.player}
                  size={56}
                />
                <Typography variant="caption">
                  {hullStyle(s.design)} ·{" "}
                  {scene?.renderer.hasModel(s.design) ? "GLB approximation" : modelLabel(s.design)}
                  {(identify(s.design) || s.design.hostileId) && (
                    <Button
                      size="small"
                      href={
                        "/combatlog?replay=hangar&ship=" +
                        (identify(s.design)?.hullId ?? s.design.hullId)
                      }
                      target="_blank"
                      rel="noopener"
                    >
                      Inspect ship
                    </Button>
                  )}
                </Typography>
                {s.cosmeticKey && (
                  <Box>
                    <Typography variant="caption">Logged cosmetics {s.cosmetics}</Typography>
                    <label>
                      {" "}
                      Custom hull tint{" "}
                      <input
                        type="color"
                        value={s.design.tint || "#8598ac"}
                        onChange={(ev) => changeFinish(s.cosmeticKey, ev.target.value)}
                      />
                    </label>
                    <Button
                      size="small"
                      disabled={!s.design.tint}
                      onClick={() => changeFinish(s.cosmeticKey, "")}
                    >
                      Base finish
                    </Button>
                  </Box>
                )}
                {images.has(s.id) && <Typography variant="caption">Artwork active</Typography>}
                <Button component="label">
                  Choose artwork
                  <input
                    hidden
                    type="file"
                    accept="image/png,image/webp,image/jpeg"
                    onChange={(ev) => {
                      const file = ev.target.files?.[0];
                      if (file) void setArt(s.key, file);
                      ev.target.value = "";
                    }}
                  />
                </Button>
                <Button onClick={() => setArt(s.key)}>Restore default</Button>
              </Stack>
            ))}
          </details>
        </Box>
      )}
    </Box>
  );
}
