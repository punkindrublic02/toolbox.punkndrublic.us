import * as React from "react";
import {Link as RouterLink} from "react-router-dom";
import {Box, Button, Paper, Stack, Typography} from "@mui/material";
import InsightsIcon from "@mui/icons-material/Insights";
import GroupsIcon from "@mui/icons-material/Groups";
import SyncAltIcon from "@mui/icons-material/SyncAlt";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import {Frame} from "../components/Frame";

export function Home() {
  const returning = !!localStorage.getItem("stfcBattleAccessToken")?.trim();
  return <Frame title="Home">
    <Stack spacing={3} sx={{maxWidth:1120,mx:"auto"}}>
      <Paper variant="outlined" sx={{p:{xs:2.5,md:5},borderRadius:3,
        background:"radial-gradient(ellipse at top right, #154a62, transparent 65%), #0b192b"}}>
        <Stack spacing={2.2} sx={{maxWidth:740}}>
          <Typography variant="overline" color="primary" sx={{letterSpacing:2}}>Star Trek Fleet Command · Player tools</Typography>
          <Typography component="h1" sx={{fontWeight:800,fontSize:"clamp(2rem, 4.5vw, 3.5rem)",lineHeight:1.08}}>
            {returning ? "Review your latest battles" : "Which crew works against your next hostile?"}
          </Typography>
          <Typography sx={{lineHeight:1.6,fontSize:18,color:"#d0e1ef"}}>
            {returning ? "Open a battle to inspect officer triggers and damage by round, or compare crews across your uploads." :
            "Compare crews from shared battle logs by rounds, hull loss and damage. Register to see how your own ships and officers perform."}
          </Typography>
          <Stack direction={{xs:"column",sm:"row"}} spacing={1.25}>
            <Button component={RouterLink} variant="contained" endIcon={<ArrowForwardIcon/>} to={returning?"/my-battles":"/player-start"}>
              {returning?"My battles":"Register or connect"}
            </Button>
            <Button component={RouterLink} variant="outlined" to="/stfc-ai-assist">{returning?"Compare crews":"Try Battle AI without a token"}</Button>
          </Stack>
        </Stack>
      </Paper>
      <Typography component="h2" variant="h5">{returning?"Your account tools":"What your personal token unlocks"}</Typography>
      <Box sx={{display:"grid",gridTemplateColumns:{xs:"1fr",md:"repeat(3, minmax(0,1fr))"},gap:2}}>
        {[
          {icon:<SyncAltIcon/>,title:"Automatic battle logs",copy:"Connect a compatible PC mod to upload fights as you play. Find them later in My Battles.",to:"/player-start",action:"Set up the mod"},
          {icon:<InsightsIcon/>,title:"Your own results",copy:"Compare your uploads separately from shared results. Open a battle to see the shots, repairs and recorded officer activity.",to:"/stfc-ai-assist",action:"Compare crews"},
          {icon:<GroupsIcon/>,title:"Saved crews",copy:"Save a crew from Crew Finder, then open Saved crews in the header to send it to a compatible mod. Confirm Slot 1 in game.",to:returning?"/combatlog":"/player-start",action:returning?"Open battle logs":"See crew setup"},
        ].map(item=><Paper key={item.title} variant="outlined" sx={{p:2.5,borderRadius:2,display:"flex",flexDirection:"column",gap:1.2}}>
          <Box color="primary.main">{item.icon}</Box>
          <Typography component="h3" variant="h6">{item.title}</Typography>
          <Typography color="text.secondary" sx={{flex:1}}>{item.copy}</Typography>
          <Button component={RouterLink} to={item.to} sx={{alignSelf:"flex-start",px:0}} endIcon={<ArrowForwardIcon/>}>{item.action}</Button>
        </Paper>)}
      </Box>
      <Stack direction={{xs:"column",md:"row"}} alignItems={{md:"center"}} spacing={1}>
        <Typography color="text.secondary">No account required</Typography>
        <Button component={RouterLink} to="/combatlog">Preview a battle CSV</Button>
        <Button component={RouterLink} to="/game-mechanics">Game mechanics</Button>
        <Button component={RouterLink} to="/mitigation">Mitigation calculator</Button>
      </Stack>
    </Stack>
  </Frame>;
}
