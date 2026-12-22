import {
  ArrowLeft, Check, Copy, Crown, FileText, FolderPlus, LogOut, MoreHorizontal, PanelRightClose, PanelRightOpen, Pencil, Plus, RefreshCw,
  Send, Skull, Trash2, UserPlus, Users, UserX, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  api, type Character, type ChatMessage, type Instance, type InstanceVisibility, type Room, type RoomCharacter, type RoomGroup,
  type MapHole, type MapSummary, type MapToken, type MapUpdate, type MapVolume, type RoomMap, type UserPublic,
} from "@/api/client";
import { useUser } from "@/auth/AuthContext";
import type { DamageInput } from "@/components/room/DamagePopover";
import MapView, { buildingOf, MapPicker, MapUploadButton, type MapPingMark } from "@/components/room/MapView";
import RoomBoard, { newGroupLayout, type Layout } from "@/components/room/RoomBoard";
import type { StatusActions, StatusColor } from "@/components/room/StatusTags";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useChannel, WS_FORBIDDEN } from "@/hooks/useChannel";
import { useRules } from "@/hooks/useRules";
import { formatInviteCode, inviteLink, isLocalOnly } from "@/lib/rooms";
import { cn } from "@/lib/utils";
import CharacterSheet from "./CharacterSheet";
import { KIND_LABELS } from "./CharacterEditor";

type Props = {
  id: number;
  onBack: () => void;
  /** Après avoir quitté, été exclu, ou supprimé la room. */
  onGone: () => void;
};

const HISTORY_PAGE = 50;
const TAB_KEY = "newmannheim.room-tab"; // dernier onglet ouvert (En jeu ou Carte) : un rechargement y revient
const path = (room_id: number) => ({ params: { path: { room_id } } });
/** Personnages en jeu dans l'ordre choisi par le MJ. */
const byPosition = (list: Instance[]) => [...list].sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);

/**
 * Une room. Au centre, les personnages en jeu et leurs moniteurs ; à droite, les membres (présence)
 * au-dessus du chat. Invitation et liste des personnages s'ouvrent à la demande, les fiches dans
 * une fenêtre par-dessus la room.
 *
 * Temps réel (canal `room:<id>`) : présence, chat, moniteurs, propositions de personnages.
 * Le reste (membres, nom) est relu après chaque action.
 */
