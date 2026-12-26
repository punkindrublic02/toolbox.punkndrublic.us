import * as React from "react";
import {
  Alert,
  Box,
  Button,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import SendIcon from "@mui/icons-material/Send";

import { Frame } from "../components/Frame";
import { LOCAL_SYNC_BASE_URL } from "../combatlog/components/CombatLog";

const TOKEN_KEY = "stfcBattleAccessToken";

const categories = [
  { value: "bug", label: "Website bug" },
  { value: "parser", label: "Battle parser issue" },
  { value: "ai_answer", label: "AI answer looked wrong" },
  { value: "territory", label: "Territory reminder" },
  { value: "battle_log", label: "Battle log question" },
  { value: "feature", label: "Feature request" },
  { value: "account", label: "Token or account" },
  { value: "other", label: "Other" },
];

const severities = [
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

export function Feedback() {
  const [token, setToken] = React.useState(() => localStorage.getItem(TOKEN_KEY) ?? "");
  const [playerName, setPlayerName] = React.useState(() => localStorage.getItem("stfcPlayerName") ?? "");
  const [category, setCategory] = React.useState("bug");
  const [severity, setSeverity] = React.useState("normal");
  const [subject, setSubject] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [pagePath, setPagePath] = React.useState(() => window.location.pathname);
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<string | undefined>();
  const [error, setError] = React.useState<string | undefined>();

  const saveToken = (value: string) => {
    setToken(value);
    const trimmed = value.trim();
    if (trimmed) localStorage.setItem(TOKEN_KEY, trimmed);
    else localStorage.removeItem(TOKEN_KEY);
  };

  const savePlayerName = (value: string) => {
    setPlayerName(value);
    const trimmed = value.trim();
    if (trimmed) localStorage.setItem("stfcPlayerName", trimmed);
    else localStorage.removeItem("stfcPlayerName");
  };

  const submitFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setResult(undefined);
    setError(undefined);

    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const trimmedToken = token.trim();
      if (trimmedToken) headers.Authorization = `Bearer ${trimmedToken}`;

      const res = await fetch(`${LOCAL_SYNC_BASE_URL}/feedback`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          player_name: playerName,
          category,
          severity,
          subject,
          message,
          page_path: pagePath,
          page_title: document.title,
          url: window.location.href,
          context: {
            userAgent: navigator.userAgent,
            screen: `${window.innerWidth}x${window.innerHeight}`,
          },
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.error ?? `Feedback failed: ${res.status}`);
      setResult(`Feedback #${payload.feedback_id} was submitted.`);
      setSubject("");
      setMessage("");
    } catch (err: any) {
      setError(err?.message ?? "Could not submit feedback");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Frame title="Submit Feedback">
      <Box sx={{ py: 3 }}>
        <Paper component="form" variant="outlined" sx={{ p: 2.5, maxWidth: 900 }} onSubmit={submitFeedback}>
          <Stack spacing={2}>
            <Box>
              <Typography variant="h5">Send Feedback</Typography>
              <Typography variant="body2" color="text.secondary">
                Send website bugs, parser mistakes, bad AI answers, or feature ideas straight into the admin queue.
              </Typography>
            </Box>

            <Stack direction={{ xs: "column", md: "row" }} spacing={2}>
              <TextField
                label="Player name"
                value={playerName}
                onChange={(event) => savePlayerName(event.target.value)}
                helperText="Optional, but useful if the issue is tied to your battles."
                fullWidth
              />
              <TextField
                label="Access token"
                type="password"
                value={token}
                onChange={(event) => saveToken(event.target.value)}
                helperText="Optional. Helps attach feedback to your account."
                fullWidth
              />
            </Stack>

            <Stack direction={{ xs: "column", md: "row" }} spacing={2}>
              <TextField select label="Category" value={category} onChange={(event) => setCategory(event.target.value)} fullWidth>
                {categories.map((option) => (
                  <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                ))}
              </TextField>
              <TextField select label="Priority" value={severity} onChange={(event) => setSeverity(event.target.value)} fullWidth>
                {severities.map((option) => (
                  <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
                ))}
              </TextField>
            </Stack>

            <TextField
              label="Page or battle ID"
              value={pagePath}
              onChange={(event) => setPagePath(event.target.value)}
              fullWidth
            />
            <TextField
              label="Subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              fullWidth
            />
            <TextField
              required
              multiline
              minRows={6}
              label="What should we look at?"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              fullWidth
            />

            {result && <Alert severity="success">{result}</Alert>}
            {error && <Alert severity="error">{error}</Alert>}

            <Box>
              <Button
                type="submit"
                variant="contained"
                startIcon={<SendIcon />}
                disabled={submitting || message.trim().length < 8}
              >
                Submit Feedback
              </Button>
            </Box>
          </Stack>
        </Paper>
      </Box>
    </Frame>
  );
}
