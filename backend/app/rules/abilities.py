"""★ Capacités des monstres (actives et passives), reliées à leurs stats.

- Un **passif** donne des bonus (ou malus) à des attributs, des compétences, l'armure naturelle ou le max d'un
  moniteur de condition, sous une condition facultative :
  - sans condition : toujours actif, compté dans la fiche et dans les max à l'entrée en jeu ;
  - sur un moniteur (« physique à 50 % ou moins ») : évaluée en jeu, par rapport au max **sans** les passifs
    conditionnels (sinon un passif qui change ce max s'allumerait et s'éteindrait tout seul) ;
  - libre (« la nuit ») : le MJ l'active en jeu.
- Un **actif** affiche un total (attribut + compétence, passifs en cours compris) et un coût.

Un bonus d'attribut Résistance compte dans les moniteurs, comme l'attribut. Voir refdoc/infos.md.
"""

from pydantic import BaseModel

from app.rules.data import ALL_SKILLS, SKILL_LABELS
from app.rules.monsters import MonsterAccess
from app.schemas import MAGIC_ATTRIBUTE, AbilityState, CharacterBase, CharacterKind, MonsterAbility


class Bonuses(BaseModel):
    """Somme des bonus des passifs en cours."""

    attributes: dict[str, int] = {}
    skills: dict[str, int] = {}
    monitors: dict[str, int] = {}
    armor: int = 0


def abilities_of(c: CharacterBase) -> list[MonsterAbility]:
    return c.monster.abilities if c.kind == CharacterKind.MONSTRE and c.monster is not None else []


def active_passives(c: CharacterBase, monitors: dict[str, dict] | None = None,
                    switched_on: list[str] | None = None) -> set[str]:
    """Passifs en cours. Sans `monitors` ni `switched_on` (la fiche) : seulement ceux sans condition.

    `monitors` : moniteurs de l'instance ({"current", "max"}) ; `switched_on` : conditions libres activées."""
    active = set()
    for a in abilities_of(c):
        if a.kind != "passif":
            continue
        cond = a.condition
        if cond is None:
            on = True
        elif cond.kind == "libre":
            on = a.id in (switched_on or [])
        else:
            m = (monitors or {}).get(cond.monitor or "")
            if not m or m["max"] <= 0:
                on = False
            else:
                # En entiers : current / max comparé à percent / 100.
                left, right = m["current"] * 100, cond.percent * m["max"]
                on = left <= right if cond.op == "au_plus" else left >= right
        if on:
            active.add(a.id)
    return active


def passive_bonuses(c: CharacterBase, active: set[str]) -> Bonuses:
    total = Bonuses()
    for a in abilities_of(c):
        if a.kind != "passif" or a.id not in active:
            continue
        for b in a.bonuses:
            if b.target == "armure":
                total.armor += b.value
            elif b.key:
                values = {"attribut": total.attributes, "competence": total.skills, "moniteur": total.monitors}[b.target]
                values[b.key] = values.get(b.key, 0) + b.value
    return total


def natural_armor(c: CharacterBase, active: set[str]) -> int:
    return max(0, (c.monster.natural_armor if c.monster else 0) + passive_bonuses(c, active).armor)


def ability_states(c: CharacterBase, active: set[str]) -> list[AbilityState]:
    """Capacités avec leur état : passif en cours ou non, total d'un actif (passifs en cours compris)."""
    bonus = passive_bonuses(c, active)
    states = []
    for a in abilities_of(c):
        total = None
        if a.kind == "actif" and (a.attribute or a.skill):
            total = 0
            if a.attribute:
                value = c.magic if a.attribute == MAGIC_ATTRIBUTE else c.attributes.get(a.attribute, 0)  # type: ignore[call-overload]
                total += max(0, value + bonus.attributes.get(a.attribute, 0))
            if a.skill:
                score = c.skills.get(a.skill)
                total += max(0, (score.total if score else 0) + bonus.skills.get(a.skill, 0))
        states.append(AbilityState(**a.model_dump(), active=a.id in active, total=total))
    return states


def ability_issues(c: CharacterBase, access: MonsterAccess, monitor_skills: dict[str, str | None]) -> list[tuple[str, str]]:
    """Capacités reliées à ce que le monstre n'a pas. `monitor_skills` : compétence qui ouvre chaque moniteur
    (None : le mana)."""
    issues: list[tuple[str, str]] = []
    abilities = abilities_of(c)
    ids = [a.id for a in abilities]

    def has_attribute(key: str) -> bool:
        return access.magic if key == MAGIC_ATTRIBUTE else key in access.attributes

    def has_monitor(key: str | None) -> bool:
        if key not in monitor_skills:
            return False
        skill = monitor_skills[key]
        return access.magic if skill is None else skill in access.skills

    for i, a in enumerate(abilities):
        def issue(message: str) -> None:
            issues.append((f"monster.abilities.{i}", f"{a.name.strip() or 'Capacité sans nom'} : {message}"))

        if not a.name.strip():
            issue("donnez-lui un nom.")
        if ids.index(a.id) != i:
            issue("identifiant déjà utilisé par une autre capacité.")
        if a.kind == "actif":
            if a.attribute and not has_attribute(a.attribute):
                issue(f"ce monstre n'a pas l'attribut « {a.attribute} ».")
            if a.skill and a.skill not in access.skills:
                issue(f"ce monstre n'a pas la compétence « {SKILL_LABELS.get(a.skill, a.skill)} ».")
            if a.cost and not has_monitor(a.cost_monitor):
                issue(f"coût sur un moniteur que ce monstre n'a pas ({a.cost_monitor or 'non précisé'}).")
            continue
        for b in a.bonuses:
            if b.target == "attribut" and not has_attribute(b.key or ""):
                issue(f"bonus sur un attribut que ce monstre n'a pas ({b.key or 'non précisé'}).")
            elif b.target == "competence" and b.key not in access.skills:
                label = SKILL_LABELS[b.key] if b.key in ALL_SKILLS else b.key or "non précisée"
                issue(f"bonus sur une compétence que ce monstre n'a pas ({label}).")
            elif b.target == "moniteur" and (b.key == "mana" or not has_monitor(b.key)):
                issue(f"bonus sur un moniteur de condition que ce monstre n'a pas ({b.key or 'non précisé'}).")
        if a.condition is not None:
            if a.condition.kind == "moniteur" and not has_monitor(a.condition.monitor):
                issue(f"condition sur un moniteur que ce monstre n'a pas ({a.condition.monitor or 'non précisé'}).")
            elif a.condition.kind == "libre" and not a.condition.text.strip():
                issue("la condition est vide.")
    return issues
