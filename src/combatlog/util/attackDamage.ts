import type { CombatLogRoundEventAttack } from "./battleLog";

/** Damage channels in an attack. Polaron/Infusion are logged before their own mitigation;
 * isolytic's first field is the amount remaining after isolytic mitigation. */
export function attackDamage(event: CombatLogRoundEventAttack) {
  const polaron = event.damage_polaron ?? 0;
  const polaronMitigated = event.damage_polaron_mitigated ?? 0;
  const infusion = event.damage_infusion ?? 0;
  // Preserve signed rounding residuals from the client in the parsed event.
  const infusionMitigated = event.damage_infusion_mitigated ?? 0;
  const landed = event.damage_taken_hull + event.damage_taken_shield;
  const mitigated = event.damage_std_mitigated + event.damage_iso_mitigated +
    event.damage_apex_mitigated + polaronMitigated + infusionMitigated;
  const total = landed + mitigated;
  const iso = event.damage_iso_unmitigated + event.damage_iso_mitigated;
  // The integer HP fields and floating-point channel fields can differ by a fraction.
  const standard = Math.max(0, total - iso - polaron - infusion);
  return { standard, iso, polaron, polaronMitigated, infusion, infusionMitigated, landed, mitigated, total };
}
