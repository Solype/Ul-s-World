import json
import re
import struct
import unicodedata
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query, Response, status
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import admin_user, can_edit, can_view, current_user
from app.api.instances import push_instance
from app.db import get_session
from app.models import Character, User
from app.realtime.manager import notify_character
from app.rules.data import BOTTES_PER_PC, SKILL_POOLS
from app.rules.role_model import RESOURCE_STATS
from app.rules.roles import apply_role_points, compute_role_points, raise_to_floor, stored_role_points
from app.rules.traits import expected_mana_max, trait_effects
from app.rules.validation import ValidationReport, validate_character
from app.schemas import (
    EXPORT_VERSION,
    CharacterBase,
    CharacterCreate,
    CharacterExport,
    CharacterImport,
    CharacterKind,
    CharacterRead,
    CharacterUpdate,
    CreationMode,
    OwnerUpdate,
    TraitPick,
    upgrade_export,
)

router = APIRouter(prefix="/characters", tags=["characters"])

# Routes synchrones : FastAPI les exécute dans un thread, la session SQLAlchemy (synchrone) ne bloque
# donc pas la boucle d'événements. Les événements websocket partent après la réponse (BackgroundTasks).
#
# Toutes les routes demandent d'être connecté. Un joueur ne voit que ses personnages, un admin voit tout.


def _get_or_404(session: Session, character_id: int, user: User, edit: bool = False) -> Character:
    """404 pour un personnage qu'on ne peut pas voir : on ne révèle pas qu'il existe.
    403 pour un personnage qu'on voit (via une room) sans pouvoir le modifier."""
    character = session.get(Character, character_id)
    if character is None or not can_view(session, user, character):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Personnage introuvable")
    if edit and not can_edit(user, character):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Seul le propriétaire peut modifier ce personnage")
    return character


def _uses_role_points(character: Character) -> bool:
    return character.kind == CharacterKind.PJ and character.creation_mode == CreationMode.RULES


def _sync_role_points(character: Character) -> None:
    """Applique ce que donnent les rôles et les choix du joueur (y compris les animaux totems),
    en tenant compte des traits (compétences inaccessibles, Hostilité des esprits, Demi-démon).

    - PCR : remplacés par le calcul ;
    - Magie, bottes : exactement rôles + achats en PC ;
    - mana max : exactement rôles + 15 × PCP mis dans la réserve Mana (voir `expected_mana_max`) ;
    - connaissances, ressources : remontées au minimum donné par les rôles
      (ce que le joueur a ajouté au-dessus est conservé), sauf la piété : exactement celle des rôles,
      pour la piété de départ comme pour celle de chaque dieu choisi.
    """
    roles = character.roles or {}
    creation = character.creation or {}
    extra = creation.get("extra_pc", {})
    fx, _ = trait_effects([TraitPick(**t) for t in character.traits or []], character.species,
                          (character.resources or {}).get("piete", 0))
    totems = [] if fx.no_totem_bonus else [i["name"] for i in (character.selections or {}).get("animaux_totems", [])]
    points = compute_role_points(roles.get("primary", []), roles.get("secondary", []),
                                 creation.get("role_choices", {}), totems,
                                 set(fx.role_forbidden_skills), set(fx.role_forbidden_groups))
    character.skills, character.skill_groups = apply_role_points(
        character.skills or {}, character.skill_groups or {}, points.skills, points.skill_groups
    )
    character.magic = points.stats.get("magic", 0) + extra.get("magic", 0)
    character.bottes = points.stats.get("bottes", 0) + extra.get("bottes", 0) * BOTTES_PER_PC
    character.knowledges = raise_to_floor(character.knowledges or {}, points.knowledges)
    mana_pool = (character.pools or {}).get("mana", 0) * SKILL_POOLS["mana"]["per_point"]
    character.mana = {**(character.mana or {}), "max": expected_mana_max(points.stats.get("mana", 0), mana_pool, fx)}
    character.resources = raise_to_floor(
        character.resources or {}, {k: v for k, v in points.stats.items() if k in RESOURCE_STATS}
    )
    # La piété de départ est exactement celle des rôles, et chaque dieu choisi part de cette piété.
    piete = points.stats.get("piete", 0)
    if piete or "piete" in character.resources:
        character.resources = {**character.resources, "piete": piete}
    selections = character.selections or {}
    if selections.get("dieux"):
        character.selections = {**selections, "dieux": [{**g, "value": piete} for g in selections["dieux"]]}


@router.get("", response_model=list[CharacterRead], summary="Lister les personnages")
def list_characters(kind: CharacterKind | None = None, user: User = Depends(current_user),
                    session: Session = Depends(get_session)) -> list[Character]:
    """`kind` filtre par type : `pj`, `pnj` ou `monstre`. Sans filtre, tout est renvoyé.

    Un joueur reçoit ses personnages, un admin ceux de tout le monde."""
    query = select(Character).order_by(Character.updated_at.desc())
    if not user.is_admin:
        query = query.where(Character.owner_id == user.id)
    if kind is not None:
        query = query.where(Character.kind == kind)
    return list(session.scalars(query))


