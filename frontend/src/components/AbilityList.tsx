import { Sparkle, Swords } from "lucide-react";
import type { AbilityState, Rules } from "@/api/client";
import { bonusText, conditionText, monitorLabel, rollText } from "@/lib/abilities";
import { cn } from "@/lib/utils";

/**
 * Capacités d'un monstre, sur sa fiche et sur sa carte en jeu. En jeu, un passif dont la condition n'est pas
 * remplie est estompé ; le MJ active lui-même ceux à condition libre (`onSwitch`).
 */
export default function AbilityList({ rules, abilities, inPlay, onSwitch }: {
  rules: Rules; abilities: AbilityState[]; inPlay?: boolean; onSwitch?: (id: string, active: boolean) => void;
}) {
  return (
    <ul className="flex flex-col gap-1.5 text-sm">
      {abilities.map((a) => {
        const passive = a.kind === "passif";
        const Icon = passive ? Sparkle : Swords;
        const roll = rollText(rules, a);
        const details = passive
          ? (a.bonuses ?? []).map((b) => bonusText(rules, b)).join(", ")
          : [a.total != null && `${roll} = ${a.total}`,
            (a.cost ?? 0) > 0 && a.cost_monitor && `coût ${a.cost} ${monitorLabel(rules, a.cost_monitor)}`].filter(Boolean).join(" · ");
        const off = inPlay && passive && !a.active;
        return (
          <li key={a.id} className="flex items-start gap-2 break-inside-avoid">
            <Icon aria-label={passive ? "Passif" : "Actif"} className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <div className={cn("min-w-0 flex-1", off && "opacity-55")}>
              <p>
                <span className="font-semibold">{a.name}</span>
                {details && <span className="text-muted-foreground"> · {details}</span>}
              </p>
              {passive && a.condition && (
                <p className="text-xs text-muted-foreground">Condition : {conditionText(rules, a.condition)}</p>
              )}
              {a.effect && <p className="text-xs whitespace-pre-wrap">{a.effect}</p>}
            </div>
            {inPlay && passive && a.condition && (
              onSwitch && a.condition.kind === "libre" ? (
                <button type="button" role="switch" aria-checked={a.active} aria-label={`${a.name} actif`}
                  onClick={() => onSwitch(a.id, !a.active)}
                  className={cn("shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors",
                    a.active ? "border-primary/60 bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted")}>
                  {a.active ? "Actif" : "Activer"}
                </button>
              ) : a.active && <span className="shrink-0 text-xs font-medium text-primary">Actif</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
