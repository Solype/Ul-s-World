import json
import struct

from app.api.characters import glb_error
from tests.test_maps import on_map  # noqa: F401  (fixture : carte montrée, PJ d'alice et loup posés)
from tests.test_rooms import table  # noqa: F401


def glb(doc: dict | None = None) -> bytes:
    """Un .glb minimal : en-tête, puis le bloc JSON complété d'espaces jusqu'à un multiple de 4 octets."""
    data = json.dumps(doc or {"asset": {"version": "2.0"}}).encode()
    data += b" " * (-len(data) % 4)
    return b"glTF" + struct.pack("<II", 2, 20 + len(data)) + struct.pack("<II", len(data), 0x4E4F534A) + data


def test_glb_checks():
    assert glb_error(glb()) is None
    embedded = {"asset": {}, "buffers": [{"byteLength": 4}], "images": [{"uri": "data:image/png;base64,AA"}]}
    assert glb_error(glb(embedded)) is None
    assert "glTF" in glb_error(b"PK\x03\x04" + bytes(40))
    assert glb_error(glb()[:-4]) is not None  # longueur annoncée fausse
    # Une texture à une adresse externe : chargée par le navigateur de chaque joueur.
    assert "contenir" in glb_error(glb({"asset": {}, "images": [{"uri": "https://exemple.net/t.png"}]}))
    assert "compress" in glb_error(glb({"asset": {}, "extensionsRequired": ["KHR_draco_mesh_compression"]}))


def test_owner_uploads_a_token_model_the_room_loads(on_map):  # noqa: F811
    gm, alice, bob, room, pj = on_map["gm"], on_map["alice"], on_map["bob"], on_map["room"], on_map["pj"]
    url = f"/api/characters/{pj}/token-model"
    headers = {"Content-Type": "model/gltf-binary"}
    assert alice.get(url).status_code == 404
    assert bob.put(url, content=glb(), headers=headers).status_code == 403
    assert alice.put(url, content=b"pas un modele", headers=headers).status_code == 422
    sheet = alice.put(url, content=glb(), headers=headers).json()
    assert sheet["token_model_at"] is not None
    # Les membres de la room le chargent ; l'instance l'annonce.
    res = bob.get(url)
    assert res.status_code == 200 and res.content == glb() and res.headers["content-type"] == "model/gltf-binary"
    assert on_map["outsider"].get(url).status_code == 404
    [pc] = [i for i in gm.get(f"/api/rooms/{room}/instances").json() if i["id"] == on_map["pc"]]
    # Même instant ; SQLite (tests) perd le fuseau en relisant la date.
    assert pc["character"]["token_model_at"].removesuffix("Z") == sheet["token_model_at"].removesuffix("Z")
    assert alice.delete(url).json()["token_model_at"] is None
    assert bob.get(url).status_code == 404
