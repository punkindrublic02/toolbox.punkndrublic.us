import * as React from "react";
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Checkbox,
    Chip,
    FormControlLabel,
    Link,
    MenuItem,
    Paper,
    Stack,
    Switch,
    Table,
    TableBody,
    TableCell,
    TableContainer,
    TableHead,
    TableRow,
    TextField,
    Typography,
} from "@mui/material";
import Grid from "@mui/material/Grid";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import EmojiEventsIcon from "@mui/icons-material/EmojiEvents";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { Frame } from "../components/Frame";

const officialAugust10UpdateUrl =
    "https://startrekfleetcommand.com/news/alliance-tournaments-reward-updates-and-fixes/";

type SpendType =
    | "No purchase"
    | "No purchase, prep needed"
    | "Premium";

type TaskStatus =
    | "Ready"
    | "Save"
    | "Grind"
    | "Coordinate"
    | "Premium"
    | "Reroll";

type TaskCategory = {
    name: string;
    points: number;
    credits: number;
    legendaryCredits: number;
    refreshCredits: number;
    grade: string;
    notes: string;
};

type TournamentTask = {
    id: string;
    task: string;
    category: string;
    grade: string;
    spendType: SpendType;
    prep: string;
    status: TaskStatus;

    targetPoints?: number;

    resource?: string;
    requiredAmount?: number;
};

const categoryMetrics: Record<string, TaskCategory> = {
    "Legacy Standard": {
        name: "Legacy Standard",
        points: 5000,
        credits: 275,
        legendaryCredits: 0,
        refreshCredits: 0,
        grade: "G2+",
        notes: "Regular gameplay or saved-resource tasks.",
    },

    "Legacy Engagement": {
        name: "Legacy Engagement",
        points: 10000,
        credits: 1100,
        legendaryCredits: 220,
        refreshCredits: 0,
        grade: "G2+",
        notes: "Now awards 220 Legendary Alliance Tournament Credits.",
    },

    "Legacy Heroic": {
        name: "Legacy Heroic",
        points: 10000,
        credits: 4400,
        legendaryCredits: 220,
        refreshCredits: 0,
        grade: "G2+",
        notes: "Now awards 220 Legendary Alliance Tournament Credits.",
    },

    "Seasonal Standard": {
        name: "Seasonal Standard",
        points: 10000,
        credits: 550,
        legendaryCredits: 220,
        refreshCredits: 0,
        grade: "Usually G3+",
        notes: "Standard seasonal gameplay tasks.",
    },

    "Seasonal Advanced": {
        name: "Seasonal Advanced",
        points: 15000,
        credits: 1100,
        legendaryCredits: 1100,
        refreshCredits: 100,
        grade: "Usually G3+",
        notes: "August 10 reward update: 1,100 Legendary Credits.",
    },

    "Seasonal Elite": {
        name: "Seasonal Elite",
        points: 20000,
        credits: 3300,
        legendaryCredits: 1100,
        refreshCredits: 200,
        grade: "Usually G3+",
        notes: "Higher Tournament and Refresh Credit payout.",
    },

    "Premium Legacy Heroic": {
        name: "Premium Legacy Heroic",
        points: 20000,
        credits: 4400,
        legendaryCredits: 4400,
        refreshCredits: 300,
        grade: "Segmented",
        notes: "Premium task reward package.",
    },
};

