type Client = { id: number; player_id?: string | null; alliance_id?: string | null };

/** Same ownership/sharing rules as eventAllianceScope, using the existing owner
 * indexes so selecting history does not read every raw battle payload page. */
export function authorizedEventIds(
  client: Client | undefined,
  enforceAlliance: boolean,
  legacyAlliance: string,
) {
  if (!client || client.id === 0)
    return { sql: "SELECT id FROM main.stfc_events", params: [] as any[] };
  const parts = ["SELECT e.id FROM main.stfc_events e WHERE e.uploader_api_client_id=?"];
  const params: any[] = [client.id];
  const enforced = enforceAlliance && !!client.alliance_id;
  if (enforced && client.player_id) {
    parts.push(
      "SELECT e.id FROM main.stfc_events e WHERE e.uploader_player_id=? AND e.uploader_api_client_id IS NULL",
    );
    params.push(client.player_id);
  }
  parts.push(`SELECT e.id FROM main.api_clients owner CROSS JOIN main.stfc_events e
    ON e.uploader_api_client_id=owner.id WHERE owner.is_active=1 AND owner.battlelogs_shared=1`);
  if (enforced) {
    parts.push(`SELECT e.id FROM main.api_clients owner CROSS JOIN main.stfc_events e
      ON e.uploader_player_id=owner.player_id WHERE owner.is_active=1 AND owner.battlelogs_shared=1
      AND owner.player_id IS NOT NULL AND e.uploader_api_client_id IS NULL`);
    parts.push(
      "SELECT e.id FROM main.stfc_events e WHERE e.uploader_api_client_id IS NULL AND e.uploader_alliance_id=?",
    );
    params.push(client.alliance_id);
    if (client.alliance_id === legacyAlliance)
      parts.push(`SELECT e.id FROM main.stfc_events e
      WHERE e.uploader_api_client_id IS NULL AND e.uploader_player_id IS NULL AND e.uploader_alliance_id IS NULL`);
  } else {
    // This includes the nullable-player ownership and shared-player branches.
    parts.push("SELECT e.id FROM main.stfc_events e WHERE e.uploader_api_client_id IS NULL");
  }
  return { sql: parts.join(" UNION "), params };
}
