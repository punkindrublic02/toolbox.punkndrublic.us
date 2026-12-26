import * as React from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import SaveIcon from "@mui/icons-material/Save";

import { Frame } from "../components/Frame";
import { LOCAL_SYNC_BASE_URL } from "../combatlog/components/CombatLog";

type FeedbackRow = {
  feedback_id: number;
  api_client_id: number | null;
  player_name: string | null;
  alliance_id: string | null;
  page_path: string | null;
  page_title: string | null;
  url: string | null;
  category: string;
  severity: string;
  subject: string | null;
  message: string;
  context_json: string | null;
  status: string;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  token_display_name: string | null;
};

const statuses = ["new", "reviewing", "planned", "fixed", "closed", "spam"];

function label(value: string | null | undefined) {
  return value?.trim() || "-";
}

function severityColor(severity: string) {
  if (severity === "urgent") return "error";
  if (severity === "high") return "warning";
  if (severity === "low") return "default";
  return "primary";
}

function parseContext(contextJson: string | null) {
  if (!contextJson) return "";
  try {
    return JSON.stringify(JSON.parse(contextJson), null, 2);
  } catch {
    return contextJson;
  }
}

export function AdminFeedback() {
  const [adminToken, setAdminToken] = React.useState(() => localStorage.getItem("stfcAdminToken") ?? "");
  const [statusFilter, setStatusFilter] = React.useState("new");
  const [feedback, setFeedback] = React.useState<FeedbackRow[]>([]);
  const [counts, setCounts] = React.useState<Record<string, number>>({});
  const [notes, setNotes] = React.useState<Record<number, string>>({});
  const [saving, setSaving] = React.useState<Record<number, boolean>>({});
  const [loading, setLoading] = React.useState(false);
  const [message, setMessage] = React.useState<string | undefined>();
  const [error, setError] = React.useState<string | undefined>();

  const updateAdminToken = (value: string) => {
    setAdminToken(value);
    const trimmed = value.trim();
    if (trimmed) localStorage.setItem("stfcAdminToken", trimmed);
    else localStorage.removeItem("stfcAdminToken");
  };

  const headers = React.useCallback(() => ({
    "Content-Type": "application/json",
    "x-admin-token": adminToken.trim(),
  }), [adminToken]);

  const loadFeedback = React.useCallback(async () => {
    setLoading(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const params = new URLSearchParams({ limit: "150" });
      if (statusFilter !== "all") params.set("status", statusFilter);
      const res = await fetch(`${LOCAL_SYNC_BASE_URL}/admin/feedback?${params}`, { headers: headers() });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error ?? `Admin API returned ${res.status}`);
      const rows = Array.isArray(payload.feedback) ? payload.feedback : [];
      setFeedback(rows);
      setCounts(Object.fromEntries((Array.isArray(payload.counts) ? payload.counts : []).map((row: any) => [row.status, Number(row.count)])));
      setNotes(Object.fromEntries(rows.map((row: FeedbackRow) => [row.feedback_id, row.admin_notes ?? ""])));
    } catch (err: any) {
      setError(err?.message ?? "Could not load feedback");
    } finally {
      setLoading(false);
    }
  }, [headers, statusFilter]);

  React.useEffect(() => {
    if (adminToken.trim()) {
      void loadFeedback();
    }
  }, [adminToken, loadFeedback]);

  const updateFeedback = async (row: FeedbackRow, status: string) => {
    setSaving((current) => ({ ...current, [row.feedback_id]: true }));
    setError(undefined);
    setMessage(undefined);
    try {
      const res = await fetch(`${LOCAL_SYNC_BASE_URL}/admin/feedback/${row.feedback_id}`, {
        method: "PATCH",
        headers: headers(),
        body: JSON.stringify({ status, admin_notes: notes[row.feedback_id] ?? "" }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error ?? `Update failed: ${res.status}`);
      setMessage(`Feedback #${row.feedback_id} updated.`);
      await loadFeedback();
    } catch (err: any) {
      setError(err?.message ?? "Could not update feedback");
    } finally {
      setSaving((current) => ({ ...current, [row.feedback_id]: false }));
    }
  };

  return (
    <Frame title="Admin Feedback">
      <Box sx={{ py: 3 }}>
        <Stack spacing={2}>
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Stack spacing={2}>
              <Box>
                <Typography variant="h5">Feedback Queue</Typography>
                <Typography variant="body2" color="text.secondary">
                  Review website bugs, parser issues, AI answer reports, and feature ideas submitted from the site.
                </Typography>
              </Box>
              <Stack direction={{ xs: "column", md: "row" }} spacing={2} alignItems={{ md: "center" }}>
                <TextField
                  type="password"
                  label="Admin token"
                  value={adminToken}
                  onChange={(event) => updateAdminToken(event.target.value)}
                  sx={{ minWidth: { md: 340 } }}
                />
                <TextField
                  select
                  label="Status"
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value)}
                  sx={{ minWidth: 180 }}
                >
                  <MenuItem value="all">All</MenuItem>
                  {statuses.map((status) => (
                    <MenuItem key={status} value={status}>{status} ({counts[status] ?? 0})</MenuItem>
                  ))}
                </TextField>
                <Button
                  variant="outlined"
                  startIcon={<RefreshIcon />}
                  disabled={!adminToken.trim() || loading}
                  onClick={loadFeedback}
                >
                  Refresh
                </Button>
              </Stack>
            </Stack>
          </Paper>

          {loading && <LinearProgress />}
          {message && <Alert severity="success">{message}</Alert>}
          {error && <Alert severity="error">{error}</Alert>}

          {!loading && !feedback.length && (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography color="text.secondary">No feedback is currently in this view.</Typography>
            </Paper>
          )}

          {feedback.map((row) => (
            <Paper key={row.feedback_id} variant="outlined" sx={{ p: 2 }}>
              <Stack spacing={1.5}>
                <Stack direction={{ xs: "column", md: "row" }} spacing={1} alignItems={{ md: "center" }}>
                  <Typography variant="h6" sx={{ flexGrow: 1 }}>
                    #{row.feedback_id} {row.subject || row.category}
                  </Typography>
                  <Chip size="small" label={row.status} />
                  <Chip size="small" color={severityColor(row.severity) as any} label={row.severity} />
                  <Chip size="small" variant="outlined" label={row.category} />
                </Stack>

                <Typography variant="body2" color="text.secondary">
                  {new Date(row.created_at).toLocaleString()} · Player {label(row.player_name ?? row.token_display_name)} · Alliance {label(row.alliance_id)}
                </Typography>

                <Typography sx={{ whiteSpace: "pre-wrap" }}>{row.message}</Typography>

                <Stack direction={{ xs: "column", md: "row" }} spacing={1}>
                  <Typography variant="body2" color="text.secondary">Page: {label(row.page_path)}</Typography>
                  {row.url && (
                    <Typography component="a" variant="body2" href={row.url} target="_blank" rel="noreferrer">
                      Open URL
                    </Typography>
                  )}
                </Stack>

                {row.context_json && (
                  <TextField
                    label="Browser context"
                    value={parseContext(row.context_json)}
                    multiline
                    minRows={2}
                    maxRows={5}
                    InputProps={{ readOnly: true }}
                  />
                )}

                <Divider />

                <Stack spacing={1}>
                  <TextField
                    label="Admin notes"
                    multiline
                    minRows={2}
                    value={notes[row.feedback_id] ?? ""}
                    onChange={(event) => setNotes((current) => ({ ...current, [row.feedback_id]: event.target.value }))}
                  />
                  <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                    {statuses.map((status) => (
                      <Button
                        key={status}
                        size="small"
                        variant={row.status === status ? "contained" : "outlined"}
                        startIcon={status === row.status ? <SaveIcon /> : undefined}
                        disabled={Boolean(saving[row.feedback_id])}
                        onClick={() => updateFeedback(row, status)}
                      >
                        {status === row.status ? "Save Notes" : status}
                      </Button>
                    ))}
                  </Stack>
                </Stack>
              </Stack>
            </Paper>
          ))}
        </Stack>
      </Box>
    </Frame>
  );
}
