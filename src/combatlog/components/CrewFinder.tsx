import * as React from "react";
import {
  Alert,
  Box,
  Button,
  IconButton,
  LinearProgress,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { useQuery } from "@tanstack/react-query";
import { analyzeCombatCrews, type CrewSetup } from "../../../local-sync/src/combatCrewAnalysis";
import { fromGame, type Ability, type Vessel } from "../../../local-sync/src/crewAbilities";
import { SendCrewToMod } from "./SendCrewToMod";

const number = (n: number) =>
  n == null
    ? "Not recorded"
    : Number(n).toLocaleString("en-US", { notation: "compact", maximumSignificantDigits: 4 });
type Explanation = ReturnType<typeof analyzeCombatCrews>["selected"];
function Evidence({ evidence }: { evidence: Explanation }) {
  return (
    <Stack spacing={1}>
      {evidence.observations.map((line, i) => (
        <Typography variant="body2" key={i}>
          {line}
        </Typography>
      ))}
      <details>
        <summary>Officer abilities and recorded activity</summary>
        {evidence.officerAbilities.length ? (
          evidence.officerAbilities.map((a, i) => (
            <Box key={i} sx={{ py: 1 }}>
              <Typography variant="subtitle2">
                {a.name} · {a.role.replace("_", " ")}
              </Typography>
              <Typography variant="body2">{a.text}</Typography>
              <Typography variant="caption">
                {a.identified
                  ? `${a.activations} activations matched to this ability ID`
                  : "Ability ID unavailable; activations cannot be assigned to this description"}
                {a.firstRound != null ? `, starting round ${a.firstRound}` : ""}. An absent trigger
                is not proof of inactivity.
              </Typography>
              {a.restriction && (
                <Alert severity="warning">
                  {a.restriction} Not credited as an applicable ability.
                </Alert>
              )}
            </Box>
          ))
        ) : (
          <Typography variant="body2">
            No matching officer descriptions recorded in this catalog.
          </Typography>
        )}
      </details>
      <details>
        <summary>Round-by-round damage and recovery</summary>
        <Box sx={{ overflowX: "auto", maxWidth: "100%" }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {[
                  "Round",
                  "Dealt",
                  "Received",
                  "Hull hit",
                  "Hull repair",
                  "Shield repair",
                  "Shots / crits",
                ].map((s) => (
                  <TableCell key={s}>{s}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {evidence.rounds.map((r, i) => (
                <TableRow key={i}>
                  {[
                    r.round,
                    number(r.dealt),
                    number(r.taken),
                    number(r.hull),
                    number(r.repair),
                    number(r.shieldRepair),
                    `${r.shots} / ${r.crits}`,
                  ].map((v, j) => (
                    <TableCell key={j}>{v}</TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </details>
      <details>
        <summary>Firing sequence and ability activations</summary>
        {evidence.firing.map((s, i) => (
          <Typography variant="body2" key={`s${i}`}>
            Round {s.round} · subround {s.subround ?? "?"} · sequence {s.index} · {s.direction} ·{" "}
            {s.weapon} · {number(s.damage)}
            {s.critical ? " · critical" : ""}
          </Typography>
        ))}
        {evidence.triggers.map((t, i) => (
          <Typography variant="body2" key={`t${i}`}>
            Round {t.round} · subround {t.subround ?? "?"} · first sequence {t.firstIndex} ·{" "}
            {t.officer || "Unknown source"} · {t.ability || `Ability ${t.abilityId || "unknown"}`} ·{" "}
            {t.count} activations
          </Typography>
        ))}
      </details>
    </Stack>
  );
}
function CrewActions({
  crew,
  title,
  player,
  token,
  base,
}: {
  crew: CrewSetup;
  title: string;
  player: string;
  token: string;
  base: string;
}) {
  const [copy, setCopy] = React.useState("");
  async function copyCrew() {
    try {
      await navigator.clipboard.writeText(
        `${title}\nCaptain: ${crew.captain}\nBridge: ${crew.bridge}\nBelow decks: ${crew.below || "None"}`,
      );
      setCopy("Crew copied");
    } catch {
      setCopy("Clipboard unavailable. The crew is listed below.");
    }
  }
  return (
    <Box sx={{ overflowWrap: "anywhere" }}>
      <Stack direction="row" alignItems="center">
        <Typography variant="subtitle2" sx={{ flex: 1 }}>
          {title}
        </Typography>
        <Tooltip title="Copy crew">
          <IconButton aria-label={`Copy ${title}`} onClick={() => void copyCrew()}>
            <ContentCopyIcon />
          </IconButton>
        </Tooltip>
      </Stack>
      <Typography variant="body2">Captain · {crew.captain}</Typography>
      <Typography variant="body2">Bridge · {crew.bridge}</Typography>
      <Typography variant="body2">Below decks · {crew.below || "None recorded"}</Typography>
      {copy && (
        <Typography role="status" variant="caption">
          {copy}
        </Typography>
      )}
      <SendCrewToMod crew={crew} playerId={player} token={token} base={base} name={title} />
    </Box>
  );
}

export function CrewFinder({
  id,
  token,
  base,
  target,
  player,
  data,
  fleet,
}: {
  id: string | number;
  token: string;
  base: string;
  target: string;
  player: string;
  data: any;
  fleet: Vessel[];
}) {
  const [recent, setRecent] = React.useState(false);
  const [goal, setGoal] = React.useState<"hull" | "speed">("hull");
  const catalog = useQuery({
    queryKey: ["crew-abilities-ids-v2", base, token],
    queryFn: async ({ signal }): Promise<Ability[]> => {
      const res = await fetch(base + "/ship-comparison/abilities", {
        headers: { Authorization: "Bearer " + token },
        signal,
      });
      if (!res.ok) throw Error("Officer catalog unavailable");
      const body = await res.json();
      if (!Array.isArray(body.abilities)) throw Error("Officer catalog unavailable");
      return body.abilities;
    },
    retry: false,
    staleTime: 300000,
    refetchOnWindowFocus: false,
  });
  const abilities = React.useMemo(() => {
    if (catalog.data) return catalog.data;
    try {
      return fromGame(data);
    } catch {
      return [];
    }
  }, [catalog.data, data]);
  const history = useQuery({
    queryKey: ["combat-crew-rounds-v1", base, id, token, recent],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        crewEvent: String(id),
        combat: "1",
        extended: "1",
        limit: "17",
      });
      const rows: any[] = [];
      let previous: number | undefined;
      // Allow the API's 15-second worker deadline to return a response.
      // Retry a transient failure at the same cursor with less work.
      async function readPage(attempt = 0): Promise<any> {
        let retryAfter = 1;
        try {
          const res = await fetch(base + "/ship-comparison/recent-builds?" + params, {
            headers: { Authorization: "Bearer " + token },
            signal: AbortSignal.any([signal, AbortSignal.timeout(23000)]),
          });
          if (res.ok) return await res.json();
          if (![502, 503, 504].includes(res.status))
            throw Error(`Combat history returned HTTP ${res.status}`);
          retryAfter = Math.min(15, Math.max(1, Number(res.headers.get("Retry-After")) || 1));
        } catch (error) {
          if (signal.aborted || !(error instanceof Error) ||
              !["TimeoutError", "AbortError", "TypeError"].includes(error.name)) throw error;
        }
        if (attempt) throw Error("Crew history is taking too long. Try Recent or retry in a moment. No incomplete results were ranked.");
        params.set("limit", "5");
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        signal.throwIfAborted();
        return readPage(1);
      }
      for (;;) {
        const body = await readPage();
        params.set("limit", "17");
        if (
          body.source !== "parsed" ||
          !Array.isArray(body.builds) ||
          body.builds.some((r: any) => !("combat_rounds" in r))
        )
          throw Error("Round analysis requires the updated website API.");
        rows.push(
          ...body.builds.filter(
            (r: any) => previous === undefined || String(r.event_id) !== String(id),
          ),
        );
        if (!body.next || (recent && rows.length >= 200)) break;
        const cursor = Number(body.next);
        if (
          !Number.isSafeInteger(cursor) ||
          cursor <= 0 ||
          (previous !== undefined && cursor >= previous)
        )
          throw Error("Incomplete history; results were not ranked.");
        previous = cursor;
        params.set("beforeEvent", String(cursor));
      }
      return rows;
    },
    retry: false,
    staleTime: 60000,
    refetchOnWindowFocus: false,
  });
  const analyses = React.useMemo(() => {
    const rows = history.data ?? [];
    return rows
      .filter(
        (r) =>
          String(r.event_id) === String(id) &&
          r.side === "initiator" &&
          (!player || String(r.player_id) === String(player)),
      )
      .map((current) => ({
        current,
        analysis: analyzeCombatCrews(
          current,
          rows,
          abilities,
          fleet.find((s) => s.name === current.ship_name),
          goal,
        ),
      }));
  }, [history.data, id, player, abilities, fleet, goal]);
  return (
    <Box sx={{ py: 2, borderTop: 1, borderColor: "divider", minWidth: 0 }}>
      <Stack spacing={2}>
        <Typography variant="h6">Crew Finder · combat evidence</Typography>
        <Typography variant="subtitle2">{target}</Typography>
        <ToggleButtonGroup
          value={goal}
          exclusive
          size="small"
          aria-label="Farming objective"
          onChange={(_, value) => {
            if (value) setGoal(value);
          }}
        >
          <ToggleButton value="hull">Lower hull cost</ToggleButton>
          <ToggleButton value="speed">Faster kills</ToggleButton>
        </ToggleButtonGroup>
        {history.isFetching && <LinearProgress />}
        {history.isError ? (
          <Alert
            severity="warning"
            action={<Button onClick={() => void history.refetch()}>Retry</Button>}
          >
            {history.error instanceof Error ? history.error.message : "Combat history unavailable"}
          </Alert>
        ) : (
          analyses.map(({ current, analysis: a }, i) => (
            <Stack key={i} spacing={2} sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1">
                {current.ship_name} · level {current.ship_level}
              </Typography>
              <Typography variant="caption">
                {a.coverage.encounters} matching encounters · {a.coverage.crews} full-target solo
                crew/context groups · {a.coverage.otherShips} encounters on other ship hulls or
                levels. {recent ? "Recent window only." : "All authorized parsed history."}
              </Typography>
              <Typography variant="subtitle2">Selected battle · what happened</Typography>
              <Evidence evidence={a.selected} />
              {a.best ? (
                <Box sx={{ borderTop: 1, borderColor: "divider", pt: 2 }}>
                  <CrewActions
                    crew={a.best.crew}
                    title="Observed farming pick"
                    player={String(current.player_id)}
                    token={token}
                    base={base}
                  />
                  <Typography variant="body2">{a.selectionReason}</Typography>
                  <Typography variant="body2">
                    {a.best.wins} solo wins / {a.best.attempts} attempts in this crew/context group
                    · {a.best.repeatable ? "Repeatable observed wins" : "Limited or mixed evidence"}{" "}
                    · average winning rounds {a.best.averageRounds?.toFixed(1)} · average hull cost{" "}
                    {a.best.hullCost == null ? "unknown" : `${(100 * a.best.hullCost).toFixed(1)}%`}
                    .
                  </Typography>
                  <Typography variant="body2">
                    Observed on {a.best.sample.ship_name}, level {a.best.sample.ship_level}, maximum
                    hull {number(a.best.sample.max_hhp)} ·{" "}
                    {a.best.samePlayer ? "your player" : "another player"} ·{" "}
                    {a.best.sameHull ? "same ship hull and level" : "different ship hull or level"}.
                  </Typography>
                  {(!a.best.samePlayer ||
                    !a.best.sameHull ||
                    Number(a.best.sample.max_hhp) !== Number(current.max_hhp)) && (
                    <Alert severity="info">
                      Recorded conditions differ: maximum hull {number(a.best.sample.max_hhp)} in
                      this group versus {number(current.max_hhp)} in the selected battle.
                      {!a.best.samePlayer ? " Different player." : ""}
                      {!a.best.sameHull ? " Different ship hull or level." : ""} This is an observed
                      result, not a prediction for your ship.
                    </Alert>
                  )}
                  <details>
                    <summary>Observed example and comparison</summary>
                    <Typography variant="caption">
                      Example battle #{a.best.sample.event_id}: {a.best.explanation.rounds.length}{" "}
                      rounds. The {a.best.averageRounds?.toFixed(1)}-round figure above is the group
                      average, not this single example.
                    </Typography>
                    <Evidence evidence={a.best.explanation} />
                    {a.comparisons.map((text, i) => (
                      <Typography key={i} variant="body2" sx={{ mt: 1 }}>
                        {text}
                      </Typography>
                    ))}
                    <Button href={`/combatlog/${a.best.sample.event_id}`}>
                      View observed battle #{a.best.sample.event_id}
                    </Button>
                  </details>
                  <details>
                    <summary>Other observed crew results</summary>
                    {a.ranking.slice(1, 6).map((g, i) => (
                      <Box key={i} sx={{ py: 1.5, borderTop: 1, borderColor: "divider" }}>
                        <Typography variant="body2">
                          {g.wins}/{g.attempts} solo wins ·{" "}
                          {g.hullCost == null
                            ? "Unknown hull cost"
                            : `${(g.hullCost * 100).toFixed(2)}% hull cost`}{" "}
                          · {g.averageRounds?.toFixed(2)} rounds · max hull{" "}
                          {number(g.sample.max_hhp)} ·{" "}
                          {g.samePlayer ? "your player" : "another player"}
                          {g.sameHull ? "" : " · different ship hull/level"}
                          {g.repeatable ? "" : " · limited/mixed evidence"}
                        </Typography>
                        <CrewActions
                          crew={g.crew}
                          title={`Observed alternative ${i + 1}`}
                          player={String(current.player_id)}
                          token={token}
                          base={base}
                        />
                      </Box>
                    ))}
                    {a.ranking.length <= 1 && (
                      <Typography variant="body2">
                        No other complete winning group in this history.
                      </Typography>
                    )}
                  </details>
                </Box>
              ) : (
                <Alert severity="info">
                  No surviving full-target solo win with a complete crew and round evidence was
                  found. No best crew is claimed.
                </Alert>
              )}
              {a.trial ? (
                <Box sx={{ borderTop: 1, borderColor: "divider", pt: 2 }}>
                  <CrewActions
                    crew={a.trial.crew}
                    title="Could try crew · untested"
                    player={String(current.player_id)}
                    token={token}
                    base={base}
                  />
                  <Typography variant="body2">{a.trial.reason}</Typography>
                  <Typography variant="body2">
                    {a.trial.ability.ability_name} · {a.trial.ability.ability_text}
                  </Typography>
                  <Button href={`/combatlog/${a.trial.examples[0]}`}>
                    View supporting battle #{a.trial.examples[0]}
                  </Button>
                  <Alert severity="warning">
                    This combination has not been demonstrated to improve your ship. Check
                    ownership, ranks, prerequisites and synergy before applying.
                  </Alert>
                </Box>
              ) : (
                <Typography variant="body2">
                  No supported new crew change found for the measured weakness. An untested crew
                  will not be invented from officer names alone.
                </Typography>
              )}
              <Typography variant="caption" color="text.secondary">
                {a.limitations}
              </Typography>
            </Stack>
          ))
        )}
        {!history.isFetching && !history.isError && !analyses.length && (
          <Typography>No matching player ship with parsed round evidence found.</Typography>
        )}
        <Stack direction="row">
          <Button disabled={!recent} onClick={() => setRecent(false)}>
            All parsed history
          </Button>
          <Button disabled={recent} onClick={() => setRecent(true)}>
            Recent
          </Button>
        </Stack>
        {catalog.isError && (
          <Typography variant="caption">
            Database officer catalog unavailable;{" "}
            {abilities.length
              ? "using local game descriptions."
              : "ability-based changes unavailable."}
          </Typography>
        )}
      </Stack>
    </Box>
  );
}
