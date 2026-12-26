const officer = { type: "string", minLength: 1, maxLength: 160, description: "Exact officer name or numeric officer ID as a string" };
const seats = {
    name: { type: "string", minLength: 1, maxLength: 80 },
    captain: officer,
    bridge: { type: "array", items: officer, minItems: 2, maxItems: 2, description: "Two bridge officers excluding captain" },
    below_deck: { type: "array", items: officer, maxItems: 7 }
};
function tool(name: string, description: string, properties: Record<string, unknown> = {}, write = false) {
    return { name, description,
        annotations: { readOnlyHint: !write, destructiveHint: name === "send_crew_to_mod", openWorldHint: false },
        inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
    };
}
export const crewTools = [
    tool("recommend_crew", "Run the website Crew Finder for a parsed battle event ID. Does not send anything.", {
        event_id: { type: "integer", minimum: 1 }
    }),
    tool("list_saved_crews", "List the authenticated account's saved website crews."),
    tool("save_crew_preset", "Save a named crew in the website library without changing the game.", seats, true),
    tool("send_crew_to_mod", "Queue a crew for native Slot 1 only after the user explicitly confirms replacing Slot 1 with this exact crew. Requires in-game Save. Check status before retrying.", {
        ...seats, confirm_replace_slot1: { type: "boolean", enum: [true] }
    }, true),
    tool("crew_transfer_status", "Read the account's latest transfer. Match request_id. Delivered means claimed, submitted means sent by the mod, not verified in game.")
];

export async function callCrewTool(name: string, args: any, base: string, token: string, client?: {id:number; can_write_mcp?:number}) {
    if (!client || client.id <= 0 || !token) throw Error("An individual authenticated MCP account is required.");
    const url = new URL(base);
    if (!["127.0.0.1","localhost","[::1]"].includes(url.hostname) || !["http:","https:"].includes(url.protocol))
        throw Error("Crew tools require a loopback local-sync URL.");
    let path: string;
    let body: string | undefined;
    switch (name) {
        case "recommend_crew":
            if (!Number.isSafeInteger(args.event_id) || args.event_id < 1) throw Error("Invalid battle event ID");
            path = "/battles/" + args.event_id + "/insights?crewFinder=1";
            break;
        case "list_saved_crews": path = "/mod/crews"; break;
        case "crew_transfer_status": path = "/mod/crew-requests/latest"; break;
        case "save_crew_preset":
        case "send_crew_to_mod": {
            if (client.can_write_mcp !== 1) throw Error("MCP write permission required");
            const send = name === "send_crew_to_mod";
            if (send && args.confirm_replace_slot1 !== true) throw Error("Confirm replacement of native Slot 1");
            if (typeof args.name !== "string" || !args.name.trim() || !Array.isArray(args.bridge) ||
                args.bridge.length !== 2 || !Array.isArray(args.below_deck) || args.below_deck.length > 7)
                throw Error("Provide a crew name, two bridge officers and a below_deck array.");
            const resolve = (value: unknown) => {
                if (typeof value !== "string" || !value.trim()) throw Error("Invalid officer");
                return /^\d+$/.test(value.trim()) ? {id:value.trim()} : value.trim();
            };
            const crew = { captain: resolve(args.captain), bridge: args.bridge.map(resolve), below_deck: args.below_deck.map(resolve) };
            path = send ? "/mod/crew-requests" : "/mod/crews";
            body = JSON.stringify(send ? {crew, preset_name:args.name, confirm_replace_slot1:true} : {crew, name:args.name});
            break;
        }
        default: throw Error("Unknown crew tool");
    }
    const response = await fetch(new URL(path, url), {
        method: body ? "POST" : "GET", body, redirect:"error", signal:AbortSignal.timeout(12000),
        headers: {Authorization:"Bearer " + token, "Content-Type":"application/json"}
    });
    const result = await response.json();
    if (!response.ok || response.status === 202 && name === "recommend_crew")
        throw Error(String(result.error || result.message || "Local sync returned HTTP " + response.status).slice(0,300));
    return result;
}
