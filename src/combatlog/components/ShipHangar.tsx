import * as React from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import { createFleetRenderer } from "../util/fleetRenderer";
import { style } from "../util/hulls";

import { ships, hostiles, modelLabel } from "../util/shipRegistry";
type Entry = (typeof ships)[number] | (typeof hostiles)[number];
const catalog: Entry[] = [...ships, ...hostiles].sort((a, b) => a.name.localeCompare(b.name));
export function ShipHangar() {
  const requested = new URLSearchParams(location.search).get("ship") || "159";
  const [h, select] = React.useState<Entry>(
    () =>
      catalog.find(
        (s) => String(s.hullId) === requested || (s.art >= 0 && String(s.art) === requested),
      ) ?? catalog[0],
  );
  const [query, filter] = React.useState("");
  const [group, setGroup] = React.useState(requested.startsWith("-") ? "hostiles" : "players");
  function show(next: Entry) {
    select(next);
    const url = new URL(location.href);
    url.searchParams.set("ship", String(next.hullId));
    history.replaceState(history.state, "", url);
  }
  const pool = catalog.filter((s) => "hostileId" in s === (group === "hostiles"));
  const matches = pool.filter((s) =>
    [s.name, s.hullId, s.art, style(s), ...("records" in s ? s.records : [])]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const [modelVersion, modelChanged] = React.useReducer((n: number) => n + 1, 0);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const pose = React.useRef({ yaw: -0.5, pitch: 0.76, zoom: 1 });
  const [auto, spin] = React.useState(!matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [error, fail] = React.useState(false);
  const gpu = React.useRef<ReturnType<typeof createFleetRenderer>>(null);
  React.useEffect(() => {
    try {
      gpu.current = createFleetRenderer(modelChanged);
      if (!gpu.current) fail(true);
    } catch {
      fail(true);
    }
    return () => gpu.current?.dispose();
  }, []);
  React.useEffect(() => {
    const c = canvas.current?.getContext("2d");
    if (!c || !gpu.current) return;
    let id = 0,
      prev = performance.now(),
      last = "";
    const hulls = new Map([[1, h]]);
    function draw(now: number) {
      id = requestAnimationFrame(draw);
      if (auto) pose.current.yaw += Math.min(70, now - prev) * 0.00032;
      prev = now;
      const state = JSON.stringify(pose.current);
      if (state === last) return;
      last = state;
      c.clearRect(0, 0, 1200, 660);
      gpu.current.draw(
        c,
        [{ id: 1, x: 600, y: 330, enemy: false, size: 3.25 }],
        hulls,
        pose.current,
        0,
      );
    }
    id = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(id);
  }, [h, auto, modelVersion]);
  return (
    <Box
      sx={{
        minHeight: "100vh",
        background: "radial-gradient(ellipse at 50% 45%,#183855,#050b18 70%)",
        color: "white",
        p: 3,
      }}
    >
      <Box sx={{ maxWidth: 1100, mx: "auto" }}>
        <Typography variant="overline" color="#80dfff">
          Battle replay / Ship hangar
        </Typography>
        <Typography variant="h4">{h.name}</Typography>
        <Typography color="#a5c3dc">
          {style(h)} · {gpu.current?.hasModel(h) ? "GLB approximation" : modelLabel(h)} ·{" "}
          {"hostileId" in h
            ? "Hostile " + h.hostileId + " · Levels " + h.min + "–" + h.max
            : "Hull " + h.hullId + " · Art " + h.art}
        </Typography>
        <Stack direction="row" flexWrap="wrap" gap={1} mt={2} alignItems="center">
          <select
            aria-label="Catalog"
            style={{ padding: 10 }}
            value={group}
            onChange={(e) => {
              setGroup(e.target.value);
              filter("");
              show(catalog.find((s) => "hostileId" in s === (e.target.value === "hostiles"))!);
            }}
          >
            <option value="players">Player ships</option>
            <option value="hostiles">Hostile groups</option>
          </select>
          <input
            aria-label="Search ships"
            placeholder="Name, profile or ID"
            value={query}
            onChange={(e) => filter(e.target.value)}
            style={{ padding: 10 }}
          />
          <select
            aria-label="Ship model"
            style={{ padding: 10 }}
            value={matches.includes(h) ? h.hullId : ""}
            onChange={(e) => {
              const next = catalog.find((s) => s.hullId === Number(e.target.value));
              if (next) show(next);
            }}
          >
            <option value="" disabled>
              Choose ship
            </option>
            {matches.map((v) => (
              <option key={v.hullId} value={v.hullId}>
                {v.name} {"hostileId" in v ? " · " + v.hostileId : ""}
              </option>
            ))}
          </select>
          <Typography>
            {matches.length} of {pool.length} entries
          </Typography>
        </Stack>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns:
              h.art >= 0 ? { xs: "1fr", sm: "minmax(160px, 24%) minmax(0, 1fr)" } : "1fr",
            alignItems: "center",
            mt: 2,
          }}
        >
          {h.art >= 0 && (
            <img
              key={h.hullId}
              onError={(ev) => (ev.currentTarget.hidden = true)}
              alt={h.name + " reference"}
              src={"/replay-cards/prefab_ship_" + String(h.art).padStart(3, "0") + "_card.png"}
              style={{ width: "100%", maxWidth: 256, justifySelf: "center", borderRadius: 12 }}
            />
          )}
          {error && (
            <Typography align="center" sx={{ pt: 10 }}>
              This browser could not start WebGL.
            </Typography>
          )}
          <canvas
            ref={canvas}
            width={1200}
            height={660}
            style={{
              width: "100%",
              gridColumn: "-2 / -1",
              cursor: "grab",
              touchAction: "none",
              maxHeight: "64vh",
              objectFit: "contain",
            }}
            onPointerDown={(e) => {
              spin(false);
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                pose.current.yaw += e.movementX * 0.012;
                pose.current.pitch += e.movementY * 0.012;
              }
            }}
          />
        </Box>
        <Stack direction="row" alignItems="center" gap={2} flexWrap="wrap">
          <Button variant="contained" onClick={() => spin(!auto)}>
            {auto ? "Pause rotation" : "Rotate"}
          </Button>
          <Button
            sx={{ color: "#a5ddff" }}
            onClick={() => {
              pose.current = { yaw: 0, pitch: Math.PI / 2, zoom: 1 };
              spin(false);
            }}
          >
            Top view
          </Button>
          <Typography>Drag to rotate the model</Typography>
          <Button sx={{ color: "#a5ddff", ml: "auto" }} href="/combatlog?replay=sample">
            Watch sample battle
          </Button>
        </Stack>
      </Box>
    </Box>
  );
}
