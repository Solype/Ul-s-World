import pytest

from app.rules.monitors import monitor_maxima
from app.rules.validation import validate_character
from app.schemas import CharacterBase
from tests.test_rooms import table  # noqa: F401  (fixture : MJ, alice et bob dans une room)

SKIN = {"id": "peau", "name": "Peau épaisse", "kind": "passif", "bonuses": [
    {"target": "armure", "value": 1}, {"target": "moniteur", "key": "physique", "value": 2}]}
RAGE = {"id": "rage", "name": "Rage", "kind": "passif",
        "condition": {"kind": "moniteur", "monitor": "physique", "op": "au_plus", "percent": 50},
        "bonuses": [{"target": "attribut", "key": "force", "value": 3}]}
NIGHT = {"id": "nuit", "name": "Nocturne", "kind": "passif", "condition": {"kind": "libre", "text": "la nuit"},
         "bonuses": [{"target": "attribut", "key": "resistance", "value": 4}, {"target": "armure", "value": 2}]}
CHARGE = {"id": "charge", "name": "Charge", "kind": "actif", "attribute": "force", "skill": "course"}


def _wolf(*abilities, **fields) -> dict:
    """Résistance 3 + physique 5 = 8 ; force 6, course 2, armure 2."""
    return {"name": "Loup", "kind": "monstre", "creation_mode": "free", "attributes": {"resistance": 3, "force": 6},
            "skills": {"physique": {"pcp": 5}, "course": {"pcp": 2}},
            "monster": {"traits": ["physique", "mobile"], "natural_armor": 2, "abilities": list(abilities)}, **fields}


def _issues(*abilities) -> list[str]:
    return [i.message for i in validate_character(CharacterBase(**_wolf(*abilities))).issues
            if i.field.startswith("monster.abilities")]


def test_only_unconditional_passives_count_on_the_sheet():
    c = CharacterBase(**_wolf(SKIN, RAGE, NIGHT, CHARGE))
    assert monitor_maxima(c) == {"physique": 10}
    report = validate_character(c)
    assert report.valid
    assert report.monster_bonuses.armor == 1 and report.monster_bonuses.attributes == {}
    assert {a.id: (a.active, a.total) for a in report.monster_abilities} == {
        "peau": (True, None), "rage": (False, None), "nuit": (False, None), "charge": (False, 8)}


def test_abilities_only_apply_to_monsters():
    c = CharacterBase(**_wolf(SKIN, kind="pnj"))
    assert monitor_maxima(c)["physique"] == 8
    assert validate_character(c).monster_abilities == []


def test_links_to_what_the_monster_lacks_are_reported():
    assert _issues(SKIN, RAGE, NIGHT, CHARGE) == []
    bonus = lambda target, key: {**SKIN, "bonuses": [{"target": target, "key": key, "value": 1}]}  # noqa: E731
    for bad in ({**SKIN, "name": ""}, bonus("attribut", "social"), bonus("attribut", "magie"), bonus("attribut", None),
                bonus("competence", "epee"), bonus("competence", "inconnue"), bonus("moniteur", "mental"),
                bonus("moniteur", "mana"), {**CHARGE, "skill": "epee"}, {**CHARGE, "attribute": "social"},
                {**CHARGE, "cost": 2, "cost_monitor": "mana"}, {**CHARGE, "cost": 2},
                {**RAGE, "condition": {"kind": "moniteur", "monitor": "endurance"}},
                {**NIGHT, "condition": {"kind": "libre", "text": " "}}):
        assert len(_issues(bad)) == 1, bad
    assert len(_issues(SKIN, {**RAGE, "id": "peau"})) == 1


@pytest.fixture
def play(table):  # noqa: F811
    gm = table["gm"]
    cid = gm.post("/api/characters", json=_wolf(SKIN, RAGE, NIGHT, CHARGE)).json()["id"]
    base = f"/api/rooms/{table['room']}/instances"
    instance = gm.post(base, json={"character_id": cid}).json()
    return {**table, "cid": cid, "base": base, "url": f"{base}/{instance['id']}", "instance": instance}


