"""Tables SQL.

Les blocs qui suivent la structure de la fiche (attributs, compétences, rôles...) sont stockés
en JSON : les règles bougent encore, et ajouter une compétence ne doit pas demander de migration.
Les champs sur lesquels on filtre ou trie (nom, type, espèce, dates) restent des colonnes.

PJ, PNJ et monstres partagent la même table : ils ont la même fiche, seuls `kind` et
`creation_mode` les distinguent. `creation` n'est rempli que pour une création selon les règles.

Chaque personnage a un propriétaire (`owner_id`), le compte qui l'a créé. La colonne accepte NULL
pour les personnages créés avant les comptes : ils sont rattachés au premier admin à son inscription.
"""

from datetime import UTC, datetime

from sqlalchemy import (
    JSON, Boolean, DateTime, Float, ForeignKey, ForeignKeyConstraint, Integer, LargeBinary, String, Text, false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


def _now() -> datetime:
    return datetime.now(UTC)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Stocké en minuscules : « Alice » et « alice » sont le même compte.
    username: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UserSession(Base):
    """Session de connexion. Seule l'empreinte (SHA-256) du jeton est stockée, le jeton lui-même
    n'existe que dans le cookie du navigateur."""

    __tablename__ = "user_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship(lazy="joined")


class Character(Base):
    __tablename__ = "characters"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    owner: Mapped[User | None] = relationship(lazy="joined")
    name: Mapped[str] = mapped_column(String(100), index=True)
    kind: Mapped[str] = mapped_column(String(20), index=True, default="pj")
    creation_mode: Mapped[str] = mapped_column(String(10), default="rules")
    # Modifié au moins une fois hors règles (PCR et limites non imposés), voir PATCH `?off_rules=true`.
    off_rules: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())
    species: Mapped[str | None] = mapped_column(String(50), index=True)
    age: Mapped[int | None]
    attributes: Mapped[dict] = mapped_column(JSON, default=dict)
    magic: Mapped[int] = mapped_column(default=0)
    bottes: Mapped[int] = mapped_column(default=0)
    roles: Mapped[dict] = mapped_column(JSON, default=dict)
    skill_groups: Mapped[dict] = mapped_column(JSON, default=dict)
    skills: Mapped[dict] = mapped_column(JSON, default=dict)
    pools: Mapped[dict] = mapped_column(JSON, default=dict)
    knowledges: Mapped[dict] = mapped_column(JSON, default=dict)
    mana: Mapped[dict] = mapped_column(JSON, default=dict)
    resources: Mapped[dict] = mapped_column(JSON, default=dict)
    selections: Mapped[dict] = mapped_column(JSON, default=dict)
    traits: Mapped[list] = mapped_column(JSON, default=list)
    equipment: Mapped[list] = mapped_column(JSON, default=list)
    relations: Mapped[list] = mapped_column(JSON, default=list)
    notes: Mapped[str] = mapped_column(Text, default="")
    creation: Mapped[dict | None] = mapped_column(JSON)
    # Monstres : caractéristiques et armure naturelle (schemas.Monster).
    monster: Mapped[dict | None] = mapped_column(JSON)
    # Pion 3D (fichier .glb) téléversé par le propriétaire ; chargé seulement quand on le sert. `token_model_at` :
    # date du dernier envoi (null : pas de modèle), qui sert aussi de version dans l'URL (cache).
    token_model: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    token_model_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)
    # Rooms où le personnage est proposé ou accepté : supprimé avec lui.
    room_links: Mapped[list["RoomCharacter"]] = relationship(back_populates="character", cascade="all, delete-orphan")