@router.post("", response_model=CharacterRead, status_code=status.HTTP_201_CREATED, summary="Créer un personnage")
def create_character(payload: CharacterCreate, background: BackgroundTasks, user: User = Depends(current_user),
                     session: Session = Depends(get_session)) -> Character:
    """Le personnage appartient au compte qui le crée."""
    character = Character(**payload.model_dump(mode="json"), owner=user)
    # Personnage importé modifié hors règles : ses PCR et valeurs imposées sont gardés tels quels.
    if _uses_role_points(character) and not character.off_rules:
        _sync_role_points(character)
    session.add(character)
    session.commit()
    background.add_task(notify_character, "character.created", character.id, character.owner_id)
    return character


@router.post("/import", response_model=CharacterRead, status_code=status.HTTP_201_CREATED,
             summary="Importer un personnage (fichier JSON d'export)")
def import_character(payload: CharacterImport, background: BackgroundTasks, user: User = Depends(current_user),
                     session: Session = Depends(get_session)) -> Character:
    """Recrée le personnage d'un fichier d'export, converti s'il vient d'une version antérieure.
    C'est un nouveau personnage, qui appartient à celui qui l'importe."""
    if payload.version > EXPORT_VERSION:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            "Fichier d'une version plus récente de NewMannheim : mettre à jour le serveur")
    try:
        character = CharacterCreate.model_validate(upgrade_export(payload.version, payload.character))
    except ValidationError as e:
        raise RequestValidationError([{**err, "loc": ("body", "character", *err["loc"])} for err in e.errors()]) from e
    return create_character(character, background, user, session)


@router.get("/{character_id}", response_model=CharacterRead, summary="Lire un personnage")
def get_character(character_id: int, user: User = Depends(current_user),
                  session: Session = Depends(get_session)) -> Character:
    return _get_or_404(session, character_id, user)


@router.patch("/{character_id}", response_model=CharacterRead, summary="Modifier un personnage")
def update_character(
    character_id: int,
    payload: CharacterUpdate,
    background: BackgroundTasks,
    sync_roles: bool = Query(
        False,
        description="Recalculer les PCR à partir des rôles et des choix actuels. "
        "Sinon, les PCR stockés sont conservés (les valeurs envoyées par le client sont ignorées).",
    ),
    off_rules: bool = Query(
        False,
        description="Modification hors règles : les valeurs envoyées (PCR compris) sont gardées telles quelles, "
        "sans recalcul ni PCR imposés (`sync_roles` est ignoré), et le personnage est marqué `off_rules`.",
    ),
    user: User = Depends(current_user),
    session: Session = Depends(get_session),
) -> Character:
    character = _get_or_404(session, character_id, user, edit=True)
    stored_pcr = stored_role_points(character.skills or {}, character.skill_groups or {})
    # La marque ne se pose que par le paramètre `off_rules` et ne s'enlève pas.
    for field, value in payload.model_dump(mode="json", exclude_unset=True, exclude={"off_rules"}).items():
        setattr(character, field, value)
    if off_rules:
        character.off_rules = True
    elif _uses_role_points(character):
        if sync_roles:
            _sync_role_points(character)
        else:
            character.skills, character.skill_groups = apply_role_points(
                character.skills or {}, character.skill_groups or {}, *stored_pcr
            )
    session.commit()
    background.add_task(notify_character, "character.updated", character.id, character.owner_id)
    # Personnage en jeu : les rooms voient tout de suite la fiche à jour (ressources des dieux, « fiche modifiée »).
    _push_rooms(background, character)
    return character


TOKEN_MODEL_MAX = 8 * 1024 * 1024
_GLB_JSON_CHUNK = 0x4E4F534A
# Le navigateur ne lit ces extensions qu'avec un décodeur en plus (Draco, meshopt, KTX2), qu'on ne charge pas.
_GLB_UNSUPPORTED = {"KHR_draco_mesh_compression", "EXT_meshopt_compression", "KHR_texture_basisu"}


def glb_error(data: bytes) -> str | None:
    """Pourquoi ce fichier n'est pas un pion 3D acceptable (None : il l'est). Un .glb (glTF 2 binaire) autonome :
    une donnée ou texture en fichier externe ferait charger au navigateur des joueurs une adresse choisie par
    l'auteur du modèle."""
    if len(data) < 20 or data[:4] != b"glTF":
        return "Le pion doit être un modèle .glb (glTF binaire)"
    version, length = struct.unpack_from("<II", data, 4)
    chunk_length, chunk_type = struct.unpack_from("<II", data, 12)
    if version != 2 or length != len(data) or chunk_type != _GLB_JSON_CHUNK or 20 + chunk_length > len(data):
        return "Fichier .glb abîmé, ou d'une autre version que glTF 2"
    try:
        doc = json.loads(data[20:20 + chunk_length])
    except ValueError:
        return "Fichier .glb abîmé"
    if not isinstance(doc, dict):
        return "Fichier .glb abîmé"
    uris = [item.get("uri") for key in ("buffers", "images") for item in doc.get(key) or [] if isinstance(item, dict)]
    if any(isinstance(uri, str) and not uri.startswith("data:") for uri in uris):
        return "Le modèle doit tout contenir (textures comprises) : exporte-le en .glb, pas en .gltf avec des fichiers"
    if _GLB_UNSUPPORTED & set(doc.get("extensionsRequired") or []):
        return "Modèle compressé (Draco, meshopt ou KTX2) : exporte-le sans compression"
    return None


