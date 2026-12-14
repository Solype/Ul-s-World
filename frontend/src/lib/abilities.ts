import type { AbilityBonus, AbilityCondition, MonsterAbility, Rules } from "@/api/client";
import { ATTRIBUTE_LABELS } from "./labels";

/** Attribut Magie : hors de `rules.attributes`, voir MAGIC_ATTRIBUTE dans backend/app/schemas.py. */
export const MAGIC_ATTRIBUTE = "magie";

export const signed = (v: number) => (v < 0 ? `−${-v}` : `+${v}`);

export const attributeLabel = (key: string) =>
  key === MAGIC_ATTRIBUTE ? "Magie" : (ATTRIBUTE_LABELS as Record<string, string>)[key] ?? key;

export const skillLabel = (rules: Rules, key: string) =>
  Object.values(rules.skill_groups).find((g) => key in g.skills)?.skills[key] ?? key;

export const monitorLabel = (rules: Rules, key: string) => rules.monitors[key]?.label ?? key;

/** « Force +3 », « Max Physique +2 ». */
export function bonusText(rules: Rules, b: AbilityBonus) {
  const key = b.key ?? "?";
  const label = b.target === "armure" ? "Armure" : b.target === "attribut" ? attributeLabel(key)
    : b.target === "competence" ? skillLabel(rules, key) : `Max ${monitorLabel(rules, key)}`;
  return `${label} ${signed(b.value)}`;
}

/** « Physique à 50 % ou moins », ou le texte d'une condition libre. */
export function conditionText(rules: Rules, c: AbilityCondition) {
  if (c.kind === "libre") return c.text || "condition libre";
  return `${monitorLabel(rules, c.monitor ?? "?")} à ${c.percent ?? 50} % ou ${c.op === "au_moins" ? "plus" : "moins"}`;
}

/** Actif : « Force + Course ». */
export const rollText = (rules: Rules, a: MonsterAbility) =>
  [a.attribute && attributeLabel(a.attribute), a.skill && skillLabel(rules, a.skill)].filter(Boolean).join(" + ");
