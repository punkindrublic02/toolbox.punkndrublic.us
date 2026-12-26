export type HavenBuilding = {
  name: string;
  rarity: "Uncommon" | "Rare" | "Epic";
  category: "Economy" | "Progression" | "Ship" | "Combat";
  effect: string;
  maxPercent: number;
  appliesTo: string;
  source: "official";
  levels?: readonly number[];
  note?: string;
};

// Max values are from the official Update 95 Haven feature highlight. Only the
// Opera House has a published level-by-level table; do not interpolate others.
export const havenBuildings: readonly HavenBuilding[] = [
  { name: "Quark's Bar", rarity: "Epic", category: "Economy", effect: "G7 station material cost efficiency", maxPercent: 500, appliesTo: "G7 station material costs", source: "official" },
  { name: "Xenobiology Lab", rarity: "Uncommon", category: "Economy", effect: "Material research cost efficiency", maxPercent: 800, appliesTo: "Research material costs", source: "official" },
  { name: "Processing Plant B", rarity: "Rare", category: "Economy", effect: "Material ship cost efficiency", maxPercent: 500, appliesTo: "Ship material costs", source: "official" },
  { name: "Geothermal Generator A", rarity: "Epic", category: "Economy", effect: "G7 station resource cost efficiency", maxPercent: 500, appliesTo: "G7 station resource costs", source: "official" },
  { name: "Replimat", rarity: "Uncommon", category: "Economy", effect: "Resource research cost efficiency", maxPercent: 400, appliesTo: "Research resource costs", source: "official" },
  { name: "Training Complex", rarity: "Rare", category: "Economy", effect: "Resource ship cost efficiency", maxPercent: 700, appliesTo: "Ship resource costs", source: "official" },
  { name: "Federation Embassy", rarity: "Epic", category: "Economy", effect: "Explorer ship parts cost efficiency", maxPercent: 700, appliesTo: "Explorer ship parts", source: "official" },
  { name: "Romulan Embassy", rarity: "Epic", category: "Economy", effect: "Battleship ship parts cost efficiency", maxPercent: 700, appliesTo: "Battleship ship parts", source: "official" },
  { name: "Klingon Embassy", rarity: "Epic", category: "Economy", effect: "Interceptor ship parts cost efficiency", maxPercent: 700, appliesTo: "Interceptor ship parts", source: "official" },
  { name: "Processing Plant A", rarity: "Uncommon", category: "Progression", effect: "Research speed", maxPercent: 800, appliesTo: "Research time", source: "official" },
  { name: "Maintenance Yard", rarity: "Uncommon", category: "Ship", effect: "Ship repair speed", maxPercent: 500, appliesTo: "Ship repair time", source: "official" },
  { name: "Memory Core", rarity: "Rare", category: "Ship", effect: "Ship repair cost efficiency", maxPercent: 1000, appliesTo: "Ship repair costs", source: "official" },
  { name: "Hospital", rarity: "Rare", category: "Ship", effect: "Ship shield health", maxPercent: 7000, appliesTo: "Ship shield health", source: "official" },
  { name: "Klingon Opera House", rarity: "Epic", category: "Ship", effect: "Ship hull health", maxPercent: 10000, appliesTo: "Ship hull health", source: "official", levels: [1500, 2000, 2500, 3000, 3750, 4500, 5500, 6500, 8000, 10000], note: "During the Haven arc, the initial unlock is on the Elite Battle Pass." },
  { name: "Hydroponics Dome", rarity: "Epic", category: "Combat", effect: "PvP isolytic damage", maxPercent: 750, appliesTo: "PvP only", source: "official" },
  { name: "Zhal Makh Temple", rarity: "Epic", category: "Combat", effect: "PvE isolytic damage", maxPercent: 750, appliesTo: "PvE only", source: "official" },
  { name: "Captain's Lounge", rarity: "Epic", category: "Combat", effect: "PvP critical damage", maxPercent: 750, appliesTo: "PvP only", source: "official" },
];

export type HavenSelection = { deployed: boolean; level: number };

export function currentHavenPercent(building: HavenBuilding, selection?: HavenSelection): number | null {
  if (!selection?.deployed || !building.levels) return null;
  return building.levels[Math.max(0, Math.min(9, selection.level - 1))];
}
