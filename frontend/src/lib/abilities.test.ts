import { expect, test } from "vitest";
import type { Rules } from "@/api/client";
import { bonusText, conditionText, rollText } from "./abilities";

const rules = {
  skill_groups: { deplacement: { label: "Déplacement", skills: { course: "Course" } } },
  monitors: { physique: { label: "Physique", skill: "physique" } },
} as unknown as Rules;

test("bonus", () => {
  expect(bonusText(rules, { target: "attribut", key: "force", value: 3 })).toBe("Force +3");
  expect(bonusText(rules, { target: "attribut", key: "magie", value: 1 })).toBe("Magie +1");
  expect(bonusText(rules, { target: "competence", key: "course", value: -2 })).toBe("Course −2");
  expect(bonusText(rules, { target: "moniteur", key: "physique", value: 2 })).toBe("Max Physique +2");
  expect(bonusText(rules, { target: "armure", value: 1 })).toBe("Armure +1");
});

test("condition et jet", () => {
  expect(conditionText(rules, { kind: "moniteur", monitor: "physique", percent: 50 })).toBe("Physique à 50 % ou moins");
  expect(conditionText(rules, { kind: "moniteur", monitor: "physique", op: "au_moins", percent: 80 })).toBe("Physique à 80 % ou plus");
  expect(conditionText(rules, { kind: "libre", text: "la nuit" })).toBe("la nuit");
  expect(rollText(rules, { id: "a", name: "Charge", kind: "actif", attribute: "force", skill: "course" })).toBe("Force + Course");
});