def _push_rooms(background: BackgroundTasks, character: Character) -> None:
    """Personnage en jeu : les rooms voient tout de suite le changement."""
    for link in character.room_links:
        for instance in link.instances:
            push_instance(background, instance)


@router.put("/{character_id}/token-model", response_model=CharacterRead, summary="Téléverser le pion 3D (.glb)")
def set_token_model(character_id: int, data: Annotated[bytes, Body(media_type="model/gltf-binary")],
                    background: BackgroundTasks, user: User = Depends(current_user),
                    session: Session = Depends(get_session)) -> Character:
    """Le fichier .glb brut dans le corps de la requête, 8 Mo au plus. Remplace le précédent. Le propriétaire seulement."""
    character = _get_or_404(session, character_id, user, edit=True)
    if len(data) > TOKEN_MODEL_MAX:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Modèle trop lourd : 8 Mo au plus")
    if (error := glb_error(data)) is not None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, error)
    character.token_model, character.token_model_at = data, datetime.now(UTC)
    session.commit()
    _push_rooms(background, character)
    return character


@router.delete("/{character_id}/token-model", response_model=CharacterRead, summary="Retirer le pion 3D")
def delete_token_model(character_id: int, background: BackgroundTasks, user: User = Depends(current_user),
                       session: Session = Depends(get_session)) -> Character:
    character = _get_or_404(session, character_id, user, edit=True)
    character.token_model, character.token_model_at = None, None
    session.commit()
    _push_rooms(background, character)
    return character


@router.get("/{character_id}/token-model", summary="Pion 3D (.glb)", response_class=Response,
            responses={200: {"content": {"model/gltf-binary": {}}}})
def token_model(character_id: int, user: User = Depends(current_user),
                session: Session = Depends(get_session)) -> Response:
    """Mêmes droits que la fiche. L'URL porte la date d'envoi (`?v=`) : un nouveau modèle change d'adresse, le cache
    du navigateur peut garder l'ancien sans revalider."""
    character = _get_or_404(session, character_id, user)
    if character.token_model is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Pas de pion 3D")
    return Response(character.token_model, media_type="model/gltf-binary",
                    headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.put("/{character_id}/owner", response_model=CharacterRead, summary="Changer le propriétaire (admin)")
def set_owner(character_id: int, payload: OwnerUpdate, background: BackgroundTasks,
              user: User = Depends(admin_user), session: Session = Depends(get_session)) -> Character:
    character = _get_or_404(session, character_id, user)
    new_owner = session.get(User, payload.owner_id)
    if new_owner is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Compte introuvable")
    previous_owner_id = character.owner_id
    character.owner = new_owner
    session.commit()
    background.add_task(notify_character, "character.updated", character.id, previous_owner_id, new_owner.id)
    return character


@router.delete("/{character_id}", status_code=status.HTTP_204_NO_CONTENT, summary="Supprimer un personnage")
def delete_character(character_id: int, background: BackgroundTasks, user: User = Depends(current_user),
                     session: Session = Depends(get_session)) -> None:
    character = _get_or_404(session, character_id, user, edit=True)
    owner_id = character.owner_id
    session.delete(character)
    session.commit()
    background.add_task(notify_character, "character.deleted", character_id, owner_id)


@router.get("/{character_id}/export", response_model=CharacterExport, summary="Exporter un personnage (fichier JSON)")
def export_character(character_id: int, response: Response, user: User = Depends(current_user),
                     session: Session = Depends(get_session)) -> CharacterExport:
    """Fichier téléchargeable, versionné, à réimporter avec `POST /characters/import`. Le propriétaire n'y
    figure pas : à l'import, le personnage appartient à celui qui l'importe."""
    character = CharacterRead.model_validate(_get_or_404(session, character_id, user))
    slug = re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD", character.name).encode("ascii", "ignore").decode().lower())
    filename = f"{slug.strip('-') or 'personnage'}.json"
    response.headers["Content-Disposition"] = (
        f'attachment; filename="{filename}"; filename*=UTF-8\'\'{quote(character.name)}.json')
    return CharacterExport(exported_at=datetime.now(UTC), character=CharacterBase.model_validate(character.model_dump()))


@router.get("/{character_id}/validation", response_model=ValidationReport, summary="Vérifier un personnage sauvegardé")
def validate_saved(character_id: int, user: User = Depends(current_user),
                   session: Session = Depends(get_session)) -> ValidationReport:
    character = CharacterRead.model_validate(_get_or_404(session, character_id, user))
    return validate_character(character)
