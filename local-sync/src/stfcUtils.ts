// STFC utility helpers.

export const roundTo2 = (x: number) => Math.round((x + Number.EPSILON) * 100.0) / 100.0;

export function getWeaponDamageType(weaponData: any): string {
    if (!weaponData) return "Unknown";
    // Check standard STFC weapon properties
    if (weaponData.is_energy || weaponData.type?.toLowerCase().includes('energy')) return "Energy";
    if (weaponData.is_kinetic || weaponData.type?.toLowerCase().includes('kinetic')) return "Kinetic";
    return "Standard";
}

export const lookupComponent = (id: any, gameData: any) => {
    return gameData?.components?.[id] || { displayName: `Unknown (${id})`, component: { data: {} } };
};

export const lookupBattleLogAbility = (abilityId: any, officerId: any, gameData: any) => {
    const ability = gameData?.abilities?.[abilityId];
    return {
        source: officerId || "Ability",
        sourceDisplayName: officerId,
        abilityDisplayName: ability?.name || abilityId
    };
}