class Room(Base):
    """Table de jeu. Son créateur en est le MJ ; les joueurs la rejoignent par code ou sont ajoutés par le MJ."""

    __tablename__ = "rooms"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    gm_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    gm: Mapped[User] = relationship(lazy="joined")
    # Code d'invitation, sans tiret ni minuscule (affiché `ABCD-EFGH`). Le MJ peut en générer un nouveau.
    invite_code: Mapped[str] = mapped_column(String(16), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    members: Mapped[list["RoomMember"]] = relationship(back_populates="room", cascade="all, delete-orphan",
                                                     lazy="selectin", order_by="RoomMember.joined_at")
    characters: Mapped[list["RoomCharacter"]] = relationship(back_populates="room", cascade="all, delete-orphan",
                                                           lazy="selectin", order_by="RoomCharacter.created_at")
    messages: Mapped[list["ChatMessage"]] = relationship(cascade="all, delete-orphan")
    groups: Mapped[list["RoomGroup"]] = relationship(cascade="all, delete-orphan", lazy="selectin",
                                                     order_by="RoomGroup.position")
    maps: Mapped[list["RoomMap"]] = relationship(cascade="all, delete-orphan", order_by="RoomMap.id")


class RoomMap(Base):
    """Carte d'une room, importée d'un fichier Universal VTT (Dungeon Alchemist, Dungeondraft...). Coordonnées en
    cases, origine en haut à gauche de l'image. Le MJ en prépare plusieurs ; une seule, `active`, est montrée aux
    joueurs, avec ses étages. Chaque carte garde ses pions (`MapToken`).

    Étages : une carte posée sur une autre (`base_id`, un seul niveau : une base n'est l'étage de personne) à
    `elevation` cases au-dessus d'elle. La base et ses étages forment un bâtiment, montré ou caché d'un bloc."""

    __tablename__ = "room_maps"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    active: Mapped[bool] = mapped_column(Boolean, default=False)
    # Chargée seulement quand on la sert : elle pèse plusieurs Mo.
    image: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    image_type: Mapped[str] = mapped_column(String(20))
    width: Mapped[float] = mapped_column(Float)
    height: Mapped[float] = mapped_column(Float)
    pixels_per_grid: Mapped[int] = mapped_column(Integer)
    # Murs qui bloquent la vue : [[x1, y1, x2, y2], ...].
    walls: Mapped[list] = mapped_column(JSON, default=list)
    # Portes : [{"a": [x, y], "b": [x, y], "closed": bool}] ; une porte fermée bloque la vue. Id = rang dans la liste.
    doors: Mapped[list] = mapped_column(JSON, default=list)
    # Lumières : [{"x", "y", "range", "intensity", "color": "#rrggbb"}].
    lights: Mapped[list] = mapped_column(JSON, default=list)
    # Volumes dessinés par le MJ (estrade, pilier, caisse) : [{"x", "y", "w", "h", "height"}] en cases. Ils bloquent
    # la vue comme des murs.
    volumes: Mapped[list] = mapped_column(JSON, default=list)
    base_id: Mapped[int | None] = mapped_column(ForeignKey("room_maps.id", ondelete="SET NULL"), index=True)
    elevation: Mapped[float] = mapped_column(Float, default=0)
    # Décalage d'un étage sur sa base, en cases (alignement des escaliers en 3D).
    offset_x: Mapped[float] = mapped_column(Float, default=0)
    offset_y: Mapped[float] = mapped_column(Float, default=0)
    # Quarts de tour (degrés, sens horaire) de l'image téléversée. Murs, portes, pions... sont déjà tournés : seule
    # l'image, gardée telle quelle, est dessinée tournée par le client.
    rotation: Mapped[int] = mapped_column(Integer, default=0)
    # Trous dessinés par le MJ (cage d'escalier, balcon) : [{"x", "y", "w", "h"}] en cases. Le sol 3D y est découpé.
    holes: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    tokens: Mapped[list["MapToken"]] = relationship(back_populates="map", cascade="all, delete-orphan",
                                                    lazy="selectin")


class MapToken(Base):
    """Pion d'un personnage en jeu sur une carte (centre, en cases). Une ligne par carte : un pion garde sa place
    sur chaque carte. Une ligne à part (et pas du JSON sur la carte) : deux déplacements simultanés ne s'écrasent pas."""

    __tablename__ = "map_tokens"

    map_id: Mapped[int] = mapped_column(ForeignKey("room_maps.id", ondelete="CASCADE"), primary_key=True)
    instance_id: Mapped[int] = mapped_column(ForeignKey("character_instances.id", ondelete="CASCADE"),
                                             primary_key=True, index=True)
    x: Mapped[float] = mapped_column(Float)
    y: Mapped[float] = mapped_column(Float)

    map: Mapped[RoomMap] = relationship(back_populates="tokens")
    instance: Mapped["CharacterInstance"] = relationship(back_populates="map_tokens", lazy="joined")


class RoomMember(Base):
    """Joueur d'une room (le MJ n'y figure pas : c'est `Room.gm`)."""

    __tablename__ = "room_members"

    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    room: Mapped[Room] = relationship(back_populates="members")
    user: Mapped[User] = relationship(lazy="joined")


class RoomCharacter(Base):
    """Personnage proposé (`pending`) ou intégré (`accepted`) à une room. Un refus supprime la ligne."""

    __tablename__ = "room_characters"

    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), primary_key=True)
    character_id: Mapped[int] = mapped_column(ForeignKey("characters.id", ondelete="CASCADE"), primary_key=True,
                                              index=True)
    status: Mapped[str] = mapped_column(String(10), default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    room: Mapped[Room] = relationship(back_populates="characters")
    character: Mapped[Character] = relationship(back_populates="room_links", lazy="joined")
    # Personnage en jeu (moniteurs). Une seule pour un PJ ; plusieurs possibles plus tard (monstres).
    instances: Mapped[list["CharacterInstance"]] = relationship(
        back_populates="link", cascade="all, delete-orphan", lazy="selectin", order_by="CharacterInstance.id")


class RoomGroup(Base):
    """Groupe de personnages en jeu dans une room (l'avant-garde, une embuscade...), formé par le MJ.
    Un groupe vide reste (le MJ y glisse ensuite des cartes) ; le dissoudre remet ses cartes hors groupe."""

    __tablename__ = "room_groups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    # Place parmi les groupes de la room (après les personnages hors groupe).
    position: Mapped[int] = mapped_column(Integer, default=0)


class CharacterInstance(Base):
    """Un personnage en jeu dans une room : la fiche sert de modèle, l'instance porte l'état
    (moniteurs de condition, statuts, ressources des dieux). Elle vit et meurt avec la présence du personnage
    dans la room."""

    __tablename__ = "character_instances"
    __table_args__ = (ForeignKeyConstraint(
        ["room_id", "character_id"], ["room_characters.room_id", "room_characters.character_id"],
        ondelete="CASCADE", name="fk_character_instances_room_character"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(Integer, index=True)
    character_id: Mapped[int] = mapped_column(Integer, index=True)
    # Moniteur -> {"current": n, "max": n} (clés : rules/monitors.MONITORS).
    monitors: Mapped[dict] = mapped_column(JSON, default=dict)
    # Statuts (tags libres : enflammé, empoisonné...) : [{"id", "label", "hidden"}]. `hidden` : vu du MJ seul.
    statuses: Mapped[list] = mapped_column(JSON, default=list)
    # Ressources propres aux dieux, propres à la room : {dieu: {ressource: valeur}} (0 si jamais modifiée).
    god_resources: Mapped[dict] = mapped_column(JSON, default=dict, server_default="{}")
    # Passifs à condition libre activés par le MJ : ids de capacités de la fiche (schemas.MonsterAbility).
    active_abilities: Mapped[list] = mapped_column(JSON, default=list, server_default="[]")
    # Place dans la room (ordre d'affichage choisi par le MJ) ; une nouvelle instance arrive à la fin.
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # Groupe dans la room (NULL : hors groupe). `position` reste l'ordre global : hors groupe, puis groupe par groupe.
    group_id: Mapped[int | None] = mapped_column(
        ForeignKey("room_groups.id", ondelete="SET NULL", name="fk_character_instances_group"))
    # Ce que voient les joueurs : cache | visible | revele (schemas.InstanceVisibility).
    visibility: Mapped[str] = mapped_column(String(10), default="revele", server_default="revele")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now, onupdate=_now)

    link: Mapped[RoomCharacter] = relationship(back_populates="instances")
    group: Mapped[RoomGroup | None] = relationship()
    # Ses pions, sur chaque carte : supprimés avec elle par la base (ON DELETE CASCADE).
    map_tokens: Mapped[list[MapToken]] = relationship(back_populates="instance", cascade="all, delete-orphan",
                                                      passive_deletes=True)


class ChatMessage(Base):
    """Message du chat de table, conservé pour l'historique."""

    __tablename__ = "chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), index=True)
    author_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    author: Mapped[User | None] = relationship(lazy="joined")
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