const tournamentTasks: TournamentTask[] = [
    {
        id: "t1",
        task: "Acquire 6,600 Maverick Credits",
        category: "Seasonal Standard",
        grade: "G5, G6, G7",
        spendType: "No purchase",
        prep: "Save Maverick credit income until the task is active.",
        status: "Save",
        resource: "Maverick Credits",
        requiredAmount: 6600,
    },
    {
        id: "t2",
        task: "Defeat 3 Uncommon Conqueror Borg Solo Armadas",
        category: "Seasonal Advanced",
        grade: "G5, G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Save directives and keep three solo-armada runs ready.",
        status: "Grind",
    },
    {
        id: "t3",
        task: "Acquire 1,500 Exotic Spirits Shipments",
        category: "Premium Legacy Heroic",
        grade: "G5, G6, G7",
        spendType: "Premium",
        prep: "Purchase-oriented task. Re-roll if you are not spending.",
        status: "Premium",
        resource: "Exotic Spirits Shipments",
        requiredAmount: 1500,
    },
    {
        id: "t4",
        task: "Defeat 1 Uncommon Conqueror Borg Solo Armada",
        category: "Seasonal Standard",
        grade: "G5, G6, G7",
        spendType: "No purchase",
        prep: "Keep at least one solo-armada run available.",
        status: "Ready",
    },
    {
        id: "t5",
        task: "Acquire 150 Borg Sphere Parts",
        category: "Seasonal Advanced",
        grade: "G5, G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Do not claim Sphere parts until the task is active.",
        status: "Save",
        resource: "Borg Sphere Parts",
        requiredAmount: 150,
    },
    {
        id: "t6",
        task: "Earn 800 points by defeating Conqueror Borg Suppressor Hostiles",
        category: "Seasonal Elite",
        grade: "G5, G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Use the highest practical hostile-level delta for more points per kill.",
        status: "Grind",
        targetPoints: 800,
    },
    {
        id: "t7",
        task: "Defeat 400 points worth of Academy Training Drones",
        category: "Seasonal Standard",
        grade: "G6, G7",
        spendType: "No purchase",
        prep: "Use hostile level delta to estimate kill count.",
        status: "Grind",
        targetPoints: 400,
    },
    {
        id: "t8",
        task: "Acquire 150 Academy Engineering Credits",
        category: "Seasonal Standard",
        grade: "G6, G7",
        spendType: "No purchase",
        prep: "Hold credit claims if possible.",
        status: "Save",
        resource: "Academy Engineering Credits",
        requiredAmount: 150,
    },
    {
        id: "t9",
        task: "Acquire 1,800 Academy Engineering Credits",
        category: "Seasonal Standard",
        grade: "G6, G7",
        spendType: "No purchase",
        prep: "Save a larger credit bundle before accepting this task.",
        status: "Save",
        resource: "Academy Engineering Credits",
        requiredAmount: 1800,
    },
    {
        id: "t10",
        task: "Acquire 112 Class Honors",
        category: "Seasonal Advanced",
        grade: "G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Save Class Honors claims until the task is active.",
        status: "Save",
        resource: "Class Honors",
        requiredAmount: 112,
    },
    {
        id: "t11",
        task: "Acquire 6,250 Class Honors",
        category: "Premium Legacy Heroic",
        grade: "G6, G7",
        spendType: "Premium",
        prep: "Purchase-oriented task. Re-roll if non-spending.",
        status: "Premium",
        resource: "Class Honors",
        requiredAmount: 6250,
    },
    {
        id: "t12",
        task: "Defeat 400 points worth of Venari Ral Hostiles",
        category: "Seasonal Standard",
        grade: "G6, G7",
        spendType: "No purchase",
        prep: "Use the hostile calculator for estimated kills.",
        status: "Grind",
        targetPoints: 400,
    },
    {
        id: "t13",
        task: "Complete 20 Duo Wave Defense Waves",
        category: "Seasonal Advanced",
        grade: "G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Coordinate partner timing. August 10 fix tracks completed waves.",
        status: "Coordinate",
    },
    {
        id: "t14",
        task: "Acquire 45 U.S.S. Athena Ship Parts",
        category: "Seasonal Elite",
        grade: "G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Save Athena Ship Part claims.",
        status: "Save",
        resource: "U.S.S. Athena Ship Parts",
        requiredAmount: 45,
    },
    {
        id: "t15",
        task: "Spend 15,000 Consulate Quantum Cores",
        category: "Seasonal Elite",
        grade: "G6, G7",
        spendType: "No purchase, prep needed",
        prep: "Hold Quantum Cores until the task appears.",
        status: "Save",
        resource: "Consulate Quantum Cores",
        requiredAmount: 15000,
    },
    {
        id: "t16",
        task: "Defeat 400 points worth of Federation Elite Assassins",
        category: "Seasonal Standard",
        grade: "G3, G4",
        spendType: "No purchase",
        prep: "Grind the highest reasonable hostile-level delta.",
        status: "Grind",
        targetPoints: 400,
    },
    {
        id: "t17",
        task: "Defeat 400 points worth of Klingon Elite Assassins",
        category: "Seasonal Standard",
        grade: "G3, G4",
        spendType: "No purchase",
        prep: "Grind the highest reasonable hostile-level delta.",
        status: "Grind",
        targetPoints: 400,
    },
    {
        id: "t18",
        task: "Defeat 400 points worth of Romulan Elite Assassins",
        category: "Seasonal Standard",
        grade: "G3, G4",
        spendType: "No purchase",
        prep: "Grind the highest reasonable hostile-level delta.",
        status: "Grind",
        targetPoints: 400,
    },
    {
        id: "t19",
        task: "Acquire 225 Ascension Particles",
        category: "Seasonal Advanced",
        grade: "G3, G4",
        spendType: "No purchase, prep needed",
        prep: "Save Ascension Particle claims.",
        status: "Save",
        resource: "Ascension Particles",
        requiredAmount: 225,
    },
    {
        id: "t20",
        task: "Acquire 675 Ascension Particles",
        category: "Seasonal Elite",
        grade: "G3, G4",
        spendType: "No purchase, prep needed",
        prep: "Longer saved-resource task.",
        status: "Save",
        resource: "Ascension Particles",
        requiredAmount: 675,
    },
    {
        id: "t21",
        task: "Acquire 6,000 Ascension Particles",
        category: "Premium Legacy Heroic",
        grade: "G3, G4",
        spendType: "Premium",
        prep: "Purchase-oriented task.",
        status: "Premium",
        resource: "Ascension Particles",
        requiredAmount: 6000,
    },
    {
        id: "t22",
        task: "Defeat 5 Solo Armadas with the SS Revenant",
        category: "Seasonal Advanced",
        grade: "G6, G7",
        spendType: "No purchase, prep needed",
        prep: "All Solo Armadas count toward completion according to the August 10 clarification.",
        status: "Grind",
    },
];

