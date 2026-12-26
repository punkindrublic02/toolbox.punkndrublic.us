export type Dictionary<Key extends string | number, Value> = {
    [key in Key]: Value;
};
export interface SyncMessage {
    data: {
        data: string;
    };
}
export interface JournalsGetMessage {
    journal: RawCombatLog;
}
export interface SyncMessageData {
    battle_results?: RawCombatLog[];
}
export type PlayerId = string;
export type FleetId = number;
export type FleetIdStr = string;
export type ShipId = number;
export type ShipIdStr = string;
export type ShipInfoIdStr = string;
export interface RawActiveBuff {
    expiry_time: any | null;
    ranks: number[];
    buff_id: number;
    activator_id: ShipId;
    attributes: {};
    activation_time: string;
}
export interface RawBridgeOfficer {
    id: number;
    rank: number;
    level: number;
}
export interface RawFleetInfo {
    uid: PlayerId;
    last_update_time: string;
    battle_start_time: string;
    ship_dmg: Dictionary<ShipInfoIdStr, number>;
    ship_shield_dmg: Dictionary<ShipInfoIdStr, number>;
    ship_components: Dictionary<ShipInfoIdStr, number[]>;
    ship_attributes: Dictionary<ShipInfoIdStr, Dictionary<string, number>>;
    ship_stats: Dictionary<ShipInfoIdStr, Dictionary<string, number>>;
    ship_levels: Dictionary<ShipInfoIdStr, number>;
    ship_hps: Dictionary<ShipInfoIdStr, number>;
    ship_shield_hps: Dictionary<ShipInfoIdStr, number>;
    ship_level_percentages: Dictionary<ShipInfoIdStr, number>;
    ship_shield_total_regeneration_durations: Dictionary<ShipInfoIdStr, number>;
    ship_tiers: Dictionary<ShipInfoIdStr, number>;
    internal_stats: any;
    officer_rating: number;
    sensor_rating: number;
    deflector_rating: number;
    defense_rating: number;
    offense_rating: number;
    health_rating: number;
    fleet_id: FleetId;
    course_id: number;
    active_buffs: RawActiveBuff[];
    stats: Dictionary<string, number>;
    attributes: Dictionary<string, number>;
    impulse_speed: number;
    pursuit_target_id: any | null;
    pursued_by_num: number;
    state: number;
    ship_ids: ShipId[];
    hull_ids: number[];
    fleet_grade: number;
    is_active: boolean;
    warp_speed: number;
    warp_distance: number;
    latest_course_vector_x: number;
    latest_course_vector_y: number;
    node_address: {
        planet: any | null;
        system: number;
        galaxy: number;
    };
    warp_data: any;
    warp_time: any | null;
    type: number;
    battle_won: boolean;
    battle_opponent_fleet_id: FleetId;
}
export interface RawFleetData {
    fleet_id: number;
    node_id: number;
    ship_ids: ShipId[];
    hull_ids: number[];
    battle_data_type: number;
    ref_ids: {
        art_file_reference: any;
        loca_id: number;
        art_id: number;
    } | null;
    faction_id: number;
    armada_owner_id: number;
    initial_cargo: any;
    cargo_max: any;
    cargo_max_list: any[];
    initial_cargo_list: any[];
    final_cargo: any;
    final_cargo_list: any[];
    xp_gained: number | null;
    initial_ship_levels: number[];
    final_ship_levels: number[];
    initial_ship_level_percentages: number[];
    final_ship_level_percentages: number[];
    max_ship_shps: number[];
    initial_ship_shps: number[];
    final_ship_shps: number[];
    max_ship_hps: number[];
    initial_ship_hps: number[];
    final_ship_hps: number[];
    officer_rating: number | null;
    offense_rating: number | null;
    defense_rating: number | null;
    health_rating: number | null;
    num_drydocks: number;
    fleets_officers: Dictionary<string, RawBridgeOfficer[]>;
    bridge_officers: RawBridgeOfficer[];
    deployed_fleets: Dictionary<FleetIdStr, RawFleetInfo>;
    deployed_fleet: RawFleetInfo;
}
export interface RawCombatLog {
    battle_time: string;
    battle_type: number;
    battle_context_data: {
        context_data: any;
    };
    chest_drop: any;
    battle_duration: number;
    resources_dropped: Dictionary<string, number>;
    resources_transferred: Dictionary<string, number>;
    initiator_fired_first: boolean;
    initiator_wins: boolean;
    target_id: string;
    system_id: number;
    initiator_id: PlayerId;
    coords: {
        y: number;
        x: number;
    };
    id: number;
    num_references: number;
    target_fleet_data: RawFleetData;
    initiator_fleet_data: RawFleetData;
    battle_log: number[];
}
//# sourceMappingURL=inputTypes.d.ts.map