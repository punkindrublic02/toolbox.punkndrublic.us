import { Home as HomeIcon, ExpandLess as ExpandLessIcon, ExpandMore as ExpandMoreIcon } from "@mui/icons-material";
import { SavedCrewsButton } from "../combatlog/components/SendCrewToMod";
import { LOCAL_SYNC_BASE_URL } from "../localSyncBase";
import * as React from "react";
import { Link as RouterLink, LinkProps as RouterLinkProps, useLocation } from "react-router-dom";
import {
  AppBar,
  Box,
  Drawer,
  CssBaseline,
  Toolbar,
  List,
  Typography,
  Divider,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Collapse,
  useMediaQuery,
  Chip,
  IconButton,
  Tooltip,
} from "@mui/material";
import {
  Person as PersonIcon,
  Settings as SettingsIcon,
  Flight as FlightIcon,
  FlashOn as FlashOnIcon,
  Groups as GroupsIcon,
  Info as InfoIcon,
  EventNote as EventNoteIcon,
  Radar as RadarIcon,
  Article as ArticleIcon,
  QueryStats as QueryStatsIcon,
  RocketLaunch as RocketLaunchIcon,
  ManageSearch as ManageSearchIcon,
  Map as MapIcon,
  HolidayVillage as HolidayVillageIcon,
  EmojiEvents as EmojiEventsIcon,
  TravelExplore as TravelExploreIcon,
  CompareArrows as CompareArrowsIcon,
  FactCheck as FactCheckIcon,
  SmartToy as SmartToyIcon,
  Feedback as FeedbackIcon,
  AdminPanelSettings as AdminPanelSettingsIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from "@mui/icons-material";
import { alpha } from "@mui/material/styles";

const drawerWidth = 240;

interface ListItemLinkProps {
  icon?: React.ReactElement;
  primary: string;
  to: string;
}

function ListItemLink(props: ListItemLinkProps) {
  const { icon, primary, to } = props;
  const location = useLocation();
  const selected = location.pathname === to || (to !== "/" && location.pathname.startsWith(`${to}/`));

  const renderLink = React.useMemo(
    () =>
      React.forwardRef<any, Omit<RouterLinkProps, "to">>((itemProps, ref) => (
        <RouterLink to={to} ref={ref} {...itemProps} />
      )),
    [to],
  );

  return (
    <li>
      <ListItemButton
        component={renderLink}
        selected={selected}
        sx={{
          mx: 1,
          my: 0.25,
          borderRadius: 1,
          minHeight: 38,
          "&.Mui-selected": {
            color: "common.white",
            backgroundColor: alpha("#6fb6e8", 0.2),
            borderLeftColor: "secondary.main",
          },
          "&.Mui-selected:hover": {
            backgroundColor: alpha("#6fb6e8", 0.26),
          },
        }}
      >
        {icon ? <ListItemIcon>{icon}</ListItemIcon> : null}
        <ListItemText
          primary={primary}
          primaryTypographyProps={{
            fontSize: 13.5,
            fontWeight: selected ? 700 : 500,
            noWrap: true,
          }}
        />
      </ListItemButton>
    </li>
  );
}

function NavGroup({title,paths,children}:{title:string;paths:string[];children:React.ReactNode}) {
  const {pathname}=useLocation();
  const [expanded,setExpanded]=React.useState(()=>paths.some(path=>pathname===path || pathname.startsWith(path+"/")));
  return <>
    <Divider/>
    <ListItemButton aria-label={title} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>
      <ListItemText primary={title} primaryTypographyProps={{fontWeight:700,fontSize:14}}/>
      {expanded ? <ExpandLessIcon/> : <ExpandMoreIcon/>}
    </ListItemButton>
    <Collapse in={expanded} unmountOnExit><List dense disablePadding>{children}</List></Collapse>
  </>;
}

export interface FrameProps {
  children?: React.ReactNode;
  title: string;
}

export function Frame(props: FrameProps) {
  const { children, title } = props;
  const desktop = useMediaQuery("(min-width: 900px)", {noSsr:true});
  const [mobileOpen,setMobileOpen] = React.useState(false);
  const [desktopOpen,setDesktopOpen] = React.useState(true);
  const navOpen = desktop ? desktopOpen : mobileOpen;
  const setNavOpen = desktop ? setDesktopOpen : setMobileOpen;
  const location = useLocation();
  React.useEffect(()=>setMobileOpen(false),[location.pathname,desktop]);
  const navContent = (
    <Box sx={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}>
      <Toolbar sx={{ minHeight: 64 }} />
      <Box sx={{ px: 2, py: 1.5 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: "48px 1fr", gap: 1, mb: 1.5 }}>
          <Box sx={{ bgcolor: "secondary.main", borderRadius: "999px 0 0 999px" }} />
          <Box sx={{ bgcolor: "primary.main", borderRadius: "0 999px 999px 0", minHeight: 18 }} />
        </Box>
        <Typography variant="overline" sx={{ color: alpha("#fff2a8", 0.86), letterSpacing: "0.08em", fontWeight: 900 }}>
          Battle Evidence
        </Typography>
        <Typography variant="body2" sx={{ color: alpha("#dce8f5", 0.82), lineHeight: 1.35 }}>
          Review fights and compare crews.
        </Typography>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden", pb: 2 }}>
        <List>
          <ListItemLink to="/" primary="Home" icon={<HomeIcon />} />
          <ListItemLink to="/player-start" primary="Register / setup" icon={<RocketLaunchIcon />} />
          <ListItemLink to="/my-battles" primary="My Battles" icon={<ManageSearchIcon />} />
          <ListItemLink to="/stfc-ai-assist" primary="Battle AI" icon={<SmartToyIcon />} />
        </List>
        <NavGroup title="Battles" paths={["/combatlogs","/combatlog","/battle-compare","/run-insights","/battle-stats"]}>
          <ListItemLink to="/combatlogs" primary="Battle Log Explorer" icon={<FlashOnIcon />} />
          <ListItemLink to="/combatlog" primary="Parsed Battle Logs" icon={<FlashOnIcon />} />
          <ListItemLink to="/battle-compare" primary="Compare battles" icon={<CompareArrowsIcon />} />
          <ListItemLink to="/run-insights" primary="Run Insights" icon={<QueryStatsIcon />} />
          <ListItemLink to="/battle-stats" primary="Battle Stats" icon={<QueryStatsIcon />} />
        </NavGroup>
        <NavGroup title="Ships and officers" paths={["/ship-comparison","/officer-setups","/simulator","/mitigation","/hostiles-by-hhp"]}>
          <ListItemLink to="/ship-comparison" primary="Ship Build Compare" icon={<FlashOnIcon />} />
          <ListItemLink to="/officer-setups" primary="Officer Setups" icon={<GroupsIcon />} />
          <ListItemLink to="/simulator" primary="Simulator" icon={<FlashOnIcon />} />
          <ListItemLink to="/mitigation" primary="Mitigation" icon={<FlashOnIcon />} />
          <ListItemLink to="/hostiles-by-hhp" primary="Hostiles by hull" icon={<RadarIcon />} />
        </NavGroup>
        <NavGroup title="Alliance" paths={["/territory","/alliance-events","/alliance-tournaments","/quick-scans","/origin-sector"]}>
          <ListItemLink to="/territory" primary="Territory Refresh" icon={<MapIcon />} />
          <ListItemLink to="/alliance-events" primary="Alliance Events" icon={<EventNoteIcon />} />
          <ListItemLink to="/alliance-tournaments" primary="Alliance Tournaments" icon={<EmojiEventsIcon />} />
          <ListItemLink to="/quick-scans" primary="Quick Scans" icon={<RadarIcon />} />
          <ListItemLink to="/origin-sector" primary="Origin Sector" icon={<FlashOnIcon />} />
        </NavGroup>
        <NavGroup title="Guides and news" paths={["/game-mechanics","/vger-excelsior","/haven","/leslie","/scrapping","/news"]}>
          <ListItemLink to="/game-mechanics" primary="Game Mechanics" icon={<FlashOnIcon />} />
          <ListItemLink to="/vger-excelsior" primary="V'Ger / Excelsior" icon={<TravelExploreIcon />} />
          <ListItemLink to="/haven" primary="Haven Buildings" icon={<HolidayVillageIcon />} />
          <ListItemLink to="/leslie" primary="Leslie" icon={<FlashOnIcon />} />
          <ListItemLink to="/scrapping" primary="Scrapping" icon={<FlashOnIcon />} />
          <ListItemLink to="/news" primary="STFC News" icon={<ArticleIcon />} />
        </NavGroup>
        <NavGroup title="Help and diagnostics" paths={["/feedback","/about","/parser-diagnostics","/admin/feedback"]}>
          <ListItemLink to="/feedback" primary="Submit Feedback" icon={<FeedbackIcon />} />
          <ListItemLink to="/about" primary="About" icon={<InfoIcon />} />
          <ListItemLink to="/parser-diagnostics" primary="Parser Diagnostics" icon={<FactCheckIcon />} />
          <ListItemLink to="/admin/feedback" primary="Admin Feedback" icon={<AdminPanelSettingsIcon />} />
        </NavGroup>
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: "flex", height: "100vh", minHeight: 0, overflow: "hidden", backgroundColor: "background.default" }}>
      <CssBaseline />
      <AppBar
        position="fixed"
        elevation={0}
        sx={{
          zIndex: (theme) => theme.zIndex.drawer + 1,
          borderBottom: 1,
          borderColor: alpha("#ffffff", 0.14),
        }}
      >
        <Toolbar sx={{ minHeight: 64, gap: 1.5 }}>
          <Tooltip title={navOpen ? "Hide navigation" : "Show navigation"}>
            <IconButton color="inherit" onClick={() => setNavOpen((current) => !current)} aria-label={navOpen ? "Hide navigation" : "Show navigation"}>
              {navOpen ? <ChevronLeftIcon /> : <ChevronRightIcon />}
            </IconButton>
          </Tooltip>
          <Box
            sx={{
              display: {xs:"none",sm:"block"},
              width: 120,
              height: 28,
              borderRadius: "999px 0 0 999px",
              bgcolor: "secondary.main",
              boxShadow: `inset -14px 0 0 ${alpha("#030711", 0.95)}`,
              flexShrink: 0,
            }}
          />
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography variant="caption" sx={{ letterSpacing: "0.08em", color: alpha("#ffffff", 0.72), fontWeight: 900 }}>
              STFC TOOLBOX
            </Typography>
            <Typography variant="h6" noWrap sx={{ lineHeight: 1.15, textTransform: "uppercase" }}>
              {title}
            </Typography>
          </Box>
          <SavedCrewsButton base={LOCAL_SYNC_BASE_URL}/>
          <Chip component={RouterLink} clickable to="/player-start"
            size="small"
            label={localStorage.getItem("stfcBattleAccessToken") ? "Player setup" : "Register"}
            sx={{
              display: {xs:"none",md:"inline-flex"},
              color: "secondary.contrastText",
              bgcolor: "secondary.main",
              fontWeight: 800,
            }}
          />
        </Toolbar>
      </AppBar>
      <Drawer
        variant="temporary"
        open={!desktop && mobileOpen}
        onClose={() => setMobileOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{
          display: { xs: "block", md: "none" },
          [`& .MuiDrawer-paper`]: {
            width: drawerWidth,
            height: "100vh",
            overflow: "hidden",
            boxSizing: "border-box",
          },
        }}
      >
        {navContent}
      </Drawer>
      {desktop && desktopOpen && (
        <Drawer
          variant="permanent"
          sx={{
            width: drawerWidth,
            flexShrink: 0,
            display: { xs: "none", md: "block" },
            [`& .MuiDrawer-paper`]: {
              width: drawerWidth,
              height: "100vh",
              overflow: "hidden",
              boxSizing: "border-box",
              borderRight: 0,
            },
          }}
        >
          {navContent}
        </Drawer>
      )}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          height: "100vh",
          minHeight: 0,
          overflowY: "auto",
          overflowX: "hidden",
          WebkitOverflowScrolling: "touch",
          px: { xs: 1.25, sm: 2, lg: 3 },
          py: 3,
        }}
      >
        <Toolbar />
        <Box
          sx={{
            maxWidth: 1540,
            mx: "auto",
            position: "relative",
            pb: 4,
            "&::before": {
              content: '""',
              display: "block",
              height: 12,
              mb: 2,
              borderRadius: "999px",
              background: "linear-gradient(90deg, #ffcc66 0 18%, #ff9ae6 18% 34%, #5ee7ff 34% 100%)",
            },
          }}
        >
          {children}
        </Box>
      </Box>
    </Box>
  );
}