def _state(instance: dict) -> dict:
    return {a["id"]: a["total"] if a["kind"] == "actif" else a["active"] for a in instance["abilities"]}


def test_monitor_condition_switches_by_itself(play):
    gm, url = play["gm"], play["url"]
    assert play["instance"]["monitors"] == {"physique": {"current": 10, "max": 10}}
    assert play["instance"]["natural_armor"] == 3
    assert _state(play["instance"]) == {"peau": True, "rage": False, "nuit": False, "charge": 8}
    assert _state(gm.patch(url, json={"set": {"physique": 6}}).json())["rage"] is False
    hurt = _state(gm.patch(url, json={"set": {"physique": 5}}).json())
    assert hurt["rage"] is True and hurt["charge"] == 11
    assert _state(gm.patch(url, json={"delta": {"physique": 1}}).json())["charge"] == 8


def test_gm_switches_a_free_condition(play):
    gm, url = play["gm"], play["url"]
    on = gm.put(f"{url}/abilities/nuit", json={"active": True}).json()
    # Résistance +4 : le max monte, la valeur actuelle ne bouge pas, et la fiche n'est pas signalée modifiée.
    assert on["monitors"]["physique"] == {"current": 10, "max": 14} and on["natural_armor"] == 5
    assert on["outdated"] is False and on["sheet_max"] == {"physique": 10}
    # Le seuil de Rage reste 50 % du max sans passif conditionnel (10), pas de 14.
    assert _state(gm.patch(url, json={"set": {"physique": 6}}).json())["rage"] is False
    resynced = gm.post(f"{url}/resync").json()
    assert resynced["monitors"]["physique"] == {"current": 6, "max": 14}
    off = gm.put(f"{url}/abilities/nuit", json={"active": False}).json()
    assert off["monitors"]["physique"] == {"current": 6, "max": 10} and off["natural_armor"] == 3


def test_switch_is_per_copy_and_refused_for_other_abilities(play):
    gm, url = play["gm"], play["url"]
    gm.put(f"{url}/abilities/nuit", json={"active": True})
    other = gm.post(play["base"], json={"character_id": play["cid"]}).json()
    assert _state(other)["nuit"] is False
    for ability in ("peau", "rage", "charge"):
        assert gm.put(f"{url}/abilities/{ability}", json={"active": True}).status_code == 422
    assert gm.put(f"{url}/abilities/inconnue", json={"active": True}).status_code == 404


def test_players_see_abilities_only_once_revealed(play):
    gm, bob, url = play["gm"], play["bob"], play["url"]
    gm.put(f"{url}/visibility", json={"visibility": "visible"})
    [seen] = bob.get(play["base"]).json()
    assert seen["abilities"] == [] and seen["natural_armor"] is None
    gm.put(f"{url}/visibility", json={"visibility": "revele"})
    [seen] = bob.get(play["base"]).json()
    assert len(seen["abilities"]) == 4
    assert bob.put(f"{url}/abilities/nuit", json={"active": True}).status_code == 403


def test_adding_a_permanent_passive_marks_the_instance_outdated(play):
    gm = play["gm"]
    tough = {**SKIN, "id": "dur", "bonuses": [{"target": "moniteur", "key": "physique", "value": 3}]}
    monster = {**_wolf()["monster"], "abilities": [SKIN, tough]}
    assert gm.patch(f"/api/characters/{play['cid']}", json={"monster": monster}).status_code == 200
    [instance] = gm.get(play["base"]).json()
    assert instance["outdated"] and instance["monitors"]["physique"]["max"] == 10
    assert gm.post(f"{play['url']}/resync").json()["monitors"]["physique"] == {"current": 13, "max": 13}
