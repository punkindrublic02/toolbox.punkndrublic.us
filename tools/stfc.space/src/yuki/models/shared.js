export var RequirementType;
(function (RequirementType) {
    RequirementType["BuildingLevel"] = "BuildingLevel";
    RequirementType["FactionRank"] = "FactionRank";
    RequirementType["ResearchLevel"] = "ResearchLevel";
    RequirementType["AllianceLevel"] = "AllianceLevel";
})(RequirementType || (RequirementType = {}));
export var Rarity;
(function (Rarity) {
    Rarity[Rarity["Base"] = 0] = "Base";
    Rarity[Rarity["Common"] = 1] = "Common";
    Rarity[Rarity["Uncommon"] = 2] = "Uncommon";
    Rarity[Rarity["Rare"] = 3] = "Rare";
    Rarity[Rarity["Epic"] = 4] = "Epic";
})(Rarity || (Rarity = {}));
export function filterRarity(filterRarity, rarity) {
    if (filterRarity == -1) {
        return true;
    }
    switch (rarity) {
        case "Common":
        case Rarity.Common:
            return filterRarity == 1;
        case "Uncommon":
        case Rarity.Uncommon:
            return filterRarity == 2;
        case "Rare":
        case Rarity.Rare:
            return filterRarity == 3;
        case "Epic":
        case Rarity.Epic:
            return filterRarity == 4;
    }
    return true;
}
export var ItemType;
(function (ItemType) {
    ItemType[ItemType["Component"] = 0] = "Component";
    ItemType[ItemType["Blueprint"] = 1] = "Blueprint";
    ItemType[ItemType["Resource"] = 3] = "Resource";
    ItemType[ItemType["Mission"] = 5] = "Mission";
    ItemType[ItemType["Connection"] = 6] = "Connection";
    ItemType[ItemType["Consumable"] = 8] = "Consumable";
    ItemType[ItemType["Officer"] = 9] = "Officer";
    ItemType[ItemType["OfficerShard"] = 11] = "OfficerShard";
    ItemType[ItemType["Cosmetic"] = 12] = "Cosmetic";
    ItemType[ItemType["Shield"] = 103] = "Shield";
})(ItemType || (ItemType = {}));
export var AbilityFlag;
(function (AbilityFlag) {
    AbilityFlag[AbilityFlag["BuildingCost"] = 0] = "BuildingCost";
    AbilityFlag[AbilityFlag["BuildingSpeed"] = 1] = "BuildingSpeed";
    AbilityFlag[AbilityFlag["ResearchCost"] = 2] = "ResearchCost";
    AbilityFlag[AbilityFlag["ResearchSpeed"] = 3] = "ResearchSpeed";
    AbilityFlag[AbilityFlag["ComponentCost"] = 4] = "ComponentCost";
    AbilityFlag[AbilityFlag["ShipBuildSpeed"] = 5] = "ShipBuildSpeed";
    AbilityFlag[AbilityFlag["ShipBuildCost"] = 6] = "ShipBuildCost";
    AbilityFlag[AbilityFlag["ShipTierUpSpeed"] = 7] = "ShipTierUpSpeed";
    // Ship related stuff
    AbilityFlag[AbilityFlag["WeaponAllDamage"] = 8] = "WeaponAllDamage";
    AbilityFlag[AbilityFlag["WeaponShots"] = 9] = "WeaponShots";
    AbilityFlag[AbilityFlag["WwaponWarmup"] = 10] = "WwaponWarmup";
    AbilityFlag[AbilityFlag["WeaponCooldown"] = 11] = "WeaponCooldown";
    AbilityFlag[AbilityFlag["Accuracy"] = 12] = "Accuracy";
    AbilityFlag[AbilityFlag["Peneration"] = 13] = "Peneration";
    AbilityFlag[AbilityFlag["Modulation"] = 14] = "Modulation";
    AbilityFlag[AbilityFlag["Dodge"] = 15] = "Dodge";
    AbilityFlag[AbilityFlag["Armor"] = 16] = "Armor";
    AbilityFlag[AbilityFlag["Absorption"] = 17] = "Absorption";
    AbilityFlag[AbilityFlag["CritChance"] = 18] = "CritChance";
    AbilityFlag[AbilityFlag["CritDamage"] = 19] = "CritDamage";
    AbilityFlag[AbilityFlag["MiningRate"] = 20] = "MiningRate";
    AbilityFlag[AbilityFlag["ImpulseSpeed"] = 21] = "ImpulseSpeed";
    AbilityFlag[AbilityFlag["WarpSpeed"] = 22] = "WarpSpeed";
    AbilityFlag[AbilityFlag["WarpRange"] = 23] = "WarpRange";
    AbilityFlag[AbilityFlag["Defense"] = 24] = "Defense";
    AbilityFlag[AbilityFlag["Piercing"] = 25] = "Piercing";
    AbilityFlag[AbilityFlag["RepairTime"] = 26] = "RepairTime";
    AbilityFlag[AbilityFlag["RepairCost"] = 27] = "RepairCost";
    AbilityFlag[AbilityFlag["CargoCapacity"] = 28] = "CargoCapacity";
    AbilityFlag[AbilityFlag["CargoProtection"] = 29] = "CargoProtection";
    AbilityFlag[AbilityFlag["ShieldHp"] = 30] = "ShieldHp";
    AbilityFlag[AbilityFlag["HullHp"] = 31] = "HullHp";
    AbilityFlag[AbilityFlag["ShieldRegenTime"] = 32] = "ShieldRegenTime";
    AbilityFlag[AbilityFlag["ShieldMitigation"] = 33] = "ShieldMitigation";
    // Other generic stuff
    AbilityFlag[AbilityFlag["XpReward"] = 34] = "XpReward";
    AbilityFlag[AbilityFlag["OfficerStats"] = 35] = "OfficerStats";
    AbilityFlag[AbilityFlag["ResourceProduction"] = 36] = "ResourceProduction";
    AbilityFlag[AbilityFlag["ResourceProductionStorage"] = 37] = "ResourceProductionStorage";
    AbilityFlag[AbilityFlag["WarehouseStorage"] = 38] = "WarehouseStorage";
    AbilityFlag[AbilityFlag["VaulStorage"] = 39] = "VaulStorage";
    AbilityFlag[AbilityFlag["ScrapSpeed"] = 40] = "ScrapSpeed";
    AbilityFlag[AbilityFlag["FactionPointRewards"] = 41] = "FactionPointRewards";
    AbilityFlag[AbilityFlag["FactionPointLossReductionFed"] = 42] = "FactionPointLossReductionFed";
    AbilityFlag[AbilityFlag["FactionPointLossReductionKlg"] = 43] = "FactionPointLossReductionKlg";
    AbilityFlag[AbilityFlag["FactionPointLossReductionRom"] = 44] = "FactionPointLossReductionRom";
    AbilityFlag[AbilityFlag["ArmadaSize"] = 45] = "ArmadaSize";
    AbilityFlag[AbilityFlag["DiscoEfficiency"] = 46] = "DiscoEfficiency";
    AbilityFlag[AbilityFlag["CloakCooldown"] = 47] = "CloakCooldown";
    AbilityFlag[AbilityFlag["CloakDuration"] = 48] = "CloakDuration";
    AbilityFlag[AbilityFlag["CloakCost"] = 49] = "CloakCost";
    AbilityFlag[AbilityFlag["CloakHiddenChance"] = 50] = "CloakHiddenChance";
    AbilityFlag[AbilityFlag["CerritosCooldown"] = 51] = "CerritosCooldown";
    AbilityFlag[AbilityFlag["CerritosDuration"] = 52] = "CerritosDuration";
    AbilityFlag[AbilityFlag["BelowDeckAbility"] = 53] = "BelowDeckAbility";
    AbilityFlag[AbilityFlag["AmalgamBonus"] = 54] = "AmalgamBonus";
    AbilityFlag[AbilityFlag["RepairCostEfficiency"] = 55] = "RepairCostEfficiency";
    AbilityFlag[AbilityFlag["FactionPointGainFed"] = 56] = "FactionPointGainFed";
    AbilityFlag[AbilityFlag["FactionPointGainKlg"] = 57] = "FactionPointGainKlg";
    AbilityFlag[AbilityFlag["FactionPointGainRom"] = 58] = "FactionPointGainRom";
    AbilityFlag[AbilityFlag["HostileCargo"] = 59] = "HostileCargo";
    AbilityFlag[AbilityFlag["StellaBonus"] = 60] = "StellaBonus";
    AbilityFlag[AbilityFlag["NanoprobeLootBonus"] = 61] = "NanoprobeLootBonus";
    AbilityFlag[AbilityFlag["ArmadaCargo"] = 62] = "ArmadaCargo";
    AbilityFlag[AbilityFlag["AmalgamHostileLoot"] = 63] = "AmalgamHostileLoot";
    AbilityFlag[AbilityFlag["SupportDuration"] = 64] = "SupportDuration";
    AbilityFlag[AbilityFlag["HangarSize"] = 65] = "HangarSize";
    AbilityFlag[AbilityFlag["InternalUnused"] = 66] = "InternalUnused";
    AbilityFlag[AbilityFlag["AddState"] = 67] = "AddState";
    AbilityFlag[AbilityFlag["RemoveState"] = 68] = "RemoveState";
    AbilityFlag[AbilityFlag["CaptainValue"] = 69] = "CaptainValue";
    AbilityFlag[AbilityFlag["OfficerValue"] = 70] = "OfficerValue";
    AbilityFlag[AbilityFlag["Invalid"] = 71] = "Invalid";
})(AbilityFlag || (AbilityFlag = {}));
export function abilityValue(ability, rank) {
    return ability.value_type == 0
        ? ability.values[rank].value
        : ability.values[rank].chance;
}
export var Faction;
(function (Faction) {
    Faction[Faction["Any"] = -1] = "Any";
    Faction[Faction["Federation"] = 2064723306] = "Federation";
    Faction[Faction["Klingon"] = 4153667145] = "Klingon";
    Faction[Faction["Romulan"] = 669838839] = "Romulan";
    Faction[Faction["Swarm"] = 2489857622] = "Swarm";
    Faction[Faction["Borg"] = 2943562711] = "Borg";
    Faction[Faction["Eclipse"] = 1750120904] = "Eclipse";
    Faction[Faction["Rogue"] = 2143656960] = "Rogue";
    Faction[Faction["Assimilated"] = 157476182] = "Assimilated";
})(Faction || (Faction = {}));
export var HullType;
(function (HullType) {
    HullType[HullType["Any"] = -1] = "Any";
    HullType[HullType["Destroyer"] = 0] = "Destroyer";
    HullType[HullType["Survey"] = 1] = "Survey";
    HullType[HullType["Explorer"] = 2] = "Explorer";
    HullType[HullType["Battleship"] = 3] = "Battleship";
    HullType[HullType["Defense"] = 4] = "Defense";
    HullType[HullType["Armada"] = 5] = "Armada";
})(HullType || (HullType = {}));
export var ShipType;
(function (ShipType) {
    ShipType[ShipType["Antaak"] = 0] = "Antaak";
    ShipType[ShipType["ArmadaTarget"] = 1] = "ArmadaTarget";
    ShipType[ShipType["Battleship"] = 2] = "Battleship";
    ShipType[ShipType["Boss"] = 3] = "Boss";
    ShipType[ShipType["Combat"] = 4] = "Combat";
    ShipType[ShipType["Destroyer"] = 5] = "Destroyer";
    ShipType[ShipType["Elite"] = 6] = "Elite";
    ShipType[ShipType["Explorer"] = 7] = "Explorer";
    ShipType[ShipType["Patrol"] = 8] = "Patrol";
    ShipType[ShipType["Revenge"] = 9] = "Revenge";
    ShipType[ShipType["Survey"] = 10] = "Survey";
    ShipType[ShipType["Trader"] = 11] = "Trader";
    ShipType[ShipType["Transport"] = 12] = "Transport";
    ShipType[ShipType["WarFleet"] = 13] = "WarFleet";
})(ShipType || (ShipType = {}));
