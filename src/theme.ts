import { alpha, createTheme } from "@mui/material/styles";

export const stfcTheme = createTheme({
  palette: {
    mode: "dark",
    primary: {
      main: "#5ee7ff",
      dark: "#0891b2",
      light: "#b8f4ff",
      contrastText: "#0f172a",
    },
    secondary: {
      main: "#ffcc66",
      dark: "#c47d13",
      light: "#fff2a8",
      contrastText: "#0f172a",
    },
    error: {
      main: "#ff5a68",
      light: "#ff9aa2",
    },
    warning: {
      main: "#ff9f43",
    },
    info: {
      main: "#7dd3fc",
    },
    success: {
      main: "#58f2a8",
    },
    background: {
      default: "#030711",
      paper: "#0c1222",
    },
    text: {
      primary: "#f8fbff",
      secondary: "#9fb4c9",
    },
    divider: "rgba(126, 231, 255, 0.18)",
  },
  shape: {
    borderRadius: 6,
  },
  typography: {
    fontFamily: [
      "Inter",
      "-apple-system",
      "BlinkMacSystemFont",
      '"Segoe UI"',
      "Roboto",
      "sans-serif",
    ].join(","),
    h4: { fontWeight: 900, letterSpacing: 0, textTransform: "uppercase" },
    h5: { fontWeight: 850, letterSpacing: 0, textTransform: "uppercase" },
    h6: { fontWeight: 800, letterSpacing: 0 },
    subtitle2: { fontWeight: 850, textTransform: "uppercase", letterSpacing: "0.06em" },
    button: { fontWeight: 850, letterSpacing: 0 },
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: "#030711",
          backgroundImage:
            "radial-gradient(circle at 20% 0%, rgba(94, 231, 255, 0.08), transparent 26rem), linear-gradient(180deg, rgba(255, 204, 102, 0.035), transparent 18rem)",
          scrollbarColor: "#5ee7ff #030711",
        },
        "::-webkit-scrollbar": {
          width: 10,
          height: 10,
        },
        "::-webkit-scrollbar-track": {
          background: "#030711",
        },
        "::-webkit-scrollbar-thumb": {
          background: "linear-gradient(180deg, #5ee7ff, #ff9ae6)",
          borderRadius: 0,
          border: "2px solid #030711",
        },
        "::selection": {
          backgroundColor: "rgba(255, 204, 102, 0.35)",
        },
      },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          backgroundColor: "#050812",
          backgroundImage: "linear-gradient(90deg, #ffcc66 0 12px, #050812 12px 18px, #5ee7ff 18px 28px, #050812 28px)",
          borderBottom: "2px solid rgba(94, 231, 255, 0.42)",
          boxShadow: "0 10px 32px rgba(0, 0, 0, 0.55)",
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          backgroundColor: "#050812",
          color: "#f3f4f6",
          borderRight: "2px solid rgba(94, 231, 255, 0.28)",
          backgroundImage:
            "linear-gradient(180deg, rgba(255, 204, 102, 0.10), transparent 8rem), linear-gradient(90deg, rgba(255, 154, 230, 0.18) 0 7px, transparent 7px)",
        },
      },
    },
    MuiListItemIcon: {
      styleOverrides: {
        root: {
          color: "#5ee7ff",
          minWidth: 36,
        },
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: {
          borderRadius: "0 999px 999px 0",
          margin: "2px 8px",
          color: "#aab8ca",
          borderLeft: "6px solid transparent",
          transition: "all 0.2s ease-in-out",
          "&:hover": {
            backgroundColor: "rgba(94, 231, 255, 0.10)",
            color: "#5ee7ff",
          },
          "&.Mui-selected": {
            backgroundColor: "rgba(94, 231, 255, 0.16)",
            color: "#ffffff",
            borderLeftColor: "#ffcc66",
            "& .MuiListItemIcon-root": {
              color: "#ffcc66",
            },
          },
        },
      },
    },
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: "none",
          backgroundColor: "#0c1222",
          border: "1px solid rgba(94, 231, 255, 0.18)",
          boxShadow: "inset 6px 0 0 rgba(255, 204, 102, 0.72), 0 12px 28px rgba(0, 0, 0, 0.35)",
        },
      },
    },
    MuiTableHead: {
      styleOverrides: {
        root: {
          backgroundColor: "#111827",
          "& .MuiTableCell-head": {
            color: "#5ee7ff",
            fontWeight: 900,
            textTransform: "uppercase",
            fontSize: "0.75rem",
            letterSpacing: "0.04em",
            borderBottom: "2px solid rgba(94, 231, 255, 0.34)",
          },
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: {
          borderBottom: "1px solid rgba(94, 231, 255, 0.10)",
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          borderRadius: "999px",
          fontWeight: 850,
          fontSize: "0.75rem",
          textTransform: "uppercase",
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: "999px",
          textTransform: "none",
          fontWeight: 850,
          boxShadow: "none",
          "&:hover": {
            boxShadow: "0 0 0 2px rgba(94, 231, 255, 0.22)",
          },
        },
        containedPrimary: {
          backgroundColor: "#5ee7ff",
          color: "#06101f",
          "&:hover": {
            backgroundColor: "#b8f4ff",
          },
        },
        containedSecondary: {
          backgroundColor: "#ffcc66",
          color: "#111827",
          "&:hover": {
            backgroundColor: "#fff2a8",
          },
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: 2,
          backgroundColor: "rgba(3, 7, 17, 0.72)",
          "& .MuiOutlinedInput-notchedOutline": {
            borderColor: "rgba(94, 231, 255, 0.25)",
          },
          "&:hover .MuiOutlinedInput-notchedOutline": {
            borderColor: "rgba(255, 204, 102, 0.58)",
          },
          "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
            borderColor: "#5ee7ff",
            borderWidth: 2,
          },
        },
      },
    },
    MuiListSubheader: {
      styleOverrides: {
        root: {
          backgroundColor: "transparent",
          color: "#ffcc66",
          fontSize: "0.72rem",
          fontWeight: 900,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
        },
      },
    },
    MuiAlert: {
      styleOverrides: {
        root: {
          borderRadius: 2,
          border: "1px solid rgba(94, 231, 255, 0.22)",
        },
      },
    },
  },
});
