"""Schémas Pydantic exposés par l'API (ils apparaissent tels quels dans /docs)."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.rules.data import Attribute, Priority
from app.rules.role_model import RESOURCE_DEFS


class CharacterKind(StrEnum):
    PJ = "pj"
    PNJ = "pnj"
    MONSTRE = "monstre"


class CreationMode(StrEnum):
    """`rules` : créé selon les règles de création, et vérifié. `free` : saisie libre (monstres, PNJ...)."""

    RULES = "rules"
    FREE = "free"


class Priorities(BaseModel):
    roles: Priority | None = None
    attributes: Priority | None = None
    skill_groups: Priority | None = None
    money: Priority | None = None


class ExtraPC(BaseModel):
    """PC restants après les priorités, dépensés en relations, Magie ou bottes."""

    relations: int = Field(0, ge=0)
    magic: int = Field(0, ge=0)
    bottes: int = Field(0, ge=0)


class Roles(BaseModel):
    primary: list[str] = []
    secondary: list[str] = []


class SkillScore(BaseModel):
    """Colonnes de la fiche : points purs (PCP) et points de rôle (PCR). Le total est calculé."""

    pcp: int = Field(0, ge=0)
    pcr: int = Field(0, ge=0)

    @property
    def total(self) -> int:
        return self.pcp + self.pcr


class Mana(BaseModel):
    """Ressource commune à la magie et à la religion."""

    current: int = Field(0, ge=0)
    max: int = Field(0, ge=0)


class SelectionItem(BaseModel):
    """Un élément choisi grâce à une ressource (un sort, une langue, un code...)."""

    name: str = Field(min_length=1, max_length=500)
    value: int | None = Field(None, ge=0, description="Valeur de l'élément : valeur d'un code, piété d'un dieu.")
    god: str | None = Field(None, max_length=100, description="Codes : le dieu dont vient le code (son contenu est `name`).")

class TraitPick(BaseModel):
    """Un trait de personnage choisi (catalogue : rules/traits.py)."""

    key: str
    variant: str | None = Field(None, description="Variante, pour un trait à plusieurs coûts (Estropié : pied, main...).")
    choices: list[str] = Field([], description="Attribut, groupe, compétences ou espèce choisis, selon le trait.")
    rounded_up: list[Attribute] = Field([], description="Hybride : attributs dont la demi-valeur est arrondie au-dessus.")
    note: str = Field("", max_length=200, description="Précision libre : objet de la phobie, toxine...")


class Creation(BaseModel):
    """Choix faits pendant la création selon les règles. Absent pour une saisie libre."""

    priorities: Priorities = Priorities()
    extra_pc: ExtraPC = ExtraPC()
    money_spent: int = Field(0, ge=0)
    # Choix offerts par les rôles (« sabre ou épée »...) : clé du choix -> éléments choisis.
    role_choices: dict[str, list[str]] = {}


# Attribut Magie : hors de `Attribute` (pas de limite d'espèce), rangé dans `character.magic`.
MAGIC_ATTRIBUTE = "magie"


class AbilityBonus(BaseModel):
    """Bonus (ou malus, si négatif) d'un passif."""

    target: Literal["attribut", "competence", "armure", "moniteur"]
    key: str | None = Field(None, max_length=50, description="Attribut (ou `magie`), compétence ou moniteur de "
                            "condition ; absent pour l'armure.")
    value: int = Field(ge=-99, le=99)


class AbilityCondition(BaseModel):
    """Quand un passif s'applique. `moniteur` : selon un moniteur, évaluée en jeu. `libre` : activée par le MJ."""

    kind: Literal["moniteur", "libre"]
    monitor: str | None = Field(None, max_length=50)
    op: Literal["au_plus", "au_moins"] = "au_plus"
    percent: int = Field(50, ge=0, le=100, description="Pourcentage du max du moniteur.")
    text: str = Field("", max_length=200, description="Condition libre : « la nuit », « dans l'eau »...")


