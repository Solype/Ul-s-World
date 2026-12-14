import { Plus, Trash2 } from "lucide-react";
import type { AbilityBonus, AbilityCondition, MonsterAbility, MonsterAccess, Rules } from "@/api/client";
import { Field } from "@/components/editor/Section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { attributeLabel, MAGIC_ATTRIBUTE, monitorLabel, skillLabel } from "@/lib/abilities";
import NumberStepper from "./NumberStepper";

type Option = [value: string, label: string];
const NONE = "none";

const TARGETS: Option[] = [["attribut", "Attribut"], ["competence", "Compétence"], ["armure", "Armure"], ["moniteur", "Max d'un moniteur"]];
const CONDITIONS: Option[] = [[NONE, "Toujours actif"], ["moniteur", "Selon un moniteur"], ["libre", "Libre, activée par le MJ"]];
const OPS: Option[] = [["au_plus", "ou moins"], ["au_moins", "ou plus"]];

// Pas de crypto.randomUUID : absent hors HTTPS (accès par l'adresse IP du réseau local).
const newId = () => Math.random().toString(36).slice(2, 12);

function Pick({ label, value, options, onChange, optional }: {
  label: string; value?: string | null; options: Option[]; onChange: (v: string | null) => void;
  /** Propose « — » (aucun). */
  optional?: boolean;
}) {
  return (
    <Select value={value ?? (optional ? NONE : "")} onValueChange={(v) => onChange(optional && v === NONE ? null : v)}>
      <SelectTrigger aria-label={label} className="w-full min-w-0 sm:w-48"><SelectValue placeholder={label} /></SelectTrigger>
      <SelectContent>
        {optional && <SelectItem value={NONE}>—</SelectItem>}
        {options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/**
 * Capacités d'un monstre (backend/app/rules/abilities.py). Un passif donne des bonus aux stats, toujours ou sous une
 * condition ; un actif affiche attribut + compétence et un coût. On ne propose que ce que le monstre possède.
 */
export default function AbilitiesEditor({ rules, access, abilities, onChange }: {
  rules: Rules; access: MonsterAccess | null; abilities: MonsterAbility[]; onChange: (abilities: MonsterAbility[]) => void;
}) {
  // Une valeur déjà choisie reste proposée même si le monstre ne l'a plus : la validation le signale.
  const options = (keys: string[], label: (k: string) => string, current?: string | null): Option[] =>
    [...keys, ...(current && !keys.includes(current) ? [current] : [])].map((k) => [k, label(k)]);
  const attributeKeys = [...(access?.attributes ?? rules.attributes), ...(!access || access.magic ? [MAGIC_ATTRIBUTE] : [])];
  const skillKeys = access?.skills ?? Object.values(rules.skill_groups).flatMap((g) => Object.keys(g.skills));
  const monitorKeys = Object.entries(rules.monitors)
    .filter(([, m]) => !access || (m.skill ? access.skills.includes(m.skill) : access.magic)).map(([k]) => k);
  const attributes = (current?: string | null) => options(attributeKeys, attributeLabel, current);
  const skills = (current?: string | null) => options(skillKeys, (k) => skillLabel(rules, k), current);
  const monitors = (current?: string | null, mana = true) =>
    options(monitorKeys.filter((k) => mana || k !== "mana"), (k) => monitorLabel(rules, k), current);
  const bonusOptions = (b: AbilityBonus) =>
    b.target === "attribut" ? attributes(b.key) : b.target === "competence" ? skills(b.key) : monitors(b.key, false);

  const update = (i: number, patch: Partial<MonsterAbility>) =>
    onChange(abilities.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const add = (kind: MonsterAbility["kind"]) => onChange([...abilities, {
    id: newId(), name: "", kind, effect: "", bonuses: kind === "passif" ? [{ target: "attribut", key: null, value: 1 }] : [],
  }]);

  return (
    <Field label="Capacités">
      <div className="flex flex-col gap-3">
        {abilities.map((a, i) => {
          const bonuses = a.bonuses ?? [];
          const setBonus = (j: number, patch: Partial<AbilityBonus>) =>
            update(i, { bonuses: bonuses.map((b, k) => (k === j ? { ...b, ...patch } : b)) });
          const cond = a.condition;
          const setCondition = (patch: Partial<AbilityCondition>) => cond && update(i, { condition: { ...cond, ...patch } });
          return (
            <div key={a.id} className="flex flex-col gap-3 rounded-xl border p-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-primary">{a.kind === "passif" ? "Passif" : "Actif"}</span>
                <Input aria-label="Nom de la capacité" placeholder={a.kind === "passif" ? "Peau épaisse" : "Charge"} maxLength={100}
                  value={a.name} onChange={(e) => update(i, { name: e.target.value })} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Supprimer ${a.name || "la capacité"}`}
                  onClick={() => onChange(abilities.filter((_, j) => j !== i))}><Trash2 /></Button>
              </div>
              <Textarea aria-label="Effet" placeholder="Effet (facultatif)" rows={2} maxLength={1000}
                value={a.effect ?? ""} onChange={(e) => update(i, { effect: e.target.value })} />

              {a.kind === "actif" ? (
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Attribut">
                    <Pick optional label="Attribut" value={a.attribute} options={attributes(a.attribute)} onChange={(v) => update(i, { attribute: v })} />
                  </Field>
                  <Field label="Compétence">
                    <Pick optional label="Compétence" value={a.skill} options={skills(a.skill)} onChange={(v) => update(i, { skill: v })} />
                  </Field>
                  <Field label="Coût payé sur">
                    <Pick optional label="Moniteur du coût" value={a.cost_monitor} options={monitors(a.cost_monitor)}
                      onChange={(v) => update(i, { cost_monitor: v, cost: v ? Math.max(1, a.cost ?? 0) : 0 })} />
                  </Field>
                  {a.cost_monitor && (
                    <Field label="Coût"><NumberStepper value={a.cost ?? 0} onChange={(v) => update(i, { cost: v })} /></Field>
                  )}
                </div>
              ) : (
                <>
                  <Field label="Bonus (négatif pour un malus)">
                    <div className="flex flex-col gap-2">
                      {bonuses.map((b, j) => (
                        <div key={j} className="flex flex-wrap items-center gap-2">
                          <Pick label="Cible du bonus" value={b.target} options={TARGETS}
                            onChange={(v) => setBonus(j, { target: v as AbilityBonus["target"], key: null })} />
                          {b.target !== "armure" && (
                            <Pick key={b.target} label="À choisir" value={b.key} options={bonusOptions(b)} onChange={(v) => setBonus(j, { key: v })} />
                          )}
                          <NumberStepper min={-99} max={99} value={b.value} onChange={(v) => setBonus(j, { value: v })} />
                          <Button type="button" variant="ghost" size="icon-sm" aria-label="Retirer ce bonus"
                            onClick={() => update(i, { bonuses: bonuses.filter((_, k) => k !== j) })}><Trash2 /></Button>
                        </div>
                      ))}
                      <Button type="button" variant="ghost" size="sm" className="self-start"
                        onClick={() => update(i, { bonuses: [...bonuses, { target: "attribut", key: null, value: 1 }] })}>
                        <Plus data-icon="inline-start" />Bonus
                      </Button>
                    </div>
                  </Field>
                  <Field label="Condition">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pick label="Condition" value={cond?.kind ?? NONE} options={CONDITIONS}
                        onChange={(v) => update(i, {
                          condition: v === NONE ? null
                            : { kind: v as AbilityCondition["kind"], monitor: v === "moniteur" ? monitorKeys[0] ?? null : null, op: "au_plus", percent: 50, text: "" },
                        })} />
                      {cond?.kind === "moniteur" && (
                        <>
                          <Pick label="Moniteur" value={cond.monitor} options={monitors(cond.monitor)} onChange={(v) => setCondition({ monitor: v })} />
                          <span className="text-sm">à</span>
                          <NumberStepper max={100} value={cond.percent ?? 50} onChange={(v) => setCondition({ percent: v })} />
                          <span className="text-sm">%</span>
                          <Pick label="Sens du seuil" value={cond.op ?? "au_plus"} options={OPS}
                            onChange={(v) => setCondition({ op: v as AbilityCondition["op"] })} />
                        </>
                      )}
                      {cond?.kind === "libre" && (
                        <Input aria-label="Texte de la condition" className="sm:w-72" placeholder="la nuit, dans l'eau…" maxLength={200}
                          value={cond.text ?? ""} onChange={(e) => setCondition({ text: e.target.value })} />
                      )}
                    </div>
                  </Field>
                </>
              )}
            </div>
          );
        })}
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => add("passif")}><Plus data-icon="inline-start" />Passif</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => add("actif")}><Plus data-icon="inline-start" />Actif</Button>
        </div>
      </div>
    </Field>
  );
}