function hostilePoints(playerLevel: number, hostileLevel: number) {
    const diff = hostileLevel - playerLevel;

    if (diff >= 3) return 21;
    if (diff === 2) return 13;
    if (diff === 1) return 8;
    if (diff === 0) return 5;
    if (diff === -1) return 3;
    if (diff === -2) return 2;

    return 1;
}

function spendChipColor(
    spendType: SpendType
): "success" | "warning" | "error" {
    if (spendType === "No purchase") return "success";
    if (spendType === "No purchase, prep needed") return "warning";
    return "error";
}

function statusChipColor(
    status: TaskStatus
):
    | "default"
    | "primary"
    | "secondary"
    | "error"
    | "info"
    | "success"
    | "warning" {
    switch (status) {
        case "Ready":
            return "success";
        case "Save":
            return "info";
        case "Grind":
            return "warning";
        case "Coordinate":
            return "secondary";
        case "Premium":
            return "error";
        case "Reroll":
            return "default";
        default:
            return "default";
    }
}

export function AllianceTournamentsPlanner() {
    const [gradeFilter, setGradeFilter] = React.useState("All");
    const [freeOnly, setFreeOnly] = React.useState(false);

    const [playerLevel, setPlayerLevel] = React.useState(72);
    const [hostileLevel, setHostileLevel] = React.useState(75);

    const [selectedTaskIds, setSelectedTaskIds] = React.useState<Set<string>>(
        new Set()
    );

    const [inventory, setInventory] = React.useState<Record<string, number>>({});

    const [copied, setCopied] = React.useState(false);

    const currentPointsPerKill = hostilePoints(playerLevel, hostileLevel);

    const filteredTasks = React.useMemo(() => {
        return tournamentTasks.filter((task) => {
            const gradeMatches =
                gradeFilter === "All" || task.grade.includes(gradeFilter);

            const spendMatches =
                !freeOnly || task.spendType !== "Premium";

            return gradeMatches && spendMatches;
        });
    }, [gradeFilter, freeOnly]);

    const toggleTaskSelection = (id: string) => {
        setSelectedTaskIds((current) => {
            const next = new Set(current);

            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }

            return next;
        });
    };

    const clearSelections = () => {
        setSelectedTaskIds(new Set());
    };

    const totals = React.useMemo(() => {
        let pts = 0;
        let credits = 0;
        let legendaryCredits = 0;
        let refreshCredits = 0;

        selectedTaskIds.forEach((id) => {
            const task = tournamentTasks.find((entry) => entry.id === id);

            if (!task) return;

            const metrics = categoryMetrics[task.category];

            if (!metrics) return;

            pts += metrics.points;
            credits += metrics.credits;
            legendaryCredits += metrics.legendaryCredits;
            refreshCredits += metrics.refreshCredits;
        });

        return {
            pts,
            credits,
            legendaryCredits,
            refreshCredits,
        };
    }, [selectedTaskIds]);

    const selectedTasks = React.useMemo(() => {
        return tournamentTasks.filter((task) =>
            selectedTaskIds.has(task.id)
        );
    }, [selectedTaskIds]);

    const resourceTasks = React.useMemo(() => {
        return tournamentTasks.filter(
            (task) => task.resource && task.requiredAmount
        );
    }, []);

    const uniqueResources = React.useMemo(() => {
        return Array.from(
            new Set(
                resourceTasks
                    .map((task) => task.resource)
                    .filter((value): value is string => Boolean(value))
            )
        );
    }, [resourceTasks]);

    const readiness = React.useMemo(() => {
        let ready = 0;
        let needsResources = 0;
        let grind = 0;
        let coordinate = 0;
        let premium = 0;

        selectedTasks.forEach((task) => {
            if (
                task.resource &&
                task.requiredAmount !== undefined
            ) {
                const current = inventory[task.resource] ?? 0;

                if (current >= task.requiredAmount) {
                    ready += 1;
                } else {
                    needsResources += 1;
                }

                return;
            }

            if (task.status === "Ready") ready += 1;
            else if (task.status === "Grind") grind += 1;
            else if (task.status === "Coordinate") coordinate += 1;
            else if (task.status === "Premium") premium += 1;
        });

        return {
            ready,
            needsResources,
            grind,
            coordinate,
            premium,
        };
    }, [selectedTasks, inventory]);

    const copyPlayerPlan = React.useCallback(async () => {
        const lines = [
            `STFC Alliance Tournament Planner`,
            `Ops Level: ${playerLevel}`,
            `Target Hostile Level: ${hostileLevel}`,
            `Points Per Kill: ${currentPointsPerKill}`,
            ``,
            `Selected Tasks`,
            `--------------------------------------------------`,
            ...selectedTasks.map((task) => {
                const metrics = categoryMetrics[task.category];

                const killsNeeded =
                    task.targetPoints !== undefined
                        ? Math.ceil(
                              task.targetPoints / currentPointsPerKill
                          )
                        : null;

                const resourceText =
                    task.resource && task.requiredAmount !== undefined
                        ? ` | ${inventory[task.resource] ?? 0}/${task.requiredAmount} ${task.resource}`
                        : "";

                return [
                    `• ${task.task}`,
                    `  ${task.category} | ${metrics?.points.toLocaleString() ?? 0} tournament pts`,
                    killsNeeded
                        ? `  Estimated kills: ${killsNeeded}`
                        : null,
                    `  Status: ${task.status}${resourceText}`,
                    `  Prep: ${task.prep}`,
                ]
                    .filter(Boolean)
                    .join("\n");
            }),
            ``,
            `Projected Rewards`,
            `--------------------------------------------------`,
            `Tournament Points: ${totals.pts.toLocaleString()}`,
            `Tournament Credits: ${totals.credits.toLocaleString()}`,
            `Legendary Credits: ${totals.legendaryCredits.toLocaleString()}`,
            `Σ Refresh Credits: ${totals.refreshCredits.toLocaleString()}`,
        ];

        await navigator.clipboard.writeText(lines.join("\n"));

        setCopied(true);

        window.setTimeout(() => {
            setCopied(false);
        }, 2500);
    }, [
        selectedTasks,
        playerLevel,
        hostileLevel,
        currentPointsPerKill,
        totals,
        inventory,
    ]);

    return (
        <Frame title="Alliance Tournaments Planner">
            <Stack spacing={3}>
                <Box>
                    <Stack
                        direction="row"
                        spacing={1}
                        alignItems="center"
                        flexWrap="wrap"
                    >
                        <EmojiEventsIcon color="primary" fontSize="large" />

                        <Typography variant="h4" fontWeight="bold">
                            Alliance Tournament Planner
                        </Typography>

                        <Chip
                            label="August 10, 2026"
                            color="primary"
                            variant="outlined"
                        />
                    </Stack>

                    <Typography
                        variant="body1"
                        color="text.secondary"
                        sx={{ mt: 1 }}
                    >
                        Plan tournament tasks, saved resources, hostile grinds,
                        rewards, and reroll strategy before the event begins.
                    </Typography>
                </Box>

                <Alert severity="info">
                    <Stack spacing={1}>
                        <Typography variant="body2">
                            August 10 update applied from the official Scopely
                            reward update: Choice Rewards are extended for this
                            run, Class Honors are reduced to 112, Athena Ship
                            Parts are reduced to 45, Exotic Spirits are
                            corrected to 1,500, Seasonal Advanced Legendary
                            Credits are increased to 1,100, and Σ Refresh Credit
                            rewards are included.
                        </Typography>

                        <Typography variant="caption">
                            Source:{" "}
                            <Link
                                href={officialAugust10UpdateUrl}
                                target="_blank"
                                rel="noreferrer"
                            >
                                Alliance Tournaments Reward Updates and Fixes
                            </Link>
                        </Typography>
                    </Stack>
                </Alert>

                <Card variant="outlined">
                    <CardContent>
                        <Typography variant="h6" gutterBottom>
                            August 10 Rule Notes
                        </Typography>

                        <Grid container spacing={2}>
                            <Grid size={{ xs: 12, md: 6 }}>
                                <Typography
                                    variant="subtitle2"
                                    color="success.main"
                                    gutterBottom
                                >
                                    Fixed or clarified
                                </Typography>

                                <Stack spacing={0.75}>
                                    <Typography variant="body2">
                                        Task descriptions should now match the
                                        intended requirements and scoring.
                                    </Typography>
                                    <Typography variant="body2">
                                        Conqueror Borg Armada wording was
                                        cleaned up where “Uncommon” was
                                        inconsistent.
                                    </Typography>
                                    <Typography variant="body2">
                                        Aggregation Smuggled Studies tasks
                                        consistently require 9,000.
                                    </Typography>
                                    <Typography variant="body2">
                                        Duo Wave Defense tasks track completed
                                        waves, not defeated hostiles.
                                    </Typography>
                                    <Typography variant="body2">
                                        Revenant Solo Armada tasks count all Solo
                                        Armadas.
                                    </Typography>
                                    <Typography variant="body2">
                                        Ra'Ul Reaver Ship Parts text was
                                        corrected from Ra'Ul Raider.
                                    </Typography>
                                </Stack>
                            </Grid>

                            <Grid size={{ xs: 12, md: 6 }}>
                                <Typography
                                    variant="subtitle2"
                                    color="warning.main"
                                    gutterBottom
                                >
                                    Still expected
                                </Typography>

                                <Stack spacing={0.75}>
                                    <Typography variant="body2">
                                        Duplicate tasks may still appear.
                                    </Typography>
                                    <Typography variant="body2">
                                        Some higher-level tasks may still be
                                        offered to players who cannot complete
                                        them at their Ops level.
                                    </Typography>
                                    <Typography variant="body2">
                                        Use this planner as a preparation helper;
                                        the in-game task list is still the final
                                        source when the tournament is live.
                                    </Typography>
                                </Stack>
                            </Grid>
                        </Grid>
                    </CardContent>
                </Card>

                <Paper
                    elevation={3}
                    sx={{
                        p: 2.5,
                        bgcolor: "background.paper",
                        borderRadius: 2,
                    }}
                >
                    <Grid container spacing={2} alignItems="center">
                        <Grid size={{ xs: 12, md: 8 }}>
                            <Typography
                                variant="h6"
                                color="primary"
                                gutterBottom
                            >
                                Planned Targets: {selectedTaskIds.size} Task(s)
                            </Typography>

                            <Stack
                                direction="row"
                                spacing={3}
                                flexWrap="wrap"
                                useFlexGap
                            >
                                <Box>
                                    <Typography
                                        variant="caption"
                                        color="text.secondary"
                                    >
                                        Total Points
                                    </Typography>

                                    <Typography
                                        variant="h5"
                                        fontWeight="bold"
                                        color="success.main"
                                    >
                                        {totals.pts.toLocaleString()}
                                    </Typography>
                                </Box>

                                <Box>
                                    <Typography
                                        variant="caption"
                                        color="text.secondary"
                                    >
                                        Tournament Credits
                                    </Typography>

                                    <Typography
                                        variant="h5"
                                        fontWeight="bold"
                                    >
                                        {totals.credits.toLocaleString()}
                                    </Typography>
                                </Box>

                                <Box>
                                    <Typography
                                        variant="caption"
                                        color="text.secondary"
                                    >
                                        Legendary Credits
                                    </Typography>

                                    <Typography
                                        variant="h5"
                                        fontWeight="bold"
                                    >
                                        {totals.legendaryCredits.toLocaleString()}
                                    </Typography>
                                </Box>

                                <Box>
                                    <Typography
                                        variant="caption"
                                        color="text.secondary"
                                    >
                                        Σ Refresh Credits
                                    </Typography>

                                    <Typography
                                        variant="h5"
                                        fontWeight="bold"
                                        color="info.main"
                                    >
                                        {totals.refreshCredits.toLocaleString()}
                                    </Typography>
                                </Box>
                            </Stack>
                        </Grid>

                        <Grid
                            size={{ xs: 12, md: 4 }}
                            sx={{
                                textAlign: {
                                    xs: "left",
                                    md: "right",
                                },
                            }}
                        >
                            <Stack
                                direction="row"
                                spacing={1}
                                justifyContent={{
                                    xs: "flex-start",
                                    md: "flex-end",
                                }}
                            >
                                <Button
                                    variant="outlined"
                                    color="secondary"
                                    startIcon={<RestartAltIcon />}
                                    onClick={clearSelections}
                                    disabled={selectedTaskIds.size === 0}
                                >
                                    Reset
                                </Button>

                                <Button
                                    variant="contained"
                                    startIcon={<ContentCopyIcon />}
                                    onClick={copyPlayerPlan}
                                    disabled={selectedTaskIds.size === 0}
                                >
                                    {copied
                                        ? "Copied Plan!"
                                        : "Copy My Plan"}
                                </Button>
                            </Stack>
                        </Grid>
                    </Grid>
                </Paper>

                <Card variant="outlined">
                    <CardContent>
                        <Typography variant="h6">
                            Tournament Readiness
                        </Typography>

                        <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ mb: 2 }}
                        >
                            Readiness is calculated from your selected tasks
                            and saved-resource inventory.
                        </Typography>

                        <Stack
                            direction="row"
                            spacing={1}
                            flexWrap="wrap"
                            useFlexGap
                        >
                            <Chip
                                label={`Ready: ${readiness.ready}`}
                                color="success"
                            />

                            <Chip
                                label={`Need resources: ${readiness.needsResources}`}
                                color="info"
                            />

                            <Chip
                                label={`Need grinding: ${readiness.grind}`}
                                color="warning"
                            />

                            <Chip
                                label={`Need coordination: ${readiness.coordinate}`}
                                color="secondary"
                            />

                            <Chip
                                label={`Premium: ${readiness.premium}`}
                                color="error"
                            />
                        </Stack>
                    </CardContent>
                </Card>

                <Card variant="outlined">
                    <CardContent>
                        <Typography variant="h6">
                            Saved Resource Inventory
                        </Typography>

                        <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ mb: 2 }}
                        >
                            Enter what you currently have saved. The task table
                            will show whether resource objectives are ready.
                        </Typography>

                        <Grid container spacing={2}>
                            {uniqueResources.map((resource) => (
                                <Grid
                                    key={resource}
                                    size={{
                                        xs: 12,
                                        sm: 6,
                                        md: 4,
                                    }}
                                >
                                    <TextField
                                        fullWidth
                                        size="small"
                                        type="number"
                                        label={resource}
                                        value={inventory[resource] ?? ""}
                                        onChange={(event) => {
                                            const value =
                                                Number(event.target.value) || 0;

                                            setInventory((current) => ({
                                                ...current,
                                                [resource]: value,
                                            }));
                                        }}
                                        inputProps={{
                                            min: 0,
                                        }}
                                    />
                                </Grid>
                            ))}
                        </Grid>
                    </CardContent>
                </Card>

                <Card variant="outlined">
                    <CardContent>
                        <Typography variant="h6">
                            Hostile Kill Calculator
                        </Typography>

                        <Typography
                            variant="body2"
                            color="text.secondary"
                            gutterBottom
                        >
                            Used for tournament objectives scored from hostile
                            level difference.
                        </Typography>

                        <Stack
                            direction={{
                                xs: "column",
                                sm: "row",
                            }}
                            spacing={2}
                            sx={{ mt: 1.5 }}
                        >
                            <TextField
                                label="Your Ops Level"
                                type="number"
                                size="small"
                                value={playerLevel}
                                onChange={(event) =>
                                    setPlayerLevel(
                                        Number(event.target.value)
                                    )
                                }
                                sx={{ width: 150 }}
                            />

                            <TextField
                                label="Target Hostile Level"
                                type="number"
                                size="small"
                                value={hostileLevel}
                                onChange={(event) =>
                                    setHostileLevel(
                                        Number(event.target.value)
                                    )
                                }
                                sx={{ width: 180 }}
                            />

                            <Alert
                                severity="info"
                                sx={{
                                    flex: 1,
                                    py: 0,
                                    alignItems: "center",
                                }}
                            >
                                Level Delta:{" "}
                                <strong>
                                    {hostileLevel - playerLevel > 0
                                        ? `+${hostileLevel - playerLevel}`
                                        : hostileLevel - playerLevel}
                                </strong>
                                {" | "}
                                <strong>
                                    {currentPointsPerKill} pts/kill
                                </strong>
                            </Alert>
                        </Stack>
                    </CardContent>
                </Card>

                <Card variant="outlined">
                    <CardContent>
                        <Stack
                            direction={{
                                xs: "column",
                                md: "row",
                            }}
                            spacing={2}
                            justifyContent="space-between"
                            alignItems={{
                                xs: "flex-start",
                                md: "center",
                            }}
                        >
                            <Box>
                                <Typography variant="h6">
                                    Available Tournament Tasks
                                </Typography>

                                <Typography
                                    variant="body2"
                                    color="text.secondary"
                                >
                                    Select the tasks you want to include in your
                                    tournament plan.
                                </Typography>
                            </Box>

                            <Stack
                                direction="row"
                                spacing={2}
                                alignItems="center"
                                flexWrap="wrap"
                                useFlexGap
                            >
                                <FormControlLabel
                                    control={
                                        <Switch
                                            checked={freeOnly}
                                            onChange={(event) =>
                                                setFreeOnly(
                                                    event.target.checked
                                                )
                                            }
                                        />
                                    }
                                    label="Hide Premium"
                                />

                                <TextField
                                    select
                                    label="Grade Segment"
                                    size="small"
                                    value={gradeFilter}
                                    onChange={(event) =>
                                        setGradeFilter(event.target.value)
                                    }
                                    sx={{ width: 150 }}
                                >
                                    {[
                                        "All",
                                        "G3",
                                        "G4",
                                        "G5",
                                        "G6",
                                        "G7",
                                    ].map((grade) => (
                                        <MenuItem
                                            key={grade}
                                            value={grade}
                                        >
                                            {grade}
                                        </MenuItem>
                                    ))}
                                </TextField>
                            </Stack>
                        </Stack>

                        <TableContainer sx={{ mt: 2 }}>
                            <Table size="small">
                                <TableHead>
                                    <TableRow>
                                        <TableCell padding="checkbox">
                                            Select
                                        </TableCell>

                                        <TableCell>
                                            Task Objective
                                        </TableCell>

                                        <TableCell>
                                            Category
                                        </TableCell>

                                        <TableCell>
                                            Status
                                        </TableCell>

                                        <TableCell>
                                            Spend
                                        </TableCell>

                                        <TableCell>
                                            Resource Progress
                                        </TableCell>

                                        <TableCell>
                                            Est. Kills
                                        </TableCell>

                                        <TableCell>
                                            Prep Strategy
                                        </TableCell>
                                    </TableRow>
                                </TableHead>

                                <TableBody>
                                    {filteredTasks.map((task) => {
                                        const isSelected =
                                            selectedTaskIds.has(task.id);

                                        const killsNeeded =
                                            task.targetPoints !== undefined
                                                ? Math.ceil(
                                                      task.targetPoints /
                                                          currentPointsPerKill
                                                  )
                                                : null;

                                        const resourceCurrent =
                                            task.resource
                                                ? inventory[task.resource] ?? 0
                                                : null;

                                        const resourceReady =
                                            task.resource &&
                                            task.requiredAmount !== undefined
                                                ? resourceCurrent! >=
                                                  task.requiredAmount
                                                : null;

                                        return (
                                            <TableRow
                                                key={task.id}
                                                hover
                                                selected={isSelected}
                                                onClick={() =>
                                                    toggleTaskSelection(
                                                        task.id
                                                    )
                                                }
                                                sx={{
                                                    cursor: "pointer",
                                                }}
                                            >
                                                <TableCell padding="checkbox">
                                                    <Checkbox
                                                        checked={isSelected}
                                                        color="primary"
                                                    />
                                                </TableCell>

                                                <TableCell>
                                                    <Typography
                                                        variant="body2"
                                                        fontWeight={
                                                            isSelected
                                                                ? "bold"
                                                                : "normal"
                                                        }
                                                    >
                                                        {task.task}
                                                    </Typography>

                                                    <Typography
                                                        variant="caption"
                                                        color="text.secondary"
                                                    >
                                                        {task.grade}
                                                    </Typography>
                                                </TableCell>

                                                <TableCell>
                                                    <Chip
                                                        label={task.category}
                                                        size="small"
                                                        variant="outlined"
                                                    />
                                                </TableCell>

                                                <TableCell>
                                                    <Chip
                                                        label={
                                                            resourceReady ===
                                                            true
                                                                ? "Ready"
                                                                : resourceReady ===
                                                                    false
                                                                  ? "Save"
                                                                  : task.status
                                                        }
                                                        size="small"
                                                        color={statusChipColor(
                                                            resourceReady ===
                                                                true
                                                                ? "Ready"
                                                                : resourceReady ===
                                                                    false
                                                                  ? "Save"
                                                                  : task.status
                                                        )}
                                                    />
                                                </TableCell>

                                                <TableCell>
                                                    <Chip
                                                        label={
                                                            task.spendType
                                                        }
                                                        size="small"
                                                        color={spendChipColor(
                                                            task.spendType
                                                        )}
                                                        variant={
                                                            task.spendType ===
                                                            "No purchase"
                                                                ? "filled"
                                                                : "outlined"
                                                        }
                                                    />
                                                </TableCell>

                                                <TableCell>
                                                    {task.resource &&
                                                    task.requiredAmount !==
                                                        undefined ? (
                                                        <Chip
                                                            label={`${resourceCurrent?.toLocaleString()} / ${task.requiredAmount.toLocaleString()}`}
                                                            size="small"
                                                            color={
                                                                resourceReady
                                                                    ? "success"
                                                                    : "warning"
                                                            }
                                                            variant="outlined"
                                                        />
                                                    ) : (
                                                        <Typography
                                                            variant="caption"
                                                            color="text.secondary"
                                                        >
                                                            N/A
                                                        </Typography>
                                                    )}
                                                </TableCell>

                                                <TableCell>
                                                    {killsNeeded !== null ? (
                                                        <Chip
                                                            label={`${killsNeeded} kills`}
                                                            size="small"
                                                            color="info"
                                                            variant="outlined"
                                                        />
                                                    ) : (
                                                        <Typography
                                                            variant="caption"
                                                            color="text.secondary"
                                                        >
                                                            N/A
                                                        </Typography>
                                                    )}
                                                </TableCell>

                                                <TableCell>
                                                    <Typography variant="caption">
                                                        {task.prep}
                                                    </Typography>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </TableContainer>
                    </CardContent>
                </Card>

                <Alert severity="warning">
                    Known August 10 issues remain: duplicate tasks may still
                    appear, and tasks above a player's completable Ops range may
                    still occasionally be offered.
                </Alert>
            </Stack>
        </Frame>
    );
}

export {
    AllianceTournamentsPlanner as AllianceTournaments,
};

export default AllianceTournamentsPlanner;