class MonsterAbility(BaseModel):
    """Capacité d'un monstre (rules/abilities.py). Un passif a des bonus et une condition facultative ; un actif,
    un attribut, une compétence et un coût facultatifs."""

    id: str = Field(min_length=1, max_length=40, description="Identifiant stable, unique dans la fiche.")
    name: str = Field(max_length=100)
    kind: Literal["actif", "passif"]
    effect: str = Field("", max_length=1000)
    bonuses: list[AbilityBonus] = Field([], max_length=20)
    condition: AbilityCondition | None = None
    attribute: str | None = Field(None, max_length=50)
    skill: str | None = Field(None, max_length=50)
    cost: int = Field(0, ge=0)
    cost_monitor: str | None = Field(None, max_length=50, description="Moniteur qui paie le coût (mana, endurance...).")


class AbilityState(MonsterAbility):
    """Une capacité et son état : `active` pour un passif en cours, `total` pour un actif relié à des stats."""

    active: bool = False
    total: int | None = None


class Monster(BaseModel):
    """Propre aux monstres (rules/monsters.py). Absent : fiche de monstre d'avant les caractéristiques, non restreinte."""

    traits: list[str] = Field([], description="Caractéristiques (Physique, Mobile...) et autres traits (Mort vivant...).")
    natural_armor: int = Field(0, ge=0, description="Armure naturelle.")
    abilities: list[MonsterAbility] = Field([], max_length=50, description="Capacités actives et passives.")


class CharacterBase(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: CharacterKind = CharacterKind.PJ
    creation_mode: CreationMode = CreationMode.RULES
    off_rules: bool = Field(False, description="Personnage selon les règles modifié hors règles "
                            "(PATCH `?off_rules=true`). Ignoré dans le corps d'un PATCH.")
    # Texte libre : une espèce jouable (elfe, nain...) ou n'importe quelle créature (loup, dragon...).
    species: str | None = Field(None, max_length=50)
    age: int | None = Field(None, ge=0)
    attributes: dict[Attribute, int] = {}
    magic: int = Field(0, ge=0)
    bottes: int = Field(0, ge=0)
    roles: Roles = Roles()
    skill_groups: dict[str, SkillScore] = {}
    skills: dict[str, SkillScore] = {}
    # PCP mis dans les réserves des groupes (rules/data.py SKILL_POOLS) : mana, connaissances.
    pools: dict[str, Annotated[int, Field(ge=0)]] = {}
    # Connaissances libres, définies par les joueurs : intitulé -> niveau.
    knowledges: dict[Annotated[str, Field(min_length=1, max_length=100)], Annotated[int, Field(ge=0)]] = {}
    mana: Mana = Mana()
    # Compteurs de la fiche : sorts, langues, dieux, piété, montures... (clés : role_model.RESOURCE_STATS).
    resources: dict[str, Annotated[int, Field(ge=0)]] = {}
    # Éléments choisis grâce aux ressources : clé de role_model.RESOURCE_DEFS -> éléments.
    selections: dict[str, list[SelectionItem]] = {}
    traits: list[TraitPick] = []
    equipment: list[str] = []
    relations: list[str] = []
    notes: str = ""
    creation: Creation | None = None
    monster: Monster | None = None

    @model_validator(mode="after")
    def _clamp_piety(self) -> "CharacterBase":
        """L'échelle de piété va de 0 à 10 : au-delà, elle reste à 10 (piété de départ et piété de chaque dieu)."""
        cap = RESOURCE_DEFS["piete"].max
        if self.resources.get("piete", 0) > cap:
            self.resources["piete"] = cap
        for god in self.selections.get("dieux", []):
            if (god.value or 0) > cap:
                god.value = cap
        return self


class CharacterCreate(CharacterBase):
    pass


class CharacterUpdate(CharacterBase):
    """PATCH : seuls les champs envoyés sont modifiés."""

    name: str | None = Field(None, min_length=1, max_length=100)  # type: ignore[assignment]


EXPORT_FORMAT = "newmannheim/personnage"
# Versions du format (l'import convertit les anciennes, voir `upgrade_export`) :
#   1 : une seule piété (`resources.piete`) ;
#   2 : une piété par dieu (`selections.dieux[i].value`), `resources.piete` devient la piété de départ.
EXPORT_VERSION = 2


class CharacterExport(BaseModel):
    """Fichier d'export d'un personnage, prévu pour être réimporté.

    `version` augmente quand le format change, pour que l'import sache convertir les anciens fichiers.
    """

    format: Literal["newmannheim/personnage"] = EXPORT_FORMAT
    version: int = EXPORT_VERSION
    exported_at: datetime
    character: CharacterBase


class CharacterImport(BaseModel):
    """Fichier d'export à réimporter, de n'importe quelle version (convertie avant d'être vérifiée)."""

    format: Literal["newmannheim/personnage"]
    version: int = Field(ge=1)
    exported_at: datetime | None = None
    # Brut : sa forme dépend de la version du fichier.
    character: dict


def upgrade_export(version: int, character: dict) -> dict:
    """Convertit le personnage d'un fichier d'export au format actuel (`EXPORT_VERSION`)."""
    character = dict(character)
    if version < 2:
        # Chaque dieu part de la piété unique de l'ancien format.
        selections = dict(character.get("selections") or {})
        piete = (character.get("resources") or {}).get("piete", 0)
        if selections.get("dieux"):
            selections["dieux"] = [{**g, "value": g.get("value", piete)} for g in selections["dieux"]]
            character["selections"] = selections
    return character


class UserPublic(BaseModel):
    """Ce qu'on montre d'un compte aux autres (propriétaire d'un personnage...)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str


class UserRead(UserPublic):
    is_admin: bool
    created_at: datetime


class Credentials(BaseModel):
    """Identifiant et mot de passe, pour l'inscription et la connexion."""

    username: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_.-]+$",
                          description="Lettres, chiffres, `_`, `.` et `-`. Sans distinction de casse.")
    password: str = Field(min_length=8, max_length=128)


