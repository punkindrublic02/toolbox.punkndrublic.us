import { ships } from "./shipCatalog";
import { hostiles } from "./hostileCatalog";
export { ships, hostiles };
const families = new Map(hostiles.map((h) => [h.hostileId, h]));
const records = new Map<number, (typeof hostiles)[number]>();
for (const h of hostiles) for (const id of h.records) records.set(id, h);
export function hostileFor(
  hull: number,
  ref?: { loca_id: number; art_id: number } | null,
): Hull | undefined {
  if (ref?.loca_id)
    return (
      families.get(Number(ref.loca_id)) ?? {
        hostileId: ref.loca_id,
        hullId: -ref.loca_id,
        art: -1,
        name: "Hostile " + ref.loca_id,
      }
    );
  return records.get(Number(hull));
}
export function finishKey(hull: number, cosmetics?: Record<string, number>) {
  const entries = Object.entries(cosmetics ?? {})
    .filter(([, id]) => Number(id) > 0)
    .sort();
  return entries.length
    ? "replay.finish." + hull + "." + entries.map(([slot, id]) => slot + "-" + id).join(".")
    : "";
}
export type Hull = {
  hostileId?: number;
  tint?: string;
  hullId?: number;
  art: number;
  name: string;
  faction?: number;
  type?: number;
};
const normalize = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const byId = new Map(ships.map((s) => [s.hullId, s]));
function unique<K>(key: (s: (typeof ships)[number]) => K) {
  const index = new Map<K, (typeof ships)[number]>();
  for (const s of ships) index.set(key(s), index.has(key(s)) ? undefined : s);
  return index;
}
const byArt = unique((s) => s.art),
  byName = unique((s) => normalize(s.name));
export function identify(h: Hull) {
  if (h.hostileId != null) return undefined;
  return (
    byId.get(Number(h.hullId)) ??
    (h.art != null ? byArt.get(Number(h.art)) : undefined) ??
    byName.get(normalize(h.name))
  );
}
const special = new Map<number, string>([
  [121, "Escort"],
  [124, "Pathfinder"],
  [130, "Raptor"],
  [75, "Raider"],
  [122, "Raider"],
  [159, "Dauntless"],
  [47, "Vengeance"],
  [96, "Discovery"],
  [147, "Socrates"],
  [36, "Legionary"],
  [23, "Legionary"],
  [139, "Cube"],
  [161, "Sphere"],
]);
export function profile(h: Hull) {
  const ship = identify(h);
  const dedicated = ship && special.get(ship.art);
  if (dedicated) return dedicated;
  const { name, faction, type } = ship ?? h;
  if (/borg.*cube/i.test(name)) return "Cube";
  if (/borg.*sphere/i.test(name)) return "Sphere";
  if (h.hostileId != null) {
    if (/bastion|station|outpost|starbase|fortress|stronghold|platform/i.test(name))
      return "Bastion";
    if (/polaron|squadron|swarm/i.test(name)) return "Squadron";
    if (/borg|probe/i.test(name)) return "Probe";
    if (/armada|dreadnought|capital ship/i.test(name)) return "Dreadnought";
  }
  if (type === 1) return "Survey";
  if (/klingon|i\.k\.s/i.test(name) || faction === 2) return "Klingon";
  if (/romulan|warbird/i.test(name) || faction === 3) return "Warbird";
  if (/u\.s\.s|federation|enterprise/i.test(name) || faction === 1) return "Federation";
  return type === 3 ? "Battleship" : type === 2 ? "Explorer" : "Interceptor";
}
export function modelLabel(h: Hull) {
  const ship = identify(h);
  if (h.hostileId != null)
    return families.has(h.hostileId) ? "Hostile approximation" : "Unknown hostile";
  if (!ship) return "Generic fallback";
  if ([96, 23, 36].includes(ship.art)) return "Imported mesh";
  return special.has(ship.art) ? "Specialized approximation" : "Shared design · approximation";
}