export default function RoomPage({ id, onBack, onGone }: Props) {
  const user = useUser();
  const rules = useRules();
  const [room, setRoom] = useState<Room | null>(null);
  const [missing, setMissing] = useState(false);
  const [online, setOnline] = useState<number[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [mine, setMine] = useState<Character[]>([]);
  const [instances, setInstances] = useState<Instance[]>([]);
  const [groups, setGroups] = useState<RoomGroup[]>([]);
  // Cartes : le MJ les voit toutes et choisit celle qu'il regarde ; un joueur, celle qu'on lui montre.
  const [maps, setMaps] = useState<MapSummary[] | undefined>(undefined);
  const [mapId, setMapId] = useState<number | null>(null);
  // Carte regardée : undefined en chargement, null s'il n'y en a pas.
  const [map, setMap] = useState<RoomMap | null | undefined>(undefined);
  const [deletingMap, setDeletingMap] = useState(false);
  // Pings reçus sur la carte regardée, effacés après quelques secondes.
  const [pings, setPings] = useState<(MapPingMark & { mapId: number })[]>([]);
  // Les autres étages du bâtiment : leurs derniers pions reçus, et un compteur qui change quand l'un d'eux change.
  const [floorTokens, setFloorTokens] = useState<Record<number, MapToken[]>>({});
  const [floorsVersion, setFloorsVersion] = useState(0);
  const pingKey = useRef(0);
  // « chat » : onglet des petits écrans seulement ; sur grand écran, le chat est toujours à côté.
  const [view, setView] = useState<"plaquettes" | "carte" | "chat">(() => {
    try { return localStorage.getItem(TAB_KEY) === "carte" ? "carte" : "plaquettes"; } catch { return "plaquettes"; }
  });
  const [unread, setUnread] = useState(false);
  const openTab = (v: typeof view) => {
    setView(v);
    if (v === "chat") return setUnread(false);
    try { localStorage.setItem(TAB_KEY, v); } catch { /* navigation privée : non retenu */ }
  };
  // Tablette tournée en largeur : le chat repasse à côté, son onglet n'existe plus.
  useEffect(() => {
    const wide = matchMedia("(min-width: 64rem)");
    const change = () => { if (wide.matches) setView((v) => (v === "chat" ? "plaquettes" : v)); };
    wide.addEventListener("change", change);
    return () => wide.removeEventListener("change", change);
  }, []);
  const [hideChat, setHideChat] = useState(false); // carte : membres et chat masqués (grand écran)
  const wideMap = view === "carte" && hideChat;
  const [confirm, setConfirm] = useState<"leave" | "delete" | null>(null);
  const [excluding, setExcluding] = useState<UserPublic | null>(null); // joueur que le MJ s'apprête à exclure
  // PJ que le MJ s'apprête à retirer de la room depuis sa carte.
  const [removingPc, setRemovingPc] = useState<Instance["character"] | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [monstersOpen, setMonstersOpen] = useState(false);
  // Fiche affichée par-dessus la room.
  const [sheetId, setSheetId] = useState<number | null>(null);

  const isGM = room?.gm.id === user.id;

  const load = useCallback(() => {
    api.GET("/api/rooms/{room_id}", path(id)).then(({ data }) => (data ? setRoom(data) : setMissing(true)));
  }, [id]);
  useEffect(load, [load]);
  const loadInstances = useCallback(() => {
    api.GET("/api/rooms/{room_id}/instances", path(id)).then(({ data }) => data && setInstances(data));
  }, [id]);
  useEffect(loadInstances, [loadInstances]);
  const loadGroups = useCallback(() => {
    api.GET("/api/rooms/{room_id}/groups", path(id)).then(({ data }) => data && setGroups(data));
  }, [id]);
  useEffect(loadGroups, [loadGroups]);
  const loadMaps = useCallback(() => {
    api.GET("/api/rooms/{room_id}/maps", path(id)).then(({ data }) => setMaps(data ?? []));
  }, [id]);
  useEffect(loadMaps, [loadMaps]);
  // On reste sur la carte (l'étage) qu'on regarde tant qu'on la voit encore ; sinon, celle qui est montrée. Un joueur
  // ne reçoit que la carte montrée et ses étages : un autre bâtiment montré le ramène à sa base.
  const isGMNow = room?.gm.id === user.id;
  useEffect(() => {
    if (!maps) return;
    setMapId((current) => (maps.some((m) => m.id === current) ? current
      : (maps.find((m) => m.active) ?? (isGMNow ? maps[0] : undefined))?.id ?? null));
  }, [maps, isGMNow]);
  const mapsLoaded = maps !== undefined;
  // Le bâtiment de la carte regardée : onglets d'étages, et empilement en 3D.
  const floors = maps && mapId !== null ? buildingOf(maps, mapId) : [];
  const loadMap = useCallback(() => {
    if (mapId === null) return setMap(mapsLoaded ? null : undefined);
    api.GET("/api/rooms/{room_id}/maps/{map_id}", { params: { path: { room_id: id, map_id: mapId } } })
      .then(({ data }) => setMap(data ?? null));
  }, [id, mapId, mapsLoaded]);
  useEffect(loadMap, [loadMap]);
  useEffect(() => {
    api.GET("/api/rooms/{room_id}/messages", { params: { path: { room_id: id }, query: { limit: HISTORY_PAGE } } })
      .then(({ data }) => { setMessages(data ?? []); setHasOlder((data?.length ?? 0) === HISTORY_PAGE); });
    api.GET("/api/characters").then(({ data }) => setMine((data ?? []).filter((c) => c.owner?.id === user.id)));
  }, [id, user.id]);

  const addMessage = (m: ChatMessage) =>
    setMessages((prev) => (prev.some((p) => p.id === m.id) ? prev : [...prev, m]));
  // Ajout ou mise à jour : un monstre ajouté, ou qui devient visible pour un joueur, arrive comme une nouvelle instance,
  // à sa place dans l'ordre choisi par le MJ.
  const putInstance = (i: Instance) => setInstances((prev) => byPosition(
    prev.some((p) => p.id === i.id) ? prev.map((p) => (p.id === i.id ? i : p)) : [...prev, i]));
  const dropInstance = (instanceId: number) => setInstances((prev) => prev.filter((p) => p.id !== instanceId));

  // Monstres (MJ) : mise en jeu d'un exemplaire, visibilité, retrait.
  const addMonster = async (character_id: number) => {
    const { data } = await api.POST("/api/rooms/{room_id}/instances", { ...path(id), body: { character_id } });
    if (data) { putInstance(data); toast.success(`${data.character.name} ajouté, caché aux joueurs`); }
    else toast.error("Ajout impossible");
  };
  const setVisibility = async (instanceId: number, visibility: InstanceVisibility) => {
    const { data } = await api.PUT("/api/rooms/{room_id}/instances/{instance_id}/visibility",
      { params: { path: { room_id: id, instance_id: instanceId } }, body: { visibility } });
    if (data) putInstance(data);
    else toast.error("Action impossible");
  };
  const removeInstance = async (instanceId: number) => {
    const { error } = await api.DELETE("/api/rooms/{room_id}/instances/{instance_id}",
      { params: { path: { room_id: id, instance_id: instanceId } } });
    if (error) toast.error("Retrait impossible");
    else dropInstance(instanceId);
  };

  const changeMonitors = async (instanceId: number, body: { delta?: Record<string, number>; set?: Record<string, number> }) => {
    const { data } = await api.PATCH("/api/rooms/{room_id}/instances/{instance_id}",
      { params: { path: { room_id: id, instance_id: instanceId } }, body });
    if (data) putInstance(data);
    else toast.error("Modification impossible");
  };
  const applyDamage = async (instanceId: number, body: DamageInput) => {
    const { data } = await api.POST("/api/rooms/{room_id}/instances/{instance_id}/damage",
      { params: { path: { room_id: id, instance_id: instanceId } }, body });
    if (!data) {
      toast.error("Dégâts impossibles");
      return false;
    }
    putInstance(data.instance);
    const label = rules?.monitors[body.monitor]?.label.toLowerCase() ?? body.monitor;
    toast.success(`${data.instance.character.name} : ${data.inflicted} dégât${data.inflicted > 1 ? "s" : ""} (${label})`);
    return true;
  };
  // MJ : placer et grouper les personnages en jeu. La disposition est la même pour tous.
  const applyLayout = async (body: Layout) => {
    const { data } = await api.PUT("/api/rooms/{room_id}/instances/layout", { ...path(id), body });
    if (data) { setGroups(data.groups); setInstances(data.instances); }
    else { toast.error("Déplacement impossible"); loadInstances(); loadGroups(); }
  };
  const groupVisibility = (ids: number[], visibility: InstanceVisibility) =>
    ids.forEach((instanceId) => setVisibility(instanceId, visibility));
  const changeGodResource = async (instanceId: number, body: { god: string; name: string; delta: number }) => {
    const { data } = await api.PATCH("/api/rooms/{room_id}/instances/{instance_id}/god-resources",
      { params: { path: { room_id: id, instance_id: instanceId } }, body });
    if (data) putInstance(data);
    else toast.error("Modification impossible");
  };
  const switchAbility = async (instanceId: number, abilityId: string, active: boolean) => {
    const { data } = await api.PUT("/api/rooms/{room_id}/instances/{instance_id}/abilities/{ability_id}",
      { params: { path: { room_id: id, instance_id: instanceId, ability_id: abilityId } }, body: { active } });
    if (data) putInstance(data);
    else toast.error("Action impossible");
  };
  const resync = async (instanceId: number) => {
    const { data } = await api.POST("/api/rooms/{room_id}/instances/{instance_id}/resync",
      { params: { path: { room_id: id, instance_id: instanceId } } });
    if (data) { putInstance(data); toast.success(`${data.character.name} : max repris de la fiche`); }
    else toast.error("Resynchronisation impossible");
  };

  // Cartes : le MJ les ajoute, en montre une aux joueurs et ouvre les portes ; les pions se posent et se
  // déplacent (PJ par tout membre).
  const mapPath = (mapId: number) => ({ room_id: id, map_id: mapId });
  const addMap = async (file: File) => {
    const text = await file.text();
    const loading = toast.loading("Envoi de la carte…");
    const name = file.name.replace(/\.[^.]*$/, "").replace(/[_-]+/g, " ").trim().slice(0, 100) || "Carte";
    const { data, response } = await api.POST("/api/rooms/{room_id}/maps",
      { params: { path: { room_id: id }, query: { name } }, body: {} as never, bodySerializer: () => text });
    toast.dismiss(loading);
    if (data) {
      setMaps((list) => [...(list ?? []).filter((m) => m.id !== data.id), data]);
      setMapId(data.id);
      toast.success(data.active ? "Carte ajoutée et montrée aux joueurs : pose les pions"
        : "Carte ajoutée, pas encore montrée aux joueurs");
    } else toast.error(response.status === 413 ? "Fichier trop lourd (60 Mo au plus)"
      : "Fichier non reconnu : il faut un export « Universal VTT » (.dd2vtt)");
  };
  const showMap = async (mapId: number, active: boolean) => {
    const { data } = await api.PATCH("/api/rooms/{room_id}/maps/{map_id}", { params: { path: mapPath(mapId) }, body: { active } });
    if (data) setMaps(data);
    else toast.error("Action impossible");
  };
  const deleteMap = async (mapId: number) => {
    const { error } = await api.DELETE("/api/rooms/{room_id}/maps/{map_id}", { params: { path: mapPath(mapId) } });
    if (error) toast.error("Suppression impossible");
    // Ses étages restent, en cartes seules.
    else setMaps((list) => list?.filter((m) => m.id !== mapId).map((m) => (m.base_id === mapId ? { ...m, base_id: null } : m)));
  };
  const updateMap = async (mapId: number, body: MapUpdate) => {
    const { data, error } = await api.PATCH("/api/rooms/{room_id}/maps/{map_id}", { params: { path: mapPath(mapId) }, body });
    if (data) setMaps(data);
    else toast.error(typeof error?.detail === "string" ? error.detail : "Étage impossible");
  };
  const rotateMap = async (clockwise: boolean) => {
    if (!map) return;
    const { data } = await api.POST("/api/rooms/{room_id}/maps/{map_id}/rotate",
      { params: { path: mapPath(map.id) }, body: { clockwise } });
    if (!data) return void toast.error("Rotation impossible");
    setMap(data);
    setMaps((list) => list?.map((m) => (m.id === data.id ? { ...m, rotation: data.rotation } : m)));
  };
  const setHoles = async (holes: MapHole[]) => {
    if (!map) return;
    const { data } = await api.PUT("/api/rooms/{room_id}/maps/{map_id}/holes",
      { params: { path: mapPath(map.id) }, body: { holes } });
    if (data) setMap(data);
    else toast.error("Trou impossible");
  };
  const setVolumes = async (volumes: MapVolume[]) => {
    if (!map) return;
    const { data } = await api.PUT("/api/rooms/{room_id}/maps/{map_id}/volumes",
      { params: { path: mapPath(map.id) }, body: { volumes } });
    if (data) setMap(data);
    else toast.error("Volume impossible");
  };
  const moveToken = async (instanceId: number, x: number | null, y: number | null) => {
    if (!map) return;
    const mapId = map.id;
    const { data } = await api.PUT("/api/rooms/{room_id}/maps/{map_id}/tokens/{instance_id}",
      { params: { path: { ...mapPath(mapId), instance_id: instanceId } }, body: { x, y } });
    if (data) setMap((m) => m && m.id === mapId ? { ...m, tokens: data } : m);
    else toast.error("Déplacement impossible");
  };
  const sendPing = async (x: number, y: number) => {
    if (!map) return;
    const { error } = await api.POST("/api/rooms/{room_id}/maps/{map_id}/ping", { params: { path: mapPath(map.id) }, body: { x, y } });
    if (error) toast.error("Signal impossible");
  };
  const setDoor = async (doorId: number, closed: boolean) => {
    if (!map) return;
    const { data } = await api.PUT("/api/rooms/{room_id}/maps/{map_id}/doors/{door_id}",
      { params: { path: { ...mapPath(map.id), door_id: doorId } }, body: { closed } });
    if (data) setMap(data);
    else toast.error("Porte bloquée");
  };

  // Statuts (tags libres) des personnages en jeu. Les cachés n'arrivent qu'au MJ, filtrés par le serveur.
  const statusActions = (instanceId: number): StatusActions => {
    const p = { params: { path: { room_id: id, instance_id: instanceId } } };
    const done = (data: Instance | undefined, failure: string) => {
      if (data) putInstance(data);
      else toast.error(failure);
      return !!data;
    };
    const patch = async (statusId: string, body: { hidden?: boolean; color?: StatusColor }) => {
      done((await api.PATCH("/api/rooms/{room_id}/instances/{instance_id}/statuses/{status_id}",
        { params: { path: { ...p.params.path, status_id: statusId } }, body })).data, "Action impossible");
    };
    return {
      onAdd: async (label, hidden, color) =>
        done((await api.POST("/api/rooms/{room_id}/instances/{instance_id}/statuses",
          { ...p, body: { label, hidden, color } })).data, "Statut non ajouté"),
      onRemove: async (statusId) => {
        done((await api.DELETE("/api/rooms/{room_id}/instances/{instance_id}/statuses/{status_id}",
          { params: { path: { ...p.params.path, status_id: statusId } } })).data, "Statut non retiré");
      },
      onRecolor: (statusId, color) => patch(statusId, { color }),
      onToggleHidden: (statusId, hidden) => patch(statusId, { hidden }),
    };
  };
  // Statuts déjà utilisés dans la room (un par intitulé, avec sa couleur), proposés à la saisie.
  const statusSuggestions = [...new Map(instances.flatMap((i) => i.statuses ?? [])
    .map((s) => [s.label.toLocaleLowerCase(), { label: s.label, color: s.color ?? "neutre" }])).values()]
    .sort((a, b) => a.label.localeCompare(b.label));

  // Personnages qu'on vient de retirer soi-même : pas de « refusé par le MJ » si le signal arrive avant la réponse.
  const withdrawn = useRef(new Set<number>());

  // Propositions et décisions poussées par le serveur : on relit la room, et on signale ce qui nous concerne.
  const refreshCharacters = async () => {
    const { data } = await api.GET("/api/rooms/{room_id}", path(id));
    if (!data) return;
    const before = new Map((room?.characters ?? []).map((rc) => [rc.character.id, rc.status]));
    const after = new Map(data.characters.map((rc) => [rc.character.id, rc]));
    if (data.gm.id === user.id) {
      for (const rc of data.characters) {
        if (rc.status === "pending" && !before.has(rc.character.id)) {
          toast.info(`${rc.character.owner?.username} propose ${rc.character.name}`);
        }
      }
    } else {
      for (const [cid, status] of before) {
        const rc = room?.characters.find((r) => r.character.id === cid);
        if (status !== "pending" || rc?.character.owner?.id !== user.id) continue;
        if (after.get(cid)?.status === "accepted") toast.success(`${rc.character.name} est accepté par le MJ`);
        else if (!after.has(cid) && !withdrawn.current.has(cid)) toast.info(`${rc.character.name} n'a pas été retenu par le MJ`);
      }
    }
    setRoom(data);
  };

  useChannel(room ? `room:${id}` : null, (event) => {
    if (event.type === "room.presence") setOnline(event.online);
    if (event.type === "room.message") {
      addMessage(event.message);
      if (view !== "chat" && event.message.author?.id !== user.id) setUnread(true);
    }
    // Un PJ qui entre ou sort change aussi ce que voit le groupe sur la carte.
    if (event.type === "room.characters") { refreshCharacters(); loadInstances(); loadMap(); }
    if (event.type === "room.maps") loadMaps();
    if (event.type === "room.map" && event.id === mapId) loadMap();
    if (event.type === "room.map" && event.id !== mapId) {
      // Relu en entier (pions compris) : ses derniers pions reçus ne tiennent plus (porte, trou...).
      setFloorTokens(({ [event.id]: _, ...rest }) => rest);
      setFloorsVersion((v) => v + 1);
    }
    if (event.type === "room.tokens") {
      setMap((m) => m && m.id === event.map_id ? { ...m, tokens: event.tokens } : m);
      setFloorTokens((all) => ({ ...all, [event.map_id]: event.tokens }));
    }
    if (event.type === "room.ping" && event.map_id === mapId) {
      const key = ++pingKey.current;
      setPings((list) => [...list.slice(-9), { key, mapId: event.map_id, x: event.x, y: event.y, fromGM: event.user_id === room?.gm.id }]);
      window.setTimeout(() => setPings((list) => list.filter((p) => p.key !== key)), 2600);
    }
    if (event.type === "room.instance") {
      putInstance(event.instance);
      // Un monstre qui apparaît pour un joueur dans un groupe qu'il ne voyait pas encore : relire les groupes.
      const gid = event.instance.group_id;
      if (gid != null && !groups.some((g) => g.id === gid)) loadGroups();
    }
    if (event.type === "room.instance.removed") dropInstance(event.id);
    if (event.type === "room.instances.layout") { loadInstances(); loadGroups(); }
  }, (code) => {
    if (code === WS_FORBIDDEN) { toast.info("Tu n'as plus accès à cette room"); onGone(); }
  });

  const loadOlder = async () => {
    const { data } = await api.GET("/api/rooms/{room_id}/messages", {
      params: { path: { room_id: id }, query: { before: messages[0]?.id, limit: HISTORY_PAGE } },
    });
    if (!data) return;
    setMessages((prev) => [...data, ...prev]);
    setHasOlder(data.length === HISTORY_PAGE);
  };

  /** Appelle une route qui renvoie la room à jour ; en cas d'échec, affiche le message du backend. */
  const act = async (call: Promise<{ data?: Room; error?: unknown }>, failure: string) => {
    const { data, error } = await call;
    if (data) setRoom(data);
    else {
      const detail = (error as { detail?: unknown } | undefined)?.detail;
      toast.error(typeof detail === "string" ? detail : failure);
    }
    return !!data;
  };

  if (missing) return <p className="text-muted-foreground">Room introuvable.</p>;
  if (!room) return <div className="grid gap-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-96" /></div>;

  // Refuser ou retirer un personnage de la room ; un PJ sort du jeu avec (son état en jeu est effacé).
  const removeCharacter = (character_id: number) => {
    withdrawn.current.add(character_id);
    act(api.DELETE("/api/rooms/{room_id}/characters/{character_id}",
      { params: { path: { room_id: id, character_id } } }), "Action impossible");
  };

  const removeMember = async (memberId: number) => {
    const { error } = await api.DELETE("/api/rooms/{room_id}/members/{user_id}",
      { params: { path: { room_id: id, user_id: memberId } } });
    if (error) return toast.error("Action impossible");
    if (memberId === user.id) onGone();
    else load();
  };

  const deleteRoom = async () => {
    const { error } = await api.DELETE("/api/rooms/{room_id}", path(id));
    if (error) toast.error("Suppression impossible");
    else { toast.success(`${room.name} supprimée`); onGone(); }
  };

  const rename = async () => {
    if (renaming?.trim() && await act(api.PATCH("/api/rooms/{room_id}", { ...path(id), body: { name: renaming.trim() } }),
      "Renommage impossible")) setRenaming(null);
  };

  const pendingCount = room.characters.filter((rc) => rc.status === "pending").length;
  // Monstres que le MJ peut mettre en jeu : les siens, et ceux des joueurs acceptés dans la room.
  const monsterChoices = [...new Map([
    ...mine.filter((c) => c.kind === "monstre").map((c) => ({ id: c.id, name: c.name, species: c.species, owner: c.owner })),
    ...room.characters.filter((rc) => rc.status === "accepted" && rc.character.kind === "monstre").map((rc) => rc.character),
  ].map((c) => [c.id, c])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const inPlayCount = (cid: number) => instances.filter((i) => i.character.id === cid).length;
  // Fiche lisible : tout pour le MJ ; pour un joueur, pas les monstres du MJ qui ne sont pas dans la room.
  const canReadSheet = (i: Instance) =>
    isGM || i.character.kind !== "monstre" || room.characters.some((rc) => rc.character.id === i.character.id);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
          <Button variant="ghost" size="icon" aria-label="Retour" onClick={onBack}><ArrowLeft /></Button>
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold break-words">
              {room.name}
            </h1>
            <p className="text-sm text-muted-foreground">{isGM ? "Tu es le MJ de cette room." : `MJ : ${room.gm.username}`}</p>
          </div>
          {/* Actions rares ou définitives : rangées, loin de celles qui servent en jeu. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="max-sm:ml-auto" aria-label="Options de la room" title="Options de la room"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {isGM ? <>
                <DropdownMenuItem onSelect={() => setRenaming(room.name)}><Pencil />Renommer</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirm("delete")}><Trash2 />Supprimer la room</DropdownMenuItem>
              </> : (
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirm("leave")}><LogOut />Quitter la room</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Button variant="outline" onClick={() => setCharactersOpen(true)}>
            <Users data-icon="inline-start" />Personnages
            {isGM && pendingCount > 0 && <Badge title="Propositions à valider">{pendingCount}</Badge>}
          </Button>
          {isGM && (
            <Button variant="outline" onClick={() => setMonstersOpen(true)}><Skull data-icon="inline-start" />
              <span className="sm:hidden">Monstre</span><span className="max-sm:hidden">Ajouter un monstre</span></Button>
          )}
          {isGM && room.invite_code && (
            <InvitePopover room={room} onUpdate={act}
              onAdd={(username) => act(api.POST("/api/rooms/{room_id}/members", { ...path(id), body: { username } }),
                "Aucun compte avec cet identifiant")} />
          )}
        </div>
      </div>

      {/* La carte prend toute la largeur de la page (`main` est le conteneur), et celle du chat s'il est masqué. */}
      <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-6", !wideMap && "lg:grid-cols-[minmax(0,1fr)_360px]",
        view === "carte" && "mx-[calc(50%-50cqw+1rem)]")}>
        <Tabs value={view} onValueChange={(v) => openTab(v as typeof view)} className="gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <TabsList>
              <TabsTrigger value="plaquettes">En jeu</TabsTrigger>
              <TabsTrigger value="carte">Carte</TabsTrigger>
              <TabsTrigger value="chat" className="lg:hidden">
                Chat{unread && <span className="size-2 rounded-full bg-primary" role="status" aria-label="nouveau message" />}
              </TabsTrigger>
            </TabsList>
            {/* Sur la ligne des onglets : la carte tient dans l'écran avec ses outils. */}
            {view === "carte" && isGM && !!maps?.length && mapId !== null && (
              <MapPicker maps={maps} mapId={mapId} onPick={setMapId} onShow={(active) => showMap(mapId, active)}
                onDelete={() => setDeletingMap(true)} onUpdate={updateMap} onRotate={rotateMap} />
            )}
            <span className="flex-1" />
            {view === "plaquettes" && isGM && instances.length > 0 && (
              <Button variant="ghost" size="sm" title="Les cartes s'y rangent en les glissant par leur poignée"
                onClick={() => applyLayout(newGroupLayout(instances, groups))}>
                <FolderPlus data-icon="inline-start" />Nouveau groupe
              </Button>
            )}
            {view === "carte" && isGM && !!maps?.length && <MapUploadButton onUpload={addMap} />}
            {view === "carte" && (
              <Button variant="ghost" size="sm" className="max-lg:hidden" aria-pressed={wideMap} onClick={() => setHideChat((h) => !h)}
                title={wideMap ? "Afficher les membres et le chat à côté de la carte" : "Laisser toute la largeur à la carte"}>
                {wideMap ? <PanelRightOpen data-icon="inline-start" /> : <PanelRightClose data-icon="inline-start" />}
                {wideMap ? "Afficher le chat" : "Masquer le chat"}
              </Button>
            )}
          </div>
          <TabsContent value="carte" className="flex flex-col gap-3">
            {map === undefined ? (
              <Skeleton className="h-96" />
            ) : map === null ? (
              <Card className="items-center gap-4 py-10 text-center">
                <CardDescription className="max-w-sm">
                  {isGM ? "Pas encore de carte. Dans Dungeon Alchemist, exporte la carte au format « Universal VTT » (.dd2vtt) et envoie le fichier ici."
                    : "Le MJ ne montre pas de carte pour l'instant."}
                </CardDescription>
                {isGM && <MapUploadButton onUpload={addMap} />}
              </Card>
            ) : (
              <MapView key={`${map.id}.${map.rotation}`} roomId={id} map={map} instances={instances} isGM={isGM} onMove={moveToken}
                onDoor={setDoor} canMove={(i) => isGM || i.character.kind === "pj"}
                pings={pings.filter((p) => p.mapId === map.id)} onPing={sendPing} userId={user.id} defs={rules?.monitors}
                onVolumes={isGM ? setVolumes : undefined} onHoles={isGM ? setHoles : undefined} floors={floors} onPickFloor={setMapId}
                floorTokens={floorTokens} floorsVersion={floorsVersion} />
            )}
          </TabsContent>
          <TabsContent value="plaquettes" className="flex flex-col gap-3">
          {!rules ? (
            <Skeleton className="h-48" />
          ) : instances.length === 0 && groups.length === 0 ? (
            <Card className="items-center py-10 text-center">
              <CardDescription className="max-w-sm">
                Aucun personnage en jeu. Un PJ y entre dès que le MJ l'accepte (bouton « Personnages ») ;
                le MJ y met ses monstres avec « Ajouter un monstre ».
              </CardDescription>
            </Card>
          ) : (
            <RoomBoard instances={instances} groups={groups} isGM={isGM} onLayout={applyLayout}
              onGroupVisibility={groupVisibility}
              card={(i) => ({
                defs: rules.monitors, rules, canEdit: isGM || i.character.kind === "pj",
                isGM, statusSuggestions, statusActions: statusActions(i.id),
                onDelta: (m, d) => changeMonitors(i.id, { delta: { [m]: d } }),
                onSet: (m, v) => changeMonitors(i.id, { set: { [m]: v } }),
                onDamage: (input) => applyDamage(i.id, input),
                onGodResource: (god, name, delta) => changeGodResource(i.id, { god, name, delta }),
                onAbility: isGM ? (abilityId, active) => switchAbility(i.id, abilityId, active) : undefined,
                onResync: () => resync(i.id), onSheet: canReadSheet(i) ? () => setSheetId(i.character.id) : undefined,
                onVisibility: isGM && i.character.kind !== "pj" ? (v) => setVisibility(i.id, v) : undefined,
                onRemove: !isGM ? undefined
                  : i.character.kind === "pj" ? () => setRemovingPc(i.character) : () => removeInstance(i.id),
              })} />
          )}
          </TabsContent>
        </Tabs>

        {/* Membres au-dessus du chat, collés en haut de l'écran sur grand écran. */}
        <aside className={cn("flex flex-col gap-4 lg:sticky lg:top-20 lg:h-[calc(100svh-7rem)]", wideMap && "lg:hidden",
          view !== "chat" && "max-lg:hidden")}>
          <MembersCard room={room} online={online} isGM={isGM} currentUser={user} onRemove={setExcluding} />
          <ChatCard roomId={id} messages={messages} hasOlder={hasOlder} currentUser={user}
            onOlder={loadOlder} onSent={addMessage} open={view === "chat"} />
        </aside>
      </div>

      <Dialog open={charactersOpen} onOpenChange={setCharactersOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Personnages de la room</DialogTitle>
            <DialogDescription>
              {isGM ? "Les joueurs proposent leurs personnages, tu les acceptes ou les refuses."
                : "Propose tes personnages (PJ, animaux de compagnie...) au MJ. Tout le monde voit les fiches acceptées."}
            </DialogDescription>
          </DialogHeader>
          <CharactersList room={room} isGM={isGM} currentUser={user} mine={mine} onSheet={setSheetId}
            onSubmit={(character_id) => act(api.POST("/api/rooms/{room_id}/characters", { ...path(id), body: { character_id } }),
              "Proposition impossible")}
            onAccept={(character_id) => act(api.POST("/api/rooms/{room_id}/characters/{character_id}/accept",
              { params: { path: { room_id: id, character_id } } }), "Action impossible")}
            onRemove={removeCharacter} />
        </DialogContent>
      </Dialog>

      <Dialog open={monstersOpen} onOpenChange={setMonstersOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Ajouter un monstre</DialogTitle>
            <DialogDescription>
              Tes monstres et ceux des joueurs acceptés dans la room. Chaque clic ajoute un exemplaire, caché aux joueurs :
              tu le montres ou le révèles depuis sa plaquette.
            </DialogDescription>
          </DialogHeader>
          {monsterChoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun monstre : crée-en un depuis la liste « Monstres ».</p>
          ) : (
            <ul className="flex max-h-[60svh] flex-col gap-1 overflow-y-auto">
              {monsterChoices.map((m) => (
                <li key={m.id} className="flex items-center gap-2 rounded-lg border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{m.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[m.species, m.owner && m.owner.id !== user.id ? `à ${m.owner.username}` : null].filter(Boolean).join(" · ") || "—"}
                    </p>
                  </div>
                  {inPlayCount(m.id) > 0 && <Badge variant="secondary">{inPlayCount(m.id)} en jeu</Badge>}
                  <Button size="sm" onClick={() => addMonster(m.id)}><Plus data-icon="inline-start" />Ajouter</Button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={sheetId !== null} onOpenChange={(open) => !open && setSheetId(null)}>
        <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-5xl">
          <DialogTitle className="sr-only">Fiche du personnage</DialogTitle>
          {sheetId !== null && <CharacterSheet key={sheetId} id={sheetId} embedded />}
        </DialogContent>
      </Dialog>

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm === "delete" ? `Supprimer ${room.name} ?` : `Quitter ${room.name} ?`}</DialogTitle>
            <DialogDescription>
              {confirm === "delete"
                ? "Le chat est effacé. Les personnages ne sont pas supprimés, ils sortent juste de la room."
                : "Tes personnages sortent de la room. Tu pourras revenir avec le code d'invitation."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Annuler</Button></DialogClose>
            <Button variant="destructive" onClick={() => (confirm === "delete" ? deleteRoom() : removeMember(user.id))}>
              {confirm === "delete" ? "Supprimer" : "Quitter"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={excluding !== null} onOpenChange={(open) => !open && setExcluding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Exclure {excluding?.username} de la room ?</DialogTitle>
            <DialogDescription>
              Ses personnages sortent de la room avec leur état en jeu. Le code d'invitation actuel permet de
              revenir : change-le dans « Inviter » pour l'empêcher.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Annuler</Button></DialogClose>
            <Button variant="destructive" onClick={() => { if (excluding) removeMember(excluding.id); setExcluding(null); }}>
              Exclure
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={removingPc !== null} onOpenChange={(open) => !open && setRemovingPc(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Retirer {removingPc?.name} de la room ?</DialogTitle>
            <DialogDescription>
              Il sort du jeu : son état en jeu (dégâts, statuts) est effacé. Sa fiche est conservée,
              et {removingPc?.owner?.username ?? "son joueur"} pourra le proposer de nouveau.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Annuler</Button></DialogClose>
            <Button variant="destructive" onClick={() => { if (removingPc) removeCharacter(removingPc.id); setRemovingPc(null); }}>
              Retirer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deletingMap} onOpenChange={setDeletingMap}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Supprimer la carte {map?.name} ?</DialogTitle>
            <DialogDescription>
              Ses pions et l'état de ses portes sont perdus. Pour la retrouver, il faudra renvoyer le fichier.
              {maps?.find((m) => m.id === mapId)?.active && " Les joueurs n'auront plus de carte."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Annuler</Button></DialogClose>
            <Button variant="destructive" onClick={() => { if (mapId !== null) deleteMap(mapId); setDeletingMap(false); }}>
              Supprimer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Renommer la room</DialogTitle></DialogHeader>
          <Input value={renaming ?? ""} maxLength={100} onChange={(e) => setRenaming(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && rename()} />
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Annuler</Button></DialogClose>
            <Button onClick={rename} disabled={!renaming?.trim()}>Renommer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type Act = (call: Promise<{ data?: Room; error?: unknown }>, failure: string) => Promise<boolean>;

/** MJ : code et lien d'invitation, nouveau code, ajout direct d'un joueur par identifiant. */
function InvitePopover({ room, onUpdate, onAdd }: { room: Room; onUpdate: Act; onAdd: (username: string) => Promise<boolean> }) {
  const code = room.invite_code!;
  const [username, setUsername] = useState("");
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(`${what} copié`); }
    catch { toast.error("Copie impossible"); }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await onAdd(username.trim())) { toast.success(`${username.trim()} ajouté`); setUsername(""); }
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline"><UserPlus data-icon="inline-start" />Inviter</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <PopoverHeader>
          <PopoverTitle>Invitation</PopoverTitle>
          <PopoverDescription>Donne ce code ou ce lien aux joueurs.</PopoverDescription>
        </PopoverHeader>
        <code className="block rounded-md border bg-muted px-3 py-1.5 text-center font-mono text-lg tracking-widest">
          {formatInviteCode(code)}
        </code>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => copy(formatInviteCode(code), "Code")}><Copy data-icon="inline-start" />Code</Button>
          <Button variant="outline" size="sm" onClick={() => copy(inviteLink(code), "Lien")}><Copy data-icon="inline-start" />Lien</Button>
          <Button variant="ghost" size="sm" title="L'ancien code ne marchera plus" onClick={() => onUpdate(
            api.POST("/api/rooms/{room_id}/invite-code", path(room.id)), "Impossible de changer le code")}>
            <RefreshCw data-icon="inline-start" />Nouveau code
          </Button>
        </div>
        {isLocalOnly() && (
          <p className="text-xs text-muted-foreground">
            App ouverte avec <code>{location.host}</code> : le lien ne marchera que sur cette machine. Ouvre l'app avec
            l'adresse réseau de la machine (ex. <code>http://192.168.x.x:{location.port || 80}</code>) avant de le copier.
          </p>
        )}
        <Separator />
        <form className="flex flex-col gap-2" onSubmit={add}>
          <span className="text-sm font-medium">Ajouter directement</span>
          <div className="flex gap-2">
            <Input placeholder="Identifiant du joueur" value={username} onChange={(e) => setUsername(e.target.value)} />
            <Button type="submit" variant="outline" disabled={!username.trim()}>Ajouter</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function OnlineDot({ on }: { on: boolean }) {
  return <span className={cn("size-2 shrink-0 rounded-full", on ? "bg-emerald-500" : "bg-muted-foreground/30")}
    title={on ? "En ligne" : "Hors ligne"} />;
}

/** Membres, connectés en premier. */
function MembersCard({ room, online, isGM, currentUser, onRemove }: {
  room: Room; online: number[]; isGM: boolean; currentUser: UserPublic; onRemove: (user: UserPublic) => void;
}) {
  const people = [{ user: room.gm, gm: true }, ...room.members.map((m) => ({ user: m.user, gm: false }))]
    .sort((a, b) => Number(online.includes(b.user.id)) - Number(online.includes(a.user.id)));
  return (
    <Card size="sm" className="shrink-0">
      <CardHeader>
        <CardTitle className="font-heading text-base">Membres</CardTitle>
        <CardDescription>{online.length} en ligne sur {people.length}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {people.map(({ user, gm }) => {
            const on = online.includes(user.id);
            return (
              <li key={user.id} className="group flex min-h-7 items-center gap-2 text-sm">
                <OnlineDot on={on} />
                <span className={cn(!on && "text-muted-foreground", user.id === currentUser.id && "font-medium")}>
                  {user.username}
                </span>
                {gm && <Badge variant="secondary"><Crown />MJ</Badge>}
                {isGM && !gm && (
                  <Button variant="ghost" size="icon-sm" className="ml-auto opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                    aria-label={`Exclure ${user.username}`} title="Exclure" onClick={() => onRemove(user)}><UserX /></Button>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function CharactersList({ room, isGM, currentUser, mine, onSheet, onSubmit, onAccept, onRemove }: {
  room: Room; isGM: boolean; currentUser: UserPublic; mine: Character[]; onSheet: (id: number) => void;
  onSubmit: (id: number) => Promise<boolean>; onAccept: (id: number) => void; onRemove: (id: number) => void;
}) {
  const [choice, setChoice] = useState("");
  const inRoom = new Set(room.characters.map((rc) => rc.character.id));
  const available = mine.filter((c) => !inRoom.has(c.id));
  const accepted = room.characters.filter((rc) => rc.status === "accepted");
  const pending = room.characters.filter((rc) => rc.status === "pending");

  const row = (rc: RoomCharacter) => {
    const c = rc.character;
    const own = c.owner?.id === currentUser.id;
    return (
      <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
        <button className="font-medium hover:underline" onClick={() => onSheet(c.id)}>{c.name}</button>
        <Badge variant="outline">{KIND_LABELS[c.kind]}</Badge>
        {c.species && <span className="capitalize text-muted-foreground">{c.species}</span>}
        <span className="text-muted-foreground">· {own ? "à toi" : c.owner?.username}</span>
        <span className="ml-auto flex gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Fiche" title="Fiche" onClick={() => onSheet(c.id)}><FileText /></Button>
          {isGM && rc.status === "pending" && (
            <Button variant="ghost" size="icon-sm" aria-label="Accepter" title="Accepter" onClick={() => onAccept(c.id)}><Check /></Button>
          )}
          {(isGM || own) && (
            <Button variant="ghost" size="icon-sm" title={rc.status === "pending" && isGM && !own ? "Refuser" : "Retirer de la room"}
              aria-label="Retirer" onClick={() => onRemove(c.id)}><X /></Button>
          )}
        </span>
      </li>
    );
  };

  return (
    <div className="flex max-h-[60svh] flex-col gap-4 overflow-y-auto">
      {pending.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {isGM ? "Propositions à valider" : "En attente du MJ"}
          </h3>
          <ul className="flex flex-col gap-2">{pending.map(row)}</ul>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dans la room</h3>
        {accepted.length === 0
          ? <p className="text-sm text-muted-foreground">Aucun personnage pour l'instant.</p>
          : <ul className="flex flex-col gap-2">{accepted.map(row)}</ul>}
      </div>
      {available.length > 0 && (
        <div className="flex gap-2">
          <Select value={choice} onValueChange={setChoice}>
            <SelectTrigger className="flex-1"><SelectValue placeholder="Choisir un de mes personnages" /></SelectTrigger>
            <SelectContent>
              {available.map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>{c.name} ({KIND_LABELS[c.kind ?? "pj"]})</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" disabled={!choice}
            onClick={async () => { if (await onSubmit(Number(choice))) setChoice(""); }}>
            {isGM ? "Ajouter" : "Proposer"}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Chat de table (servira aussi de journal de la partie). */
function ChatCard({ roomId, messages, hasOlder, currentUser, onOlder, onSent, open }: {
  roomId: number; messages: ChatMessage[]; hasOlder: boolean; currentUser: UserPublic;
  onOlder: () => void; onSent: (m: ChatMessage) => void;
  /** Petit écran : l'onglet du chat est ouvert (caché, il ne peut pas défiler). */
  open: boolean;
}) {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lastId = messages.at(-1)?.id;
  // Défile en bas de la zone du chat à chaque nouveau message (pas quand on charge les plus anciens),
  // sans faire défiler la page.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, open]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setSending(true);
    const { data } = await api.POST("/api/rooms/{room_id}/messages", { ...path(roomId), body: { body } });
    setSending(false);
    if (data) { onSent(data); setBody(""); }
    else toast.error("Message non envoyé");
  };

  return (
    <Card size="sm" className="flex h-[60svh] min-h-72 flex-col lg:h-auto lg:min-h-0 lg:flex-1">
      <CardHeader>
        <CardTitle className="font-heading text-base">Chat</CardTitle>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto pr-1">
          {hasOlder && (
            <Button variant="ghost" size="sm" className="mb-2 w-full" onClick={onOlder}>Messages plus anciens</Button>
          )}
          {messages.length === 0 && <p className="text-sm text-muted-foreground">Aucun message.</p>}
          <ul className="flex flex-col gap-2">
            {messages.map((m) => (
              <li key={m.id} className="text-sm">
                <span className={cn("font-medium", m.author?.id === currentUser.id && "text-primary")}>
                  {m.author?.username ?? "compte supprimé"}
                </span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {new Date(m.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                </span>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </li>
            ))}
          </ul>
        </div>
        <form className="flex gap-2" onSubmit={send}>
          <Input placeholder="Message" value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" size="icon" aria-label="Envoyer" disabled={sending || !body.trim()}><Send /></Button>
        </form>
      </CardContent>
    </Card>
  );
}