class Registration(Credentials):
    captcha_token: str | None = Field(None, max_length=4096,
                                      description="Jeton du widget Turnstile, si le captcha est activé.")


class CaptchaConfig(BaseModel):
    """Clé publique du widget Turnstile ; `null` quand le captcha est désactivé."""

    site_key: str | None


class OwnerUpdate(BaseModel):
    owner_id: int


class CharacterRead(CharacterBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    # Absent pour un personnage créé avant les comptes, tant qu'aucun admin n'existe.
    owner: UserPublic | None = None
    created_at: datetime
    updated_at: datetime
    # Pion 3D téléversé (null : aucun), sur `GET /characters/{id}/token-model`.
    token_model_at: datetime | None = None


class RoomCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class RoomUpdate(RoomCreate):
    pass


class JoinRoom(BaseModel):
    code: str = Field(min_length=4, max_length=20, description="Code d'invitation, avec ou sans tiret.")


class AddMember(BaseModel):
    username: str = Field(min_length=1, max_length=32)


class SubmitCharacter(BaseModel):
    character_id: int


class RoomCharacterStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    # Monstre du MJ mis en jeu sans être intégré à la room : il ne sert qu'à porter ses instances.
    # Jamais montré aux joueurs (ni dans la room, ni en lecture de fiche).
    GM = "mj"


class InstanceVisibility(StrEnum):
    """Ce que les joueurs voient d'un personnage en jeu. Le MJ voit toujours tout.

    `cache` : rien (il n'est pas envoyé). `visible` : le personnage et ses statuts publics, sans
    moniteurs. `revele` : tout. Un PJ est toujours révélé ; un monstre ajouté par le MJ entre caché."""

    CACHE = "cache"
    VISIBLE = "visible"
    REVELE = "revele"


class CharacterSummary(BaseModel):
    """Ce que la room montre d'un personnage ; la fiche complète est sur /api/characters/{id}."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    kind: CharacterKind
    species: str | None
    owner: UserPublic | None
    # Pion 3D téléversé (null : aucun) ; sa date sert de version dans l'URL du modèle.
    token_model_at: datetime | None = None


class RoomCharacterRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    status: RoomCharacterStatus
    character: CharacterSummary
    created_at: datetime


class RoomMemberRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user: UserPublic
    joined_at: datetime


class RoomSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    gm: UserPublic
    created_at: datetime


class RoomRead(RoomSummary):
    """Une room vue par l'un de ses membres.

    `invite_code` n'est donné qu'au MJ. Les propositions en attente : toutes pour le MJ,
    seulement les siennes pour un joueur."""

    invite_code: str | None
    members: list[RoomMemberRead]
    characters: list[RoomCharacterRead]


class ChatMessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


class ChatMessageRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    room_id: int
    author: UserPublic | None
    body: str
    created_at: datetime


class Monitor(BaseModel):
    # Moniteur de condition : 0 ou plus, peut dépasser `max`. Mana : jusqu'à `max`, peut être négatif.
    current: int
    max: int = Field(ge=0)


class GodResourceValue(BaseModel):
    """Une ressource propre à un dieu du personnage, avec sa valeur dans la room."""
    god: str
    name: str
    value: int
    max: int | None = None


class InstanceRead(BaseModel):
    """Un personnage en jeu dans une room, avec ses moniteurs.

    `sheet_max` : les max que donnerait la fiche aujourd'hui. S'ils diffèrent de ceux des moniteurs
    (la fiche a changé depuis), `POST .../resync` les applique en gardant les dégâts subis."""

    id: int
    room_id: int
    character: CharacterSummary
    monitors: dict[str, Monitor]
    # Pour un joueur, les statuts cachés sont retirés par le serveur.
    statuses: list["StatusRead"] = []
    sheet_max: dict[str, int]
    outdated: bool
    visibility: InstanceVisibility = InstanceVisibility.REVELE
    # Rang parmi les exemplaires du même personnage (3 loups : 1, 2, 3) ; absent s'il est seul.
    number: int | None = None
    # Monstres : armure naturelle, passifs en cours compris (absente pour un joueur tant que le monstre n'est pas révélé).
    natural_armor: int | None = None
    # Monstres : capacités et leur état (vides pour un joueur tant que le monstre n'est pas révélé). Les max des
    # `monitors` comptent les passifs en cours, pas `sheet_max`.
    abilities: list[AbilityState] = []
    # Ressources propres aux dieux de la fiche, avec leur valeur dans la room (absentes pour un joueur tant qu'il
    # n'est pas révélé).
    god_resources: list[GodResourceValue] = []
    # Place dans la room (ordre choisi par le MJ) : trier par `position`, puis par `id`.
    position: int = 0
    # Groupe de la room (`GroupRead`) ; absent : hors groupe.
    group_id: int | None = None
    updated_at: datetime


class MonsterAdd(BaseModel):
    """Mettre en jeu un monstre : un des siens, ou un monstre de joueur accepté dans la room.
    Le même monstre peut être ajouté plusieurs fois (une instance par exemplaire)."""

    character_id: int
    visibility: InstanceVisibility = InstanceVisibility.CACHE


class VisibilityUpdate(BaseModel):
    visibility: InstanceVisibility


class AbilitySwitch(BaseModel):
    active: bool


class MonitorChange(BaseModel):
    """Modifier des moniteurs. `delta` ajoute (positif : soin, négatif : dégâts), `set` fixe la valeur.
    Un moniteur de condition reste à 0 ou plus mais peut dépasser son max ; le mana reste au plus à son max
    mais peut être négatif. Préférer `delta` : deux changements simultanés s'additionnent."""

    delta: dict[str, int] = {}
    set: dict[str, int] = {}


class DamageApply(BaseModel):
    """Une attaque sur un moniteur de condition : les dégâts passent l'armure (rules/damage.py), puis sont retirés."""

    monitor: str = Field(description="Moniteur touché : physique, mental, pathologique, endurance.")
    damage: int = Field(ge=0, description="Dégâts avant armure.")
    armor: int = Field(0, ge=0, description="Armure contre ce type de dégâts (0 : pas d'armure).")
    penetration: int = Field(0, ge=0, description="Pénétration de l'arme : dégâts garantis contre une armure.")


class DamageRead(BaseModel):
    inflicted: int = Field(description="Dégâts retirés du moniteur, après armure.")
    instance: "InstanceRead"


class GroupRead(BaseModel):
    """Groupe de personnages en jeu dans une room. Ses membres sont les instances qui portent son `group_id`."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    position: int


class GroupLayout(BaseModel):
    """Un groupe dans la disposition : `id` absent pour un nouveau groupe ; `ids` : ses personnages en jeu, dans l'ordre."""

    id: int | None = None
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    ids: list[int] = []


class InstanceLayout(BaseModel):
    """Disposition des personnages en jeu : `loose` (hors groupe) puis les groupes, chacun dans l'ordre.
    Chaque instance de la room y figure une fois. Un groupe existant qui n'y est plus est dissous."""

    loose: list[int] = []
    groups: list[GroupLayout] = []


class LayoutRead(BaseModel):
    """Disposition vue du MJ : les groupes et les personnages en jeu, dans l'ordre."""

    groups: list[GroupRead]
    instances: list[InstanceRead]


class GodResourceChange(BaseModel):
    """Modifier une ressource propre à un dieu, dans la room. `delta` ajoute (après `set`, s'il est donné)."""

    god: str
    name: str
    delta: int = 0
    set: int | None = Field(None, ge=0)


class StatusColor(StrEnum):
    """Palette fixe : le frontend associe à chaque nom une teinte lisible en thème clair et sombre."""

    NEUTRE = "neutre"
    ROUGE = "rouge"
    ORANGE = "orange"
    JAUNE = "jaune"
    VERT = "vert"
    BLEU = "bleu"
    VIOLET = "violet"
    ROSE = "rose"


class StatusRead(BaseModel):
    """Statut d'un personnage en jeu (tag libre). `hidden` : visible du MJ seul."""

    id: str
    label: str
    hidden: bool = False
    color: StatusColor = StatusColor.NEUTRE


class StatusCreate(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    hidden: bool = Field(False, description="Visible du MJ seul (réservé au MJ).")
    color: StatusColor = StatusColor.NEUTRE


class StatusUpdate(BaseModel):
    """Seuls les champs envoyés changent. `hidden` (cacher / révéler) est réservé au MJ."""

    hidden: bool | None = None
    color: StatusColor | None = None


InstanceRead.model_rebuild()


# --- Carte de la room ------------------------------------------------------------------------------------
# Import : fichier Universal VTT (.dd2vtt de Dungeon Alchemist, .uvtt...), JSON avec l'image en base64.
# Coordonnées en cases. Les champs non lus ici (environnement...) sont ignorés.

Coord = Annotated[float, Field(allow_inf_nan=False, ge=-10_000, le=10_000)]


class UvttPoint(BaseModel):
    x: Coord
    y: Coord


class UvttResolution(BaseModel):
    map_origin: UvttPoint = UvttPoint(x=0, y=0)
    map_size: UvttPoint
    pixels_per_grid: int = Field(ge=8, le=1024)


class UvttPortal(BaseModel):
    bounds: list[UvttPoint] = Field(min_length=2, max_length=2)
    closed: bool = True


class UvttLight(BaseModel):
    """Source de lumière (torche, brasero...). `color` : hexadécimal AARRGGBB (Dungeon Alchemist) ou RRGGBB."""

    position: UvttPoint
    range: float = Field(4, allow_inf_nan=False, ge=0, le=100)
    intensity: float = Field(1, allow_inf_nan=False, ge=0, le=100)
    color: str = Field("ffffffff", max_length=16)


class UvttFile(BaseModel):
    resolution: UvttResolution
    line_of_sight: list[list[UvttPoint]] = []
    # Format 0.3 : décor qui bloque la vue (piliers, rochers...).
    objects_line_of_sight: list[list[UvttPoint]] = []
    portals: list[UvttPortal] = []
    lights: list[UvttLight] = []
    image: str = Field(min_length=1)


class DoorRead(BaseModel):
    """Porte (id : son rang sur la carte). Fermée, elle bloque la vue."""

    id: int
    # Listes plutôt que tuples : openapi-fetch ne garde pas les tuples dans ses types de réponse.
    a: list[float]
    b: list[float]
    closed: bool


class DoorUpdate(BaseModel):
    closed: bool


class LightRead(BaseModel):
    """Lumière de la carte (centre, en cases). `color` : « #rrggbb »."""

    x: float
    y: float
    range: float
    intensity: float
    color: str


class TokenRead(BaseModel):
    """Pion d'un personnage en jeu sur la carte (centre, en cases)."""

    instance_id: int
    x: float
    y: float


class TokenMove(BaseModel):
    """Poser ou déplacer un pion ; `x` et `y` à null le retirent de la carte."""

    x: Coord | None = None
    y: Coord | None = None

    @model_validator(mode="after")
    def _both_or_none(self) -> "TokenMove":
        if (self.x is None) != (self.y is None):
            raise ValueError("x et y vont ensemble")
        return self


class MapPing(BaseModel):
    """Un endroit de la carte que l'on montre aux autres (en cases)."""

    x: Coord
    y: Coord


class MapSummary(BaseModel):
    """Carte dans la liste de la room. `active` : celle que voient les joueurs (une au plus), avec ses étages.
    `base_id` : la carte dont celle-ci est un étage, `elevation` cases plus haut (null : carte seule ou base)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    active: bool
    base_id: int | None = None
    elevation: float = 0
    # Décalage d'un étage sur sa base, en cases.
    offset_x: float = 0
    offset_y: float = 0
    # Quart de tour (0, 90, 180, 270, sens horaire) avec lequel dessiner l'image : tout le reste est déjà tourné.
    rotation: int = 0


class MapUpdate(BaseModel):
    """Champs absents : inchangés. `active` à true montre la carte (son bâtiment : la base et ses étages) aux joueurs,
    à la place de l'autre ; à false, plus aucune carte pour eux. `base_id` : en faire un étage de cette carte, ou
    null pour la remettre seule. `elevation` : hauteur de l'étage au-dessus de sa base, `offset_x`/`offset_y` : son
    décalage sur elle, en cases."""

    active: bool | None = None
    base_id: int | None = None
    elevation: float | None = Field(None, allow_inf_nan=False, ge=-100, le=100)
    offset_x: float | None = Field(None, allow_inf_nan=False, ge=-500, le=500)
    offset_y: float | None = Field(None, allow_inf_nan=False, ge=-500, le=500)


class MapRotate(BaseModel):
    """Un quart de tour, dans le sens horaire ou non."""

    clockwise: bool = True


class Hole(BaseModel):
    """Trou dessiné par le MJ (cage d'escalier, balcon) : rectangle en cases, découpé dans le sol en 3D."""

    x: Coord
    y: Coord
    w: float = Field(allow_inf_nan=False, gt=0, le=500)
    h: float = Field(allow_inf_nan=False, gt=0, le=500)


class HolesUpdate(BaseModel):
    """Tous les trous de la carte (remplacent les précédents)."""

    holes: list[Hole] = Field(max_length=200)


class Volume(BaseModel):
    """Bloc dessiné par le MJ (estrade, pilier, caisse) : rectangle en cases et hauteur. Il bloque la vue."""

    x: Coord
    y: Coord
    w: float = Field(allow_inf_nan=False, gt=0, le=500)
    h: float = Field(allow_inf_nan=False, gt=0, le=500)
    height: float = Field(allow_inf_nan=False, gt=0, le=50)


class VolumesUpdate(BaseModel):
    """Tous les volumes de la carte (remplacent les précédents)."""

    volumes: list[Volume] = Field(max_length=500)


class MapRead(MapSummary):
    """Une carte. `tokens` : pour un joueur, le serveur ne garde que les pions qu'un PJ voit (vision de groupe) ;
    les PJ sont toujours là. L'image est sur `GET .../maps/{id}/image`."""

    width: float
    height: float
    pixels_per_grid: int
    # [x1, y1, x2, y2] par mur.
    walls: list[list[float]]
    doors: list[DoorRead]
    lights: list[LightRead]
    volumes: list[Volume] = []
    holes: list[Hole] = []
    tokens: list[TokenRead]
