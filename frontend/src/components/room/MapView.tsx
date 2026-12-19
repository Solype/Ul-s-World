import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Box, Boxes, ChevronsDown, ChevronsUp, CircleHelp, Eye, EyeOff, Grid3x3,
  Layers, LocateFixed, Map as MapIcon, MapPin, Maximize, Maximize2, Minimize, RotateCcw, RotateCw, Ruler, Settings2,
  Square, SquareArrowDown, SquareDashed, Trash2, Upload, X, ZoomIn, ZoomOut,
} from "lucide-react";
import {
  lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ComponentProps, type MouseEvent, type PointerEvent,
} from "react";
import { api, type CharacterKind, type Instance, type MapHole, type MapSummary, type MapToken, type MapUpdate,
  type MapVolume, type MonitorDef, type RoomMap } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { clipToRect, insidePolygon, visibilityPolygon, type Point, type Segment } from "@/lib/vision";
import { RING_COLORS } from "./InstanceCard";
import type { Camera3D, Measure3D, Token3D } from "./MapScene3D"; // type seul : Three.js reste dans le morceau chargé à la demande
import { COLORS as STATUS_COLORS } from "./StatusTags";

/** Signal éphémère sur la carte (`room.ping`) : qui l'a lancé dit sa couleur. */
export type MapPingMark = { key: number; x: number; y: number; fromGM: boolean };

type Props = {
  roomId: number;
  map: RoomMap;
  instances: Instance[];
  isGM: boolean;
  /** Le MJ déplace tout le monde ; un membre, les PJ. */
  canMove: (i: Instance) => boolean;
  /** `null` : retirer le pion de la carte. */
  onMove: (instanceId: number, x: number | null, y: number | null) => Promise<void>;
  onDoor: (doorId: number, closed: boolean) => void;
  /** Pings reçus pour cette carte, encore affichés. */
  pings?: MapPingMark[];
  /** Montrer un endroit de la carte aux autres. */
  onPing?: (x: number, y: number) => void;
  /** Compte connecté : « mon perso » centre la carte sur ses pions. */
  userId?: number;
  /** Définitions des moniteurs (GET /api/rules) : intitulés et ordre des anneaux autour des pions. */
  defs?: Record<string, MonitorDef>;
  /** MJ : remplacer les volumes dessinés sur la carte. Absent : pas d'outil « Volume ». */
  onVolumes?: (volumes: MapVolume[]) => void;
  /** MJ : remplacer les trous dessinés dans la carte. Absent : pas d'outil « Trou ». */
  onHoles?: (holes: MapHole[]) => void;
  /** Le bâtiment de la carte (elle comprise) : les autres étages sont empilés, translucides, dans la vue 3D ; celui
   * du dessous se voit par les trous, en 2D aussi. */
  floors?: MapSummary[];
  /** Derniers pions reçus (`room.tokens`) des cartes, par id : ceux des autres étages, tenus à jour. */
  floorTokens?: Record<number, MapToken[]>;
  /** Change quand un autre étage change (porte, trou...) : on le relit. */
  floorsVersion?: number;
  /** Vue 3D éclatée : ouvrir l'étage touché. */
  onPickFloor?: (id: number) => void;
};

const COLORS: Record<CharacterKind, string> = { pj: "#2563eb", pnj: "#d97706", monstre: "#dc2626" };
// Zones déjà vues : gardées par carte dans le navigateur, pour survivre à un rechargement.
const EXPLORED_MAX = 300;
// « Cases » en 2D : les couleurs du plan de la vue 3D (pas importées : Three.js viendrait avec).
const PLAN_FLOOR = "#fafaf9", PLAN_GRID = "#a8a29e", PLAN_WALL = "#292524";
const CELL_MIN = 4, CELL_MAX = 240; // pixels par case
const CLICK_SLOP = 6; // pixels : au-delà, on fait glisser la carte, ce n'est plus un clic
const LONG_PRESS_MS = 550; // appui long au doigt : ping
const TOUCH_CELL = 34; // pixels par case au moins, à l'ouverture sur écran tactile : un pion se prend au doigt
const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
/** Centre de la case qui contient v. */
const snap = (v: number, size: number) => Math.min(Math.max(Math.floor(v) + 0.5, 0.5), Math.max(size - 0.5, 0.5));
const svgPoints = (p: Point[]) => p.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
const parsePoints = (s: string) => s.split(" ").map((p) => p.split(",").map(Number) as Point);
const tokenLabel = (i: Instance) => `${i.character.name.slice(0, 2)}${i.number ?? ""}`;
const fullName = (i: Instance) => `${i.character.name}${i.number ? ` ${i.number}` : ""}`;
const clampCell = (c: number) => Math.min(Math.max(c, CELL_MIN), CELL_MAX);
/** Les quatre côtés d'un volume : ils bloquent la vue comme des murs (comme `app/vision.py`). */
const volumeEdges = ({ x, y, w, h }: MapVolume): Segment[] =>
  [[x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]];
/** Ce qui bloque la vue sur une carte : murs, portes fermées, volumes (comme `blocking_segments` du serveur). */
const blocking = (m: RoomMap): Segment[] => [...m.walls as Segment[],
  ...m.doors.filter((d) => d.closed).map((d) => [...d.a, ...d.b] as Segment), ...(m.volumes ?? []).flatMap(volumeEdges)];
const NO_POLYGONS: Point[][] = [];
const decimal = (v: number) => v.toFixed(1).replace(".", ",").replace(",0", "");
/** Règle : cases traversées à plat (une diagonale compte pour une case), écart de hauteur s'il y en a un, et la
 * distance à vol d'oiseau. */
const measureText = (dx: number, dz: number, dy: number) => {
  const flat = Math.max(dx, dz);
  return [`${flat} case${flat > 1 ? "s" : ""}`, dy ? `${dy > 0 ? "↑" : "↓"} ${decimal(Math.abs(dy))} de haut` : "",
    `${decimal(Math.hypot(dx, dz, dy))} en ligne droite`].filter(Boolean).join(" · ");
};
/** L'image téléversée n'est jamais tournée : on la dessine tournée de `rotation` (quarts de tour horaires) dans une
 * carte de W × H cases (déjà tournée), comme `_rotate_quarter` du serveur a tourné tout le reste. */
const imageTransform = (rotation: number, W: number, H: number) =>
  ({ 90: `translate(${W} 0) rotate(90)`, 180: `translate(${W} ${H}) rotate(180)`, 270: `translate(0 ${H}) rotate(270)` })[rotation];
/** Hauteur d'une carte dans son bâtiment, en cases : la base est au niveau 0. */
export const floorLevel = (m: { base_id?: number | null; elevation?: number }) => (m.base_id ? m.elevation ?? 0 : 0);
/** Anneaux des moniteurs autour d'un pion (en cases) : le premier juste hors du pion, les suivants vers l'extérieur. */
const RING_R = 0.5, RING_STEP = 0.08, RING_STROKE = 0.06;
const MAX_DOTS = 6; // pastilles de statut au-dessus d'un pion ; le détail est dans l'info-bulle
/** Arc de 270° de rayon r centré sur le pion, ouvert en bas (comme le jeton de la plaquette). */
const arcPath = (r: number) => {
  const d = r * Math.SQRT1_2;
  return `M ${-d} ${d} A ${r} ${r} 0 1 1 ${d} ${d}`;
};
type Gauge = { key: string; label: string; current: number; max: number };
/** Moniteurs et statuts montrés sur le pion. `secret` (MJ en vue des joueurs) : ce que le serveur leur enverrait. */
const tokenInfo = (i: Instance, defs: Record<string, MonitorDef> | undefined, secret: boolean) => {
  const shown = !secret || i.character.kind === "pj" || i.visibility === "revele";
  const keys = shown ? Object.keys(defs ?? i.monitors).filter((k) => k in i.monitors) : [];
  const gauges: Gauge[] = keys.map((k) => ({ key: k, label: defs?.[k]?.label ?? k, ...i.monitors[k] }));
  const statuses = (i.statuses ?? []).filter((s) => !secret || !s.hidden);
  return {
    rings: gauges.filter((g) => g.key !== "mana"),
    mana: gauges.find((g) => g.key === "mana"),
    statuses,
    broken: gauges.some((g) => g.key !== "mana" && g.max > 0 && g.current === 0),
    lines: [
      gauges.map((g) => `${g.label} ${g.current}/${g.max}`).join(" · "),
      statuses.map((s) => s.label).join(" · "),
    ].filter(Boolean),
  };
};

// Three.js (~150 Ko gzip) n'est chargé qu'à la première bascule en 3D.
const MapScene3D = lazy(() => import("./MapScene3D"));
const VIEW_KEY = "newmannheim.map-view";
const GRID_KEY = "newmannheim.map-grid";
const IMAGE_KEY = "newmannheim.map-image";
const EXPLODED_KEY = "newmannheim.map-exploded";
const SPREAD_KEY = "newmannheim.map-spread";
/** Vue éclatée : écart entre étages, en multiple de leur vraie hauteur. */
const SPREAD = { min: 1, max: 8, initial: 2.2 };
const exploredKey = (roomId: number, mapId: number) => `newmannheim.explored.${roomId}.${mapId}`;
const load = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const save = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* navigation privée ou stockage plein : non retenu */ }
};
const loadExplored = (key: string): string[] => {
  try {
    const v = JSON.parse(load(key) ?? "[]");
    return Array.isArray(v) ? v.filter((p) => typeof p === "string") : [];
  } catch { return []; }
};

type Gesture =
  | { kind: "pan"; id: number; x: number; y: number; left: number; top: number; moved: boolean }
  | { kind: "pinch"; dist: number; mid: { x: number; y: number } }
  | { kind: "measure"; id: number }
  | { kind: "volume"; id: number };

/**
 * Carte de la room : image, grille, portes, pions. Brouillard pour les joueurs (et le MJ en « vue des joueurs ») :
 * ce que voient l'ensemble des PJ posés, le reste noir, le déjà vu assombri (retenu par le navigateur). Les pions
 * hors de vue n'arrivent pas aux joueurs (filtrés par le serveur). On glisse un pion pour le déplacer, ou on le
 * choisit sous la carte puis on touche une case. On glisse le fond pour faire défiler, molette ou pincer pour
 * zoomer ; double-clic ou appui long pour montrer un endroit aux autres ; la règle mesure en cases.
 */
export default function MapView({
  roomId, map, instances, isGM, canMove, onMove, onDoor, pings = [], onPing, userId, defs, onVolumes, onHoles, floors,
  onPickFloor, floorTokens, floorsVersion,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const maskId = useId(), gridId = useId(), holesId = useId(), belowMaskId = useId();
  const [cell, setCell] = useState(0); // pixels par case
  const cellRef = useRef(0);
  cellRef.current = cell;
  const [playerView, setPlayerView] = useState(false);
  const [placing, setPlacing] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ id: number; x: number; y: number } | null>(null);
  // Le déjà-vu est en coordonnées de la carte : une carte tournée a le sien (et retrouve l'ancien si on la remet).
  const storeKey = exploredKey(roomId, map.id) + (map.rotation ? `.${map.rotation}` : "");
  const [explored, setExplored] = useState<string[]>(() => loadExplored(storeKey));
  const [view, setView] = useState<"2d" | "3d">(() => load(VIEW_KEY) === "3d" ? "3d" : "2d");
  const [grid, setGrid] = useState(() => load(GRID_KEY) === "1");
  const [measuring, setMeasuring] = useState(false);
  const [pinging, setPinging] = useState(false); // bouton « Ping » : le prochain endroit touché est montré aux autres
  const [ruler, setRuler] = useState<{ a: Point; b: Point } | null>(null);
  // Outils « Volume » et « Trou » (MJ) : glisser de case en case trace un bloc de `volumeHeight` cases, ou un trou ;
  // toucher un bloc (un trou) l'efface.
  const [drawing, setDrawing] = useState<"volume" | "hole" | null>(null);
  const [volumeHeight, setVolumeHeight] = useState(1);
  const [sketch, setSketch] = useState<{ a: Point; b: Point } | null>(null);
  const toggleView = () => setView((v) => { const next = v === "3d" ? "2d" : "3d"; save(VIEW_KEY, next); return next; });
  const toggleGrid = () => setGrid((g) => { save(GRID_KEY, g ? "0" : "1"); return !g; });
  const [full, setFull] = useState(false); // plein écran (dans la page : l'app Android n'a pas l'API Fullscreen)
  // Image ou cases seules (2D et 3D), étages éclatés (3D) ; retenus par le navigateur (on change d'étage = nouvelle vue).
  const camera = useRef<Camera3D | null>(null);
  const [showImage, setShowImage] = useState(() => load(IMAGE_KEY) !== "0");
  const toggleImage = () => setShowImage((s) => { save(IMAGE_KEY, s ? "0" : "1"); return !s; });
  const [exploded, setExploded] = useState(() => load(EXPLODED_KEY) === "1");
  const toggleExploded = () => setExploded((s) => { save(EXPLODED_KEY, s ? "0" : "1"); return !s; });
  const [spread, setSpread] = useState(() => {
    const v = Number(load(SPREAD_KEY));
    return v >= SPREAD.min && v <= SPREAD.max ? v : SPREAD.initial;
  });
  const changeSpread = (v: number) => { save(SPREAD_KEY, String(v)); setSpread(v); };
  const [measure3d, setMeasure3d] = useState<Measure3D | null>(null);
  // Clavier, en 3D : R recentre, T regarde de dessus, + et - zooment (pas pendant une saisie).
  useEffect(() => {
    if (view !== "3d") return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || el.closest("input, textarea, select, [contenteditable=true]")) return;
      const key = e.key.toLowerCase();
      if (key === "r") camera.current?.recenter();
      else if (key === "t") camera.current?.top();
      else if (key === "+") camera.current?.zoom(1.25);
      else if (key === "-") camera.current?.zoom(1 / 1.25);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [view]);
  const [info, setInfo] = useState<number | null>(null); // pion touché : son nom s'affiche (pas d'infobulle au doigt)
  const touch = useMemo(coarse, []);

  // Plein écran : la page ne défile plus derrière, et le bouton retour d'Android (historique) le referme.
  useEffect(() => {
    if (!full) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    history.pushState({ mapFull: true }, "");
    const back = () => setFull(false);
    window.addEventListener("popstate", back);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("popstate", back);
      if (history.state?.mapFull) history.back();
    };
  }, [full]);

  // Toute la largeur à l'ouverture et au retour de la 3D (le parent recrée la vue à chaque autre carte : `key`).
  // Au doigt sur un petit écran, toute la largeur rendrait les pions minuscules : on zoome sur son perso.
  const center = useRef<Point | null>(null);
  const [framed, setFramed] = useState(0); // recadrer même si le zoom ne change pas
  /** Zoom `next`, ce point de la carte au milieu de la vue. */
  const frame = (next: number, at: Point) => {
    center.current = at;
    setCell(clampCell(next));
    setFramed((n) => n + 1);
  };
  useLayoutEffect(() => {
    if (!box.current) return;
    const width = box.current.clientWidth / map.width;
    if (touch && width < TOUCH_CELL) {
      const t = focusTokens()[0];
      frame(TOUCH_CELL, t ? [t.x, t.y] : [map.width / 2, map.height / 2]);
    } else frame(width, [map.width / 2, 0]);
  }, [map.width, view]); // seulement à l'ouverture : pas à chaque pion qui bouge

  // Zoom autour d'un point : le point de la carte sous `from` se retrouve sous `to` (pixels écran).
  const anchor = useRef<{ mx: number; my: number; ox: number; oy: number } | null>(null);
  const zoomAt = useCallback((factor: number, from: { x: number; y: number }, to = from) => {
    const r = svg.current?.getBoundingClientRect(), c = cellRef.current;
    if (!r || !c) return;
    const next = clampCell(c * factor);
    // Plusieurs crans avant le prochain rendu : le point de la carte est celui du premier, à l'échelle affichée.
    const shown = r.width / map.width;
    anchor.current = { mx: (from.x - r.left) / shown, my: (from.y - r.top) / shown, ox: to.x, oy: to.y };
    cellRef.current = next;
    setCell(next);
  }, [map.width]);
  /** Faire défiler pour que ce point de la carte arrive là (pixels écran). La carte a une marge : on mesure où elle est. */
  const scrollMap = (mx: number, my: number, x: number, y: number, behavior: ScrollBehavior = "instant") => {
    const r = svg.current!.getBoundingClientRect();
    box.current!.scrollBy({ left: r.left + mx * cell - x, top: r.top + my * cell - y, behavior });
  };
  const middle = () => {
    const r = box.current!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  useLayoutEffect(() => {
    const a = anchor.current, c = center.current;
    if (!box.current || !cell) return; // pas au tout premier rendu : la carte n'a pas encore sa taille
    center.current = anchor.current = null;
    if (c) { const m = middle(); scrollMap(c[0], c[1], m.x, m.y); }
    else if (a) scrollMap(a.mx, a.my, a.ox, a.oy);
  }, [cell, framed]);
  const zoomCenter = (factor: number) => {
    if (view === "3d") camera.current?.zoom(factor);
    else if (box.current) zoomAt(factor, middle());
  };
  const fit = () => {
    const b = box.current;
    if (!b) return;
    frame(Math.min(b.clientWidth / map.width, b.clientHeight / map.height), [map.width / 2, map.height / 2]);
  };

  // Molette (et pincer d'un pavé tactile, qui arrive en molette + Ctrl) : zoom sous le pointeur. Écouteur natif
  // non passif : React n'en pose que des passifs, qui ne peuvent pas empêcher la page de défiler.
  useEffect(() => {
    const b = box.current;
    if (!b || view !== "2d") return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
      zoomAt(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), { x: e.clientX, y: e.clientY });
    };
    b.addEventListener("wheel", wheel, { passive: false });
    return () => b.removeEventListener("wheel", wheel);
  }, [view, zoomAt]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setPlacing(null);
      setRuler(null);
      setMeasuring(false);
      setPinging(false);
      setDrawing(null);
      setSketch(null);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const byId = useMemo(() => new Map(instances.map((i) => [i.id, i])), [instances]);
  const placed = map.tokens.filter((t) => byId.has(t.instance_id));
  /** Pions sur lesquels centrer : ceux de mes PJ (le MJ : tous les PJ), à défaut tous les PJ posés. */
  const focusTokens = () => {
    const pcs = placed.filter((t) => byId.get(t.instance_id)!.character.kind === "pj");
    const mine = isGM ? [] : pcs.filter((t) => byId.get(t.instance_id)!.character.owner?.id === userId);
    return mine.length ? mine : pcs;
  };
  const locateTurn = useRef(0);
  const locate = () => {
    const list = focusTokens();
    if (!list.length) return;
    const t = list[locateTurn.current++ % list.length];
    if (view === "3d") camera.current?.focus(t.x, t.y);
    else if (box.current) { const m = middle(); scrollMap(t.x, t.y, m.x, m.y, "smooth"); }
    setInfo(t.instance_id);
  };
  useEffect(() => {
    if (info === null) return;
    const timer = window.setTimeout(() => setInfo(null), 2500);
    return () => window.clearTimeout(timer);
  }, [info]);
  const fog = !isGM || playerView;
  const secret = isGM && playerView;
  const walls = useMemo(() => blocking(map), [map.walls, map.doors, map.volumes]);

  // Autres étages du bâtiment : en 2D, on voit celui du dessous par les trous ; en 3D, ils s'empilent. Relus quand un
  // étage tourne ou change (`floorsVersion` : portes, trous...). Leurs pions suivent les `room.tokens` (`floorTokens`).
  const otherFloors = (floors ?? []).filter((f) => f.id !== map.id).map((f) => `${f.id}:${f.rotation}`).join(",");
  const [floorMaps, setFloorMaps] = useState<RoomMap[]>([]);
  useEffect(() => {
    if (!otherFloors) return setFloorMaps([]);
    let alive = true;
    Promise.all(otherFloors.split(",").map((key) => api.GET("/api/rooms/{room_id}/maps/{map_id}",
      { params: { path: { room_id: roomId, map_id: Number(key.split(":")[0]) } } }).then(({ data }) => data)))
      .then((list) => { if (alive) setFloorMaps(list.filter((m): m is RoomMap => !!m)); });
    return () => { alive = false; };
  }, [otherFloors, roomId, floorsVersion]);
  const tokensOf = (m: RoomMap) => (m.id === map.id ? placed : (floorTokens?.[m.id] ?? m.tokens).filter((t) => byId.has(t.instance_id)));
  // Hauteur et décalage dans le bâtiment : lus dans la liste des cartes (`floors`), tenue à jour quand le MJ les change.
  const placement = (m: MapSummary) => {
    const s = floors?.find((f) => f.id === m.id) ?? m;
    return { level: floorLevel(s), x: s.base_id ? s.offset_x ?? 0 : 0, z: s.base_id ? s.offset_y ?? 0 : 0 };
  };
  const here = placement(map);
  const layerKey = (floors ?? []).map((f) => `${f.id}:${floorLevel(f)}:${f.offset_x}:${f.offset_y}`).join(",");
  // Où sont les PJ, étage par étage (sans le pion qu'on glisse) : la vision n'est recalculée que s'ils bougent.
  const pcsKey = [map, ...floorMaps].map((m) => `${m.id}=${tokensOf(m)
    .filter((t) => byId.get(t.instance_id)!.character.kind === "pj").map((t) => `${t.x},${t.y}`).join(";")}`).join("|");
  /** Ce que voient les PJ sur chaque étage, en coordonnées de cet étage : depuis cet étage, et d'en haut, à la
   * verticale, par les trous de chaque étage entre les deux (comme `map_tokens` du serveur). */
  const seenByFloor = useMemo(() => {
    if (!fog) return new Map<number, Point[][]>();
    const pcs = new Map(pcsKey.split("|").map((s) => {
      const [id, list] = s.split("=");
      return [Number(id), list ? list.split(";").map((p) => p.split(",").map(Number) as Point) : []];
    }));
    const building = [map, ...floorMaps].map((m) => ({ id: m.id, ...placement(m), holes: m.holes ?? [],
      own: pcs.get(m.id)!.map(([x, y]) => visibilityPolygon(x, y, m.id === map.id ? walls : blocking(m), m.width, m.height)) }));
    return new Map(building.map((t) => [t.id, [...t.own, ...building.filter((u) => u.level > t.level).flatMap((u) => {
      let pieces = u.own;
      for (const f of building.filter((f) => f.level > t.level && f.level <= u.level)) {
        pieces = pieces.flatMap((p) => f.holes.map((h) => clipToRect(p, { ...h, x: h.x + f.x - u.x, y: h.y + f.z - u.z })))
          .filter((p) => p.length);
      }
      return pieces.map((p) => p.map(([x, y]) => [x + u.x - t.x, y + u.z - t.z] as Point));
    })]]));
  }, [fog, pcsKey, walls, floorMaps, layerKey, map.holes]);
  const seen = seenByFloor.get(map.id) ?? NO_POLYGONS;
  useEffect(() => {
    if (!seen.length) return;
    setExplored((prev) => {
      const next = [...new Set([...prev, ...seen.map(svgPoints)])].slice(-EXPLORED_MAX);
      if (next.length !== prev.length || next.some((p, n) => p !== prev[n])) save(storeKey, JSON.stringify(next));
      return next;
    });
  }, [seen, storeKey]);
  const forgetExplored = () => {
    setExplored([]);
    try { localStorage.removeItem(storeKey); } catch { /* rien à oublier */ }
  };

  const tokens = placed
    .map((t) => (drag?.id === t.instance_id ? { ...t, x: drag.x, y: drag.y } : t))
    // Vue des joueurs du MJ : comme le serveur pour eux, sans les cachés ni ce qu'aucun PJ ne voit.
    .filter((t) => {
      const i = byId.get(t.instance_id)!;
      return !(isGM && playerView) || i.character.kind === "pj"
        || (i.visibility !== "cache" && seen.some((p) => insidePolygon([t.x, t.y], p)));
    });

  const toMap = (e: { clientX: number; clientY: number }) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return { x: p.x, y: p.y };
  };
  const grab = (e: PointerEvent, t: MapToken) => {
    if (measuring || drawing || pinging || !canMove(byId.get(t.instance_id)!)) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id: t.instance_id, x: t.x, y: t.y });
  };
  const drop = async () => {
    if (!drag) return;
    const before = map.tokens.find((t) => t.instance_id === drag.id);
    const x = snap(drag.x, map.width), y = snap(drag.y, map.height);
    if (before && (before.x !== x || before.y !== y)) await onMove(drag.id, x, y);
    setDrag(null);
  };

  // Gestes sur le fond de la carte : glisser = défiler, deux doigts = zoom, appui long = ping, règle = mesurer.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);
  const swallowClick = useRef(false); // le clic qui suit un glisser ou un ping ne pose rien
  const pressTimer = useRef(0);
  const cancelPress = () => { window.clearTimeout(pressTimer.current); pressTimer.current = 0; };
  const ping = (p: { x: number; y: number }) => {
    if (!onPing || p.x < 0 || p.y < 0 || p.x > map.width || p.y > map.height) return;
    setPinging(false);
    onPing(+p.x.toFixed(2), +p.y.toFixed(2));
  };
  const midpoint = () => {
    const [a, b] = [...pointers.current.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  const pointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    cancelPress();
    if (pointers.current.size === 2) {
      // Deuxième doigt : on zoome, la règle ou le glisser en cours s'arrêtent.
      if (gesture.current?.kind === "measure") setRuler(null);
      if (gesture.current?.kind === "volume") setSketch(null);
      gesture.current = { kind: "pinch", ...midpoint() };
      swallowClick.current = true;
      return;
    }
    if (pointers.current.size > 2) return;
    if (measuring) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = toMap(e), a: Point = [snap(p.x, map.width), snap(p.y, map.height)];
      setRuler({ a, b: a });
      gesture.current = { kind: "measure", id: e.pointerId };
      return;
    }
    if (drawing) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const c = cellAt(toMap(e));
      setSketch({ a: c, b: c });
      gesture.current = { kind: "volume", id: e.pointerId };
      return;
    }
    const b = box.current!;
    gesture.current = { kind: "pan", id: e.pointerId, x: e.clientX, y: e.clientY, left: b.scrollLeft, top: b.scrollTop, moved: false };
    if (e.pointerType !== "mouse" && onPing && placing === null) {
      const at = toMap(e);
      pressTimer.current = window.setTimeout(() => {
        pressTimer.current = 0;
        swallowClick.current = true;
        navigator.vibrate?.(25); // sans effet si l'appareil (ou l'app) ne le permet pas
        ping(at);
      }, LONG_PRESS_MS);
    }
  };
  const pointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (drag) return setDrag({ ...drag, ...toMap(e) });
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (g?.kind === "pinch" && pointers.current.size === 2) {
      const { dist, mid } = midpoint();
      zoomAt(dist / g.dist, g.mid, mid);
      gesture.current = { kind: "pinch", dist, mid };
    } else if (g?.kind === "measure" && g.id === e.pointerId) {
      const p = toMap(e);
      setRuler((r) => r && { a: r.a, b: [snap(p.x, map.width), snap(p.y, map.height)] });
    } else if (g?.kind === "volume" && g.id === e.pointerId) {
      const c = cellAt(toMap(e));
      setSketch((s) => s && { a: s.a, b: c });
    } else if (g?.kind === "pan" && g.id === e.pointerId) {
      const dx = e.clientX - g.x, dy = e.clientY - g.y;
      if (!g.moved && Math.hypot(dx, dy) > CLICK_SLOP) {
        g.moved = true;
        swallowClick.current = true;
        cancelPress();
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      if (g.moved) {
        box.current!.scrollLeft = g.left - dx;
        box.current!.scrollTop = g.top - dy;
      }
    }
  };
  const pointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (drag) return void drop();
    pointers.current.delete(e.pointerId);
    cancelPress();
    if (gesture.current?.kind === "volume" && gesture.current.id === e.pointerId) finishVolume();
    // Un doigt reste après un pincement : il ne défile pas (sa position de départ n'a plus de sens).
    if (gesture.current?.kind !== "pinch" || pointers.current.size === 0) gesture.current = null;
  };
  /** Case (coin haut-gauche) sous un point de la carte. */
  const cellAt = (p: { x: number; y: number }): Point => [
    Math.min(Math.max(Math.floor(p.x), 0), Math.ceil(map.width) - 1),
    Math.min(Math.max(Math.floor(p.y), 0), Math.ceil(map.height) - 1),
  ];
  /** Fin du tracé : un bloc (un trou) qui couvre les cases de départ et d'arrivée. Une seule case touchée dans un bloc
   * (un trou) : on l'efface. */
  const finishVolume = () => {
    const s = sketch;
    setSketch(null);
    const save = drawing === "hole" ? onHoles : onVolumes;
    if (!s || !save) return;
    const shapes: MapHole[] = (drawing === "hole" ? map.holes : map.volumes) ?? [];
    const [[ax, ay], [bx, by]] = [s.a, s.b];
    if (ax === bx && ay === by) {
      const hit = shapes.findIndex((v) => ax + 0.5 > v.x && ax + 0.5 < v.x + v.w && ay + 0.5 > v.y && ay + 0.5 < v.y + v.h);
      if (hit >= 0) return save(shapes.filter((_, n) => n !== hit) as MapVolume[]);
    }
    const x = Math.min(ax, bx), y = Math.min(ay, by);
    const shape = { x, y, w: Math.min(Math.max(ax, bx) + 1, map.width) - x, h: Math.min(Math.max(ay, by) + 1, map.height) - y };
    save([...shapes, drawing === "hole" ? shape : { ...shape, height: volumeHeight }] as MapVolume[]);
  };

  const pointerCancel = (e: PointerEvent<SVGSVGElement>) => {
    setSketch(null);
    setDrag(null);
    pointers.current.delete(e.pointerId);
    cancelPress();
    gesture.current = null;
  };

  const click = async (e: MouseEvent) => {
    if (swallowClick.current) { swallowClick.current = false; return; }
    if (pinging) return ping(toMap(e));
    if (placing === null) return;
    const id = placing, p = toMap(e);
    setPlacing(null);
    await onMove(id, snap(p.x, map.width), snap(p.y, map.height));
  };

  const W = map.width, H = map.height, rotation = map.rotation ?? 0;
  const movable = instances.filter(canMove);
  const placingName = placing !== null && byId.has(placing) ? fullName(byId.get(placing)!) : null;
  const px = cell ? 1 / cell : 0.02; // un pixel écran, en cases : traits et textes de taille constante

  // Vue 3D : mêmes pions (déjà filtrés), même brouillard ; recalculés seulement quand ils changent.
  const tokenKey = tokens.map((t) => `${t.instance_id}:${t.x}:${t.y}`).join(";");
  const token3d = (t: MapToken): Token3D => {
    const i = byId.get(t.instance_id)!;
    const s = tokenInfo(i, defs, secret);
    return { id: t.instance_id, x: t.x, y: t.y, color: COLORS[i.character.kind],
      label: s.broken ? `☠ ${tokenLabel(i)}` : tokenLabel(i), hidden: i.visibility === "cache", movable: canMove(i),
      // Barres de vie : les moniteurs de condition, puis le mana (rouge s'il est négatif).
      bars: [...s.rings, ...(s.mana ? [s.mana] : [])].filter((g) => g.max > 0).map((g) => ({
        color: g.key === "mana" ? (g.current < 0 ? "#ef4444" : "#38bdf8") : RING_COLORS[g.key]?.hex ?? "#a1a1aa",
        ratio: Math.min(1, Math.abs(g.current) / g.max),
      })),
      dots: s.statuses.slice(0, MAX_DOTS).map((st) => ({ color: STATUS_COLORS[st.color ?? "neutre"].hex, hidden: !!st.hidden })),
      // La date d'envoi dans l'URL : un nouveau modèle change d'adresse (le serveur le laisse en cache).
      model: i.character.token_model_at
        ? `/api/characters/${i.character.id}/token-model?v=${encodeURIComponent(i.character.token_model_at)}` : undefined };
  };
  // `tokens` est un nouveau tableau à chaque rendu : la clé dit s'il a vraiment changé ; byId change avec les
  // instances : moniteurs et statuts à jour.
  const tokens3d = useMemo(() => tokens.map(token3d), [tokenKey, byId, defs, secret]);
  const volumes3d = useMemo(() => map.volumes ?? [], [map.volumes]);
  /** Pions d'un autre étage montrés : le serveur filtre déjà pour les joueurs ; le MJ en vue des joueurs, comme lui. */
  const shownOn = (m: RoomMap) => tokensOf(m).filter((t) => {
    const i = byId.get(t.instance_id)!;
    return !secret || i.character.kind === "pj"
      || (i.visibility !== "cache" && (seenByFloor.get(m.id) ?? []).some((p) => insidePolygon([t.x, t.y], p)));
  });
  const exploredOf = (m: RoomMap) => loadExplored(exploredKey(roomId, m.id) + (m.rotation ? `.${m.rotation}` : ""))
    .map(parsePoints);
  const floorTokensKey = floorMaps.map((m) => `${m.id}:${tokensOf(m).map((t) => `${t.instance_id},${t.x},${t.y}`).join(";")}`).join("|");
  const layers3d = useMemo(() => floorMaps.map((m) => {
    const at = placement(m);
    return { id: m.id, y: at.level - here.level, x: at.x - here.x, z: at.z - here.z, width: m.width, height: m.height,
      rotation: m.rotation ?? 0, holes: m.holes ?? [], imageUrl: `/api/rooms/${roomId}/maps/${m.id}/image`,
      walls: m.walls as Segment[], volumes: m.volumes ?? [], tokens: shownOn(m).map(token3d),
      fog: fog ? { seen: seenByFloor.get(m.id) ?? [], explored: exploredOf(m) } : null };
  // pas `map` : il change à chaque pion déplacé ; `layerKey` dit si un étage a bougé, `floorTokensKey` si ses pions ont bougé
  }), [floorMaps, fog, layerKey, roomId, seenByFloor, floorTokensKey, byId, defs, secret]);
  // L'étage juste en dessous : en 2D, on le voit par les trous, décalé comme dans le bâtiment.
  const below = floorMaps.filter((m) => placement(m).level < here.level)
    .sort((a, b) => placement(b).level - placement(a).level)[0];
  const belowExplored = useMemo(() => (below && fog
    ? loadExplored(exploredKey(roomId, below.id) + (below.rotation ? `.${below.rotation}` : "")) : []),
  [below?.id, below?.rotation, fog, roomId]);
  const belowAt = below && { ...placement(below), seen: seenByFloor.get(below.id) ?? NO_POLYGONS, tokens: shownOn(below) };
  const holes3d = useMemo(() => map.holes ?? [], [map.holes]);
  const fog3d = useMemo(() => fog ? { seen, explored: explored.map(parsePoints) } : null, [fog, seen, explored]);
  const walls3d = useMemo(() => map.walls as Segment[], [map.walls]);
  const drop3d = async (id: number, x3: number, y3: number) => {
    const before = map.tokens.find((t) => t.instance_id === id);
    const x = snap(x3, W), y = snap(y3, H);
    if (before && (before.x !== x || before.y !== y)) await onMove(id, x, y);
  };
  const ground3d = async (x3: number, y3: number) => {
    if (pinging) return ping({ x: x3, y: y3 });
    if (placing === null) return;
    const id = placing;
    setPlacing(null);
    await onMove(id, snap(x3, W), snap(y3, H));
  };

  const rulerText = ruler && measureText(Math.abs(ruler.b[0] - ruler.a[0]), Math.abs(ruler.b[1] - ruler.a[1]), 0);
  const measure3dText = measure3d && measureText(measure3d.dx, measure3d.dz, measure3d.dy);
  const dragCell = drag && { x: Math.floor(Math.min(Math.max(drag.x, 0), W - 0.01)), y: Math.floor(Math.min(Math.max(drag.y, 0), H - 0.01)) };
  const infoToken = info !== null ? tokens.find((t) => t.instance_id === info) : undefined;
  const infoLines = infoToken && (() => {
    const i = byId.get(infoToken.instance_id)!;
    return [`${fullName(i)}${i.visibility === "cache" ? " (caché)" : ""}`, ...tokenInfo(i, defs, secret).lines];
  })();
  /** Un seul mode à la fois : poser, mesurer, montrer ou dessiner. */
  const stopModes = () => {
    setPlacing(null); setMeasuring(false); setPinging(false); setRuler(null); setMeasure3d(null); setDrawing(null); setSketch(null);
  };
  const draw = (kind: "volume" | "hole") => { const on = drawing !== kind; stopModes(); if (on) setDrawing(kind); };
  const hint = placingName ? `Touche une case pour poser ${placingName}`
    : pinging ? "Touche l'endroit à montrer aux autres"
    : measuring && view === "3d" ? measure3dText ?? "Glisse d'un point à un autre : sol, haut d'un volume, autre étage"
    : measuring ? "Glisse d'une case à une autre pour mesurer"
    : drawing && view === "2d" ? `Glisse pour dessiner ${drawing === "hole" ? "un trou" : "un volume"} · touche-le pour l'effacer`
    : null;
  // Étages du bâtiment, du plus haut au plus bas, comme les boutons d'un ascenseur.
  const floorList = floors && floors.length > 1 ? [...floors].sort((a, b) => floorLevel(b) - floorLevel(a)) : [];
  const help = view === "3d"
    ? [touch ? "Un doigt : tourner · deux doigts : déplacer · pincer : zoomer" : "Clic gauche : tourner · clic droit : déplacer · molette : zoomer",
      ...(touch ? [] : ["R : revoir toute la carte · T : vue de dessus · + et - : zoomer"]),
      ...(floorList.length ? ["Éclaté : écarter les étages avec le curseur, toucher un étage pour l'ouvrir"] : [])]
    : [touch ? "Glisser : défiler · pincer : zoomer" : "Glisser le fond : défiler · molette : zoomer"];
  help.push("Glisser un pion pour le déplacer, le toucher pour ses infos");
  if (onPing) help.push(`Ping (ou ${touch ? "appui long" : "double-clic"}) : montrer un endroit aux autres`);
  /** Le sol d'une carte : son image, ou seulement ses cases et ses murs. */
  const ground = (m: RoomMap) => {
    const r = m.rotation ?? 0;
    return showImage ? (
      <image href={`/api/rooms/${roomId}/maps/${m.id}/image`} preserveAspectRatio="none"
        width={r % 180 ? m.height : m.width} height={r % 180 ? m.width : m.height} transform={imageTransform(r, m.width, m.height)} />
    ) : (
      <>
        <rect width={m.width} height={m.height} fill={PLAN_FLOOR} />
        <rect width={m.width} height={m.height} fill={`url(#${gridId})`} />
        <path d={m.walls.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join("")} fill="none" stroke={PLAN_WALL}
          strokeWidth={0.14} strokeLinecap="round" />
      </>
    );
  };

  return (
    <div className={cn("flex flex-col gap-2",
      full && "fixed inset-0 z-50 bg-background p-2 pt-[max(env(safe-area-inset-top),0.5rem)] pb-[max(env(safe-area-inset-bottom),0.5rem)]")}>
      {/* La carte et, posées dessus, ses commandes : la vue en haut à gauche, l'affichage en haut à droite, le zoom à
          droite, les étages à gauche, les outils en bas. */}
      <div className={cn("relative overflow-hidden rounded-xl border bg-neutral-950", full ? "min-h-0 flex-1" : "h-[75svh] lg:h-[calc(100svh-14rem)] lg:min-h-96")}>
      {view === "3d" ? (
        <Suspense fallback={<div className="absolute inset-0 flex items-center justify-center text-sm text-neutral-400">
          Chargement de la 3D…</div>}>
          <MapScene3D imageUrl={`/api/rooms/${roomId}/maps/${map.id}/image`} width={W} height={H} rotation={rotation}
            holes={holes3d} walls={walls3d}
            doors={map.doors} lights={map.lights} volumes={volumes3d} layers={layers3d} tokens={tokens3d} fog={fog3d}
            placing={placing !== null || pinging}
            onDoor={isGM ? onDoor : undefined} onGround={ground3d} onDrop={drop3d}
            cameraRef={camera} showImage={showImage} exploded={exploded} spread={spread} measuring={measuring} onMeasure={setMeasure3d}
            pings={pings} onPing={onPing ? (x, y) => ping({ x, y }) : undefined} onToken={setInfo} onPickFloor={onPickFloor} />
        </Suspense>
      ) : (
      <div ref={box} className="absolute inset-0 overflow-auto overscroll-contain">
        {/* Une marge autour de la carte : ses bords se dégagent des panneaux posés dessus. */}
        <div className="flex min-h-full w-max min-w-full items-center justify-center p-16">
        <svg ref={svg} width={W * cell} height={H * cell} viewBox={`0 0 ${W} ${H}`}
          className={cn("block shrink-0 touch-none select-none [-webkit-touch-callout:none]",
            placing !== null || measuring || drawing || pinging ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing")}
          onClick={click} onDoubleClick={(e) => { if (placing === null && !measuring && !drawing) ping(toMap(e)); }}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerCancel}
          onContextMenu={(e) => e.preventDefault()}>
          <pattern id={gridId} width={1} height={1} patternUnits="userSpaceOnUse">
            <path d="M 1 0 L 0 0 0 1" fill="none" stroke={showImage ? "rgba(255,255,255,0.35)" : PLAN_GRID} strokeWidth={px * (showImage ? 1 : 2)} />
          </pattern>
          {ground(map)}
          {grid && showImage && <rect width={W} height={H} fill={`url(#${gridId})`} pointerEvents="none" />}
          {/* L'étage du dessous, vu par les trous : son image, son brouillard (ce que les PJ y voient, d'en bas ou d'en
              haut), ses pions ; un voile dit qu'il est plus bas. shortcut: un seul étage, pas celui d'encore en dessous. */}
          {below && belowAt && (map.holes ?? []).length > 0 && (
            <g clipPath={`url(#${holesId})`} pointerEvents="none">
              <clipPath id={holesId}>
                {(map.holes ?? []).map((r, n) => <rect key={n} x={r.x} y={r.y} width={r.w} height={r.h} />)}
              </clipPath>
              <rect width={W} height={H} fill="#0a0a0a" />
              <g transform={`translate(${belowAt.x - here.x} ${belowAt.z - here.z})`}>
                {ground(below)}
                {fog && (
                  <>
                    <mask id={belowMaskId}>
                      <rect width={below.width} height={below.height} fill="white" />
                      <g opacity={0.45}>{belowExplored.map((p) => <polygon key={p} points={p} fill="black" />)}</g>
                      {belowAt.seen.map((p, n) => <polygon key={n} points={svgPoints(p)} fill="black" />)}
                    </mask>
                    <rect width={below.width} height={below.height} fill="black" mask={`url(#${belowMaskId})`} />
                  </>
                )}
                {belowAt.tokens.map((t) => {
                  const i = byId.get(t.instance_id)!;
                  return (
                    <g key={t.instance_id} transform={`translate(${t.x} ${t.y})`} opacity={i.visibility === "cache" ? 0.5 : 1}>
                      <circle r={0.36} fill={COLORS[i.character.kind]} stroke="white" strokeWidth={0.05} />
                      <text fontSize={0.26} textAnchor="middle" dominantBaseline="central" fill="white">{tokenLabel(i)}</text>
                    </g>
                  );
                })}
              </g>
              <rect width={W} height={H} fill="black" opacity={0.3} />
            </g>
          )}
          {map.doors.map((d) => (
            <g key={d.id} className={cn(isGM && !measuring && !pinging && "cursor-pointer")}
              onClick={isGM && !measuring && !pinging ? (e) => { e.stopPropagation(); if (!swallowClick.current) onDoor(d.id, !d.closed); swallowClick.current = false; } : undefined}>
              <title>{`Porte ${d.closed ? "fermée" : "ouverte"}${isGM ? " : clic pour l'ouvrir ou la fermer" : ""}`}</title>
              {/* Zone de clic plus large au doigt. */}
              <line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} stroke="transparent" strokeWidth={touch ? 1 : 0.6} />
              <line x1={d.a[0]} y1={d.a[1]} x2={d.b[0]} y2={d.b[1]} strokeLinecap="round" strokeWidth={0.18}
                stroke={d.closed ? "#b45309" : "#22c55e"} strokeDasharray={d.closed ? undefined : "0.2 0.15"} />
            </g>
          ))}
          {/* Volumes : sous le brouillard, comme le reste du plan. */}
          {(map.volumes ?? []).map((v, n) => (
            <g key={n} pointerEvents="none">
              <rect x={v.x} y={v.y} width={v.w} height={v.h} fill="rgba(148,163,184,0.4)" stroke="#e2e8f0" strokeWidth={px * 2} />
              <text x={v.x + v.w / 2} y={v.y + v.h / 2} fontSize={px * 13} fontWeight={700} textAnchor="middle"
                dominantBaseline="central" fill="white" stroke="black" strokeWidth={px * 3} paintOrder="stroke">
                ↑{String(v.height).replace(".", ",")}</text>
            </g>
          ))}
          {/* Trous : bord en tirets ; l'étage du dessous s'y voit, sinon assombris (le plan reste lisible). */}
          {(map.holes ?? []).map((r, n) => (
            <rect key={n} x={r.x} y={r.y} width={r.w} height={r.h} pointerEvents="none" fill={below ? "none" : "rgba(0,0,0,0.45)"}
              stroke="#a78bfa" strokeWidth={px * 2} strokeDasharray={`${px * 6} ${px * 4}`} />
          ))}
          {sketch && (
            <rect x={Math.min(sketch.a[0], sketch.b[0])} y={Math.min(sketch.a[1], sketch.b[1])}
              width={Math.abs(sketch.a[0] - sketch.b[0]) + 1} height={Math.abs(sketch.a[1] - sketch.b[1]) + 1}
              fill="rgba(250,204,21,0.25)" stroke="#facc15" strokeWidth={px * 2} strokeDasharray={`${px * 6} ${px * 4}`}
              pointerEvents="none" />
          )}
          {fog && (
            <>
              <mask id={maskId}>
                <rect width={W} height={H} fill="white" />
                <g opacity={0.45}>{explored.map((p) => <polygon key={p} points={p} fill="black" />)}</g>
                {seen.map((p, n) => <polygon key={n} points={svgPoints(p)} fill="black" />)}
                {/* Dans les trous, l'étage du dessous a son propre brouillard. */}
                {below && (map.holes ?? []).map((r, n) => <rect key={n} x={r.x} y={r.y} width={r.w} height={r.h} fill="black" />)}
              </mask>
              <rect width={W} height={H} fill="black" mask={`url(#${maskId})`} pointerEvents="none" />
            </>
          )}
          {/* Pendant un glisser, la case d'arrivée : le doigt cache le pion. */}
          {dragCell && <rect x={dragCell.x} y={dragCell.y} width={1} height={1} fill="rgba(250,204,21,0.25)" stroke="#facc15"
            strokeWidth={px * 2} pointerEvents="none" />}
          {tokens.map((t) => {
            const i = byId.get(t.instance_id)!;
            const movableToken = canMove(i) && !measuring && !drawing && !pinging;
            const lifted = touch && drag?.id === t.instance_id; // au doigt, le pion glissé passe au-dessus du doigt
            const s = tokenInfo(i, defs, secret);
            const ringsTop = RING_R + Math.max(s.rings.length - 1, 0) * RING_STEP + RING_STROKE;
            const dots = s.statuses.slice(0, MAX_DOTS);
            return (
              <g key={t.instance_id} transform={`translate(${t.x} ${t.y - (lifted ? 0.9 : 0)})${lifted ? " scale(1.3)" : ""}`}
                opacity={i.visibility === "cache" ? 0.5 : 1}
                className={cn(movableToken && "cursor-grab")} onPointerDown={(e) => grab(e, t)}
                onClick={() => setInfo(t.instance_id)}>
                <title>{[`${fullName(i)}${i.visibility === "cache" ? " (caché aux joueurs)" : ""}`, ...s.lines].join("\n")}</title>
                {touch && <circle r={0.5} fill="transparent" />}
                {/* Moniteurs de condition : un anneau chacun, rempli des points qui restent. */}
                {s.rings.map((g, n) => {
                  const path = arcPath(RING_R + n * RING_STEP);
                  return (
                    <g key={g.key} pointerEvents="none" fill="none" strokeLinecap="round">
                      <path d={path} stroke="black" strokeOpacity={0.6} strokeWidth={RING_STROKE + 0.02} />
                      {g.max > 0 && g.current > 0 && (
                        <path d={path} strokeWidth={RING_STROKE} pathLength={g.max}
                          strokeDasharray={`${Math.min(g.current, g.max)} ${g.max + 1}`}
                          className={RING_COLORS[g.key]?.stroke ?? "stroke-primary"} />
                      )}
                    </g>
                  );
                })}
                <circle r={0.42} fill={COLORS[i.character.kind]} strokeWidth={0.06}
                  stroke={drag?.id === t.instance_id ? "#facc15" : s.broken ? "#ef4444" : "white"} />
                <text fontSize={s.broken ? 0.4 : 0.3} textAnchor="middle" dominantBaseline="central" fill="white" pointerEvents="none">
                  {s.broken ? "☠" : tokenLabel(i)}</text>
                {/* Mana : barre dans l'ouverture des anneaux, rouge si négatif. */}
                {s.mana && s.mana.max > 0 && (
                  <g pointerEvents="none">
                    <rect x={-0.3} y={0.47} width={0.6} height={0.08} fill="black" fillOpacity={0.7} />
                    <rect x={-0.3} y={0.47} height={0.08} width={0.6 * Math.min(1, Math.abs(s.mana.current) / s.mana.max)}
                      className={s.mana.current < 0 ? "fill-red-500" : "fill-sky-400"} />
                  </g>
                )}
                {/* Statuts : une pastille de leur couleur chacun, au-dessus du pion (pointillée : caché aux joueurs). */}
                {dots.map((st, n) => (
                  <circle key={st.id} cx={(n - (dots.length - 1) / 2) * 0.17} cy={-ringsTop - 0.08} r={0.065}
                    className={STATUS_COLORS[st.color ?? "neutre"].fill} stroke="black" strokeWidth={0.02}
                    strokeDasharray={st.hidden ? "0.03 0.02" : undefined} pointerEvents="none" />
                ))}
              </g>
            );
          })}
          {pings.map((p) => (
            <g key={p.key} transform={`translate(${p.x} ${p.y})`} pointerEvents="none"
              stroke={p.fromGM ? "#f43f5e" : "#facc15"} fill="none">
              {[0, 0.5].map((delay) => (
                <circle key={delay} r={0.2} strokeWidth={0.12} opacity={0}>
                  <animate attributeName="r" from="0.2" to="1.6" dur="1.2s" begin={`${delay}s`} repeatCount="2" />
                  <animate attributeName="opacity" from="1" to="0" dur="1.2s" begin={`${delay}s`} repeatCount="2" />
                </circle>
              ))}
              <circle r={0.18} fill={p.fromGM ? "#f43f5e" : "#facc15"} stroke="black" strokeWidth={0.04} />
            </g>
          ))}
          {ruler && rulerText && (
            <g pointerEvents="none">
              <line x1={ruler.a[0]} y1={ruler.a[1]} x2={ruler.b[0]} y2={ruler.b[1]} stroke="black" strokeWidth={px * 5}
                strokeLinecap="round" opacity={0.6} />
              <line x1={ruler.a[0]} y1={ruler.a[1]} x2={ruler.b[0]} y2={ruler.b[1]} stroke="#facc15" strokeWidth={px * 2.5}
                strokeLinecap="round" strokeDasharray={`${px * 8} ${px * 5}`} />
              {[ruler.a, ruler.b].map(([x, y], n) => <circle key={n} cx={x} cy={y} r={px * 5} fill="#facc15" stroke="black" strokeWidth={px} />)}
              {/* Au doigt, le texte au-dessus du doigt plutôt que dessous. */}
              <text x={ruler.b[0]} y={ruler.b[1] - px * (touch ? 48 : 14)} fontSize={px * 15} fontWeight={700} textAnchor="middle"
                fill="white" stroke="black" strokeWidth={px * 3.5} paintOrder="stroke">{rulerText}</text>
            </g>
          )}
        </svg>
        </div>
      </div>
      )}

      {/* Vue : 2D ou 3D. */}
      <div className={cn(PANEL, "absolute left-2 top-2")} role="group" aria-label="Vue">
        {(["2d", "3d"] as const).map((v) => (
          <Button key={v} variant="ghost" size="sm" aria-pressed={view === v} className={cn(TOOL, "h-8 px-2.5 pointer-coarse:h-10")}
            title={v === "3d" ? "Carte en relief" : "Carte à plat"} onClick={() => { if (view !== v) toggleView(); }}>
            {v === "3d" ? <Box data-icon="inline-start" /> : <MapIcon data-icon="inline-start" />}{v.toUpperCase()}
          </Button>
        ))}
      </div>
      {/* Affichage : vue des joueurs (MJ), plein écran. */}
      <div className={cn(PANEL, "absolute right-2 top-2")}>
        {isGM && (
          <Tool label="Vue des joueurs" on={playerView} title="Ce que voient les joueurs : la vision de leurs PJ posés sur la carte"
            onClick={() => setPlayerView((v) => !v)}>{playerView ? <EyeOff /> : <Eye />}</Tool>
        )}
        <Tool label={full ? "Quitter le plein écran" : "Plein écran"} on={full} onClick={() => setFull((f) => !f)}>
          {full ? <Minimize /> : <Maximize />}
        </Tool>
      </div>
      {/* Zoom et cadrage. */}
      <div className={cn(PANEL, "absolute right-2 top-1/2 max-h-[calc(100%-7.5rem)] -translate-y-1/2 flex-col overflow-y-auto")}>
          <Tool label="Mon perso" title="Centrer sur mon perso (encore : le suivant)"
            disabled={!placed.some((t) => byId.get(t.instance_id)!.character.kind === "pj")} onClick={locate}><LocateFixed /></Tool>
          <Tool label="Zoom avant" title="Zoom avant (ou molette, ou pincer)" onClick={() => zoomCenter(1.25)}><ZoomIn /></Tool>
          <Tool label="Zoom arrière" title="Zoom arrière (ou molette, ou pincer)" onClick={() => zoomCenter(1 / 1.25)}><ZoomOut /></Tool>
        {view === "2d" ? <Tool label="Voir toute la carte" onClick={fit}><Maximize2 /></Tool> : <>
          <Tool label="Tourner la vue à gauche" onClick={() => camera.current?.turn(-45)}><RotateCcw /></Tool>
          <Tool label="Tourner la vue à droite" onClick={() => camera.current?.turn(45)}><RotateCw /></Tool>
          <Tool label="Vue de dessus" title="Vue de dessus, ou retour à la vue de biais (T)"
            onClick={() => camera.current?.top()}><SquareArrowDown /></Tool>
          <Tool label="Recentrer" title="Revoir toute la carte (R)" onClick={() => camera.current?.recenter()}><Maximize2 /></Tool>
        </>}
      </div>
      {/* Étages du bâtiment : on passe de l'un à l'autre ; en 3D, tout le bâtiment écarté. */}
      {floorList.length > 0 && (
        <div className={cn(PANEL, "absolute left-2 top-1/2 max-h-[55%] -translate-y-1/2 flex-col items-stretch overflow-y-auto")}
          role="tablist" aria-label="Étages">
          {floorList.map((f) => (
            <Button key={f.id} role="tab" aria-selected={f.id === map.id} variant="ghost" size="sm" title={f.name}
              className={cn(TOOL, "h-8 max-w-28 justify-start px-2 pointer-coarse:h-10 aria-selected:bg-white/20 aria-selected:text-white")}
              onClick={() => { if (f.id !== map.id) onPickFloor?.(f.id); }}><span className="truncate">{f.name}</span></Button>
          ))}
          {view === "3d" && <>
            <div className="mx-1 my-0.5 h-px bg-white/15" />
            <Tool label="Éclaté" text on={exploded} onClick={toggleExploded}
              title={exploded ? "Voir l'étage seul (et celui du dessous en transparence)"
                : "Voir tout le bâtiment, étages écartés : toucher un étage pour l'ouvrir"}><Layers /></Tool>
            {exploded && (
              <label className="flex flex-col gap-1 px-2 pb-1 text-xs text-neutral-300" title="Écarter ou resserrer les étages">
                Espace
                <input type="range" min={SPREAD.min} max={SPREAD.max} step={0.1} value={spread}
                  aria-label="Espace entre les étages" className="h-4 w-24 cursor-pointer accent-white pointer-coarse:h-8"
                  onChange={(e) => changeSpread(Number(e.target.value))} />
              </label>
            )}
          </>}
        </div>
      )}
      {/* Outils. */}
      <div className={cn(PANEL, "absolute bottom-2 left-1/2 -translate-x-1/2")}>
        <Tool label="Mesurer" text on={measuring} onClick={() => { const on = !measuring; stopModes(); setMeasuring(on); }}
          title={view === "3d" ? "Glisser d'un point à un autre (sol, volume, autre étage) : distance et hauteur"
            : "Glisser d'une case à une autre pour mesurer la distance (Échap pour arrêter)"}><Ruler /></Tool>
        {onPing && (
          <Tool label="Ping" text on={pinging} onClick={() => { const on = !pinging; stopModes(); setPinging(on); }}
            title={`Montrer un endroit aux autres (ou ${touch ? "appui long" : "double-clic"} sur la carte)`}><MapPin /></Tool>
        )}
        <Tool label="Cases" text on={!showImage} onClick={toggleImage}
          title={showImage ? "Cases seules : cacher l'image, garder les cases, les murs et les pions" : "Afficher l'image de la carte"}><Grid3x3 /></Tool>
        {view === "2d" && showImage && (
          <Tool label="Grille" text on={grid} onClick={toggleGrid} title="Quadrillage par-dessus l'image"><Square /></Tool>
        )}
        {view === "2d" && onVolumes && (
          <Tool label="Volume" text on={drawing === "volume"} onClick={() => draw("volume")}
            title="Dessiner des volumes (estrade, pilier, caisse) : ils bloquent la vue"><Boxes /></Tool>
        )}
        {view === "2d" && onHoles && (
          <Tool label="Trou" text on={drawing === "hole"} onClick={() => draw("hole")}
            title="Dessiner des trous (cage d'escalier, balcon) : en 3D, le sol y est ouvert sur l'étage du dessous"><SquareDashed /></Tool>
        )}
        <Popover>
          <PopoverTrigger asChild><Tool label="Aide"><CircleHelp /></Tool></PopoverTrigger>
          <PopoverContent side="top" className="w-72 text-xs">
            <ul className="flex flex-col gap-1">{help.map((h) => <li key={h}>{h}</li>)}</ul>
            {fog && explored.length > 0 && (
              <Button variant="outline" size="sm" onClick={forgetExplored}
                title="Effacer sur cet appareil les zones déjà vues : seul reste ce que les PJ voient maintenant">
                Oublier le déjà-vu
              </Button>
            )}
          </PopoverContent>
        </Popover>
      </div>
      {/* Mode en cours (poser, mesurer, montrer, dessiner) : ce qu'il faut faire, et l'arrêter. */}
      {hint && (
        <div className={cn(PANEL, "absolute left-1/2 top-14 w-max max-w-[calc(100%-1rem)] -translate-x-1/2 gap-2 pl-3 text-sm pointer-coarse:top-16")}>
          <span>{hint}</span>
          {drawing === "volume" && view === "2d" && !placingName && !measuring && (
            <label className="flex shrink-0 items-center gap-1 text-xs text-neutral-300">
              Hauteur
              <Input type="number" min={0.5} max={50} step={0.5} value={volumeHeight}
                className="h-7 w-16 border-white/20 bg-white/10 text-white"
                onChange={(e) => setVolumeHeight(Math.min(Math.max(Number(e.target.value) || 1, 0.5), 50))} />
              cases
            </label>
          )}
          <Tool label="Annuler (Échap)" onClick={stopModes}><X /></Tool>
        </div>
      )}
      {/* Pion touché : son nom, ses moniteurs et statuts. */}
      {infoLines && !drag && (
        <div className="pointer-events-none absolute bottom-14 left-2 max-w-[70%] rounded-lg bg-neutral-900/85 px-2.5 py-1.5 text-xs
          text-white shadow-lg backdrop-blur pointer-coarse:bottom-16">
          {infoLines.map((line, n) => <div key={n} className={n ? "text-neutral-300" : "text-sm font-semibold"}>{line}</div>)}
        </div>
      )}
      </div>

      {movable.length > 0 && (
        // Les pions qu'on peut poser : choisir, puis toucher une case. Plein écran : une seule ligne qui défile.
        <div className={cn("flex items-center gap-1.5", full ? "shrink-0 overflow-x-auto pb-1" : "flex-wrap")}>
          <span className="shrink-0 text-xs font-medium text-muted-foreground">Pions</span>
          {movable.map((i) => {
            const on = map.tokens.some((t) => t.instance_id === i.id);
            return (
              <span key={i.id} className={cn("inline-flex shrink-0 items-center rounded-full border pr-0.5",
                placing === i.id ? "border-primary bg-primary text-primary-foreground" : "bg-background", !on && "border-dashed")}>
                <button type="button" className="flex h-7 items-center gap-1.5 rounded-full pl-1.5 pr-2 text-xs font-medium pointer-coarse:h-9"
                  title={on ? "Déplacer : choisis puis touche une case" : "Pas encore sur la carte : choisis puis touche une case"}
                  onClick={() => { const id = placing === i.id ? null : i.id; stopModes(); setPlacing(id); }}>
                  <span className="size-3 rounded-full ring-2 ring-white/70" style={{ background: COLORS[i.character.kind] }} />
                  {fullName(i)}
                </button>
                {on && (
                  <Button variant="ghost" size="icon-xs" className="rounded-full pointer-coarse:size-8" aria-label={`Retirer ${fullName(i)} de la carte`}
                    title="Retirer de la carte" onClick={() => onMove(i.id, null, null)}><X /></Button>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Panneau posé sur la carte : verre sombre, lisible sur l'image comme sur le plan clair. */
const PANEL = "flex items-center gap-0.5 rounded-xl border border-white/10 bg-neutral-900/85 p-1 text-neutral-100 shadow-lg backdrop-blur";
/** Bouton d'un panneau : clair sur le verre sombre, allumé quand il est enfoncé. */
const TOOL = "text-neutral-200 hover:bg-white/10 hover:text-white dark:hover:bg-white/10 aria-pressed:bg-white/20 aria-pressed:text-white "
  + "aria-expanded:bg-white/20 aria-expanded:text-white";

/** Bouton d'un panneau : une icône ; `text` : son intitulé à côté (sur grand écran). */
function Tool({ label, title, on, text, children, className, ...rest }:
  ComponentProps<typeof Button> & { label: string; on?: boolean; text?: boolean }) {
  return (
    <Button variant="ghost" size={text ? "sm" : "icon-sm"} aria-label={label} title={title ?? label} aria-pressed={on}
      className={cn(TOOL, text ? "h-8 px-2 pointer-coarse:h-10" : "size-8 pointer-coarse:size-10", className)} {...rest}>
      {children}{text && <span className="max-sm:sr-only">{label}</span>}
    </Button>
  );
}

/** MJ : la carte qu'il regarde (parmi toutes), la montrer aux joueurs ou non, la supprimer. */
/** Les cartes de la room rangées par bâtiment : chaque base, puis ses étages du plus bas au plus haut. */
const byBuilding = (maps: MapSummary[]) => maps.filter((m) => !m.base_id).flatMap((b) =>
  [b, ...maps.filter((m) => m.base_id === b.id).sort((x, y) => floorLevel(x) - floorLevel(y))]);

/** La carte, sa base et les autres étages de cette base. */
export const buildingOf = (maps: MapSummary[], mapId: number) => {
  const m = maps.find((x) => x.id === mapId);
  const baseId = m?.base_id ?? mapId;
  return byBuilding(maps).filter((x) => x.id === baseId || x.base_id === baseId);
};

const OFFSET_STEP = 0.5; // cases : un demi-pas suffit à caler un escalier sur celui du dessous

export function MapPicker({ maps, mapId, onPick, onShow, onDelete, onUpdate, onRotate }: {
  maps: MapSummary[]; mapId: number; onPick: (id: number) => void; onShow: (active: boolean) => void; onDelete: () => void;
  /** Changer une carte de la room : en faire un étage, sa hauteur, son décalage. */
  onUpdate: (id: number, patch: MapUpdate) => Promise<void>;
  /** Tourner la carte regardée d'un quart de tour. */
  onRotate: (clockwise: boolean) => void;
}) {
  const current = maps.find((m) => m.id === mapId);
  // Montrer un étage, c'est montrer son bâtiment : la base porte `active`.
  const shown = maps.find((m) => m.id === (current?.base_id ?? mapId))?.active ?? false;
  const hasFloors = maps.some((m) => m.base_id === mapId);
  const bases = maps.filter((m) => !m.base_id && m.id !== mapId);
  const [elevation, setElevation] = useState(String(current?.elevation ?? 0));
  useEffect(() => setElevation(String(current?.elevation ?? 0)), [current?.elevation, mapId]);
  const saveElevation = () => {
    const value = Math.min(Math.max(Number(elevation.replace(",", ".")) || 0, -100), 100);
    if (current?.base_id && value !== current.elevation) void onUpdate(mapId, { elevation: value });
  };
  // Les autres étages de la même base, voisins du dessus et du dessous : monter, c'est échanger sa hauteur avec lui.
  const siblings = current?.base_id ? maps.filter((m) => m.base_id === current.base_id && m.id !== mapId) : [];
  const here = current?.elevation ?? 0;
  const above = siblings.filter((m) => floorLevel(m) > here).sort((a, b) => floorLevel(a) - floorLevel(b))[0];
  const below = siblings.filter((m) => floorLevel(m) < here).sort((a, b) => floorLevel(b) - floorLevel(a))[0];
  const swap = async (other: MapSummary) => {
    await onUpdate(other.id, { elevation: here });
    await onUpdate(mapId, { elevation: floorLevel(other) });
  };
  const nudge = (dx: number, dy: number) => current && void onUpdate(mapId, {
    offset_x: (current.offset_x ?? 0) + dx * OFFSET_STEP, offset_y: (current.offset_y ?? 0) + dy * OFFSET_STEP });
  const num = (v: number | undefined) => String(v ?? 0).replace(".", ",");
  const [open, setOpen] = useState(false);
  const floorCount = maps.filter((m) => m.base_id === mapId).length;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={String(mapId)} onValueChange={(v) => onPick(Number(v))}>
        <SelectTrigger className="min-w-48"><SelectValue /></SelectTrigger>
        <SelectContent>
          {byBuilding(maps).map((m) => (
            <SelectItem key={m.id} value={String(m.id)}>
              {m.base_id ? "↳ " : ""}{m.name}{m.active && " · montrée aux joueurs"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button variant={shown ? "secondary" : "outline"} size="sm" onClick={() => onShow(!shown)}
        title={shown ? "Les joueurs n'auront plus de carte" : "Elle remplace la carte que voient les joueurs (avec ses étages)"}>
        {shown ? <><EyeOff data-icon="inline-start" />Ne plus montrer</> : <><Eye data-icon="inline-start" />Montrer aux joueurs</>}
      </Button>
      {/* Réglages rares (étage, décalage, quart de tour, suppression) : rangés, la barre reste courte. */}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm"><Settings2 data-icon="inline-start" />Réglages</Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 gap-3">
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bâtiment</h3>
            {hasFloors && (
              <p className="text-sm text-muted-foreground">
                Base de {floorCount} étage{floorCount > 1 ? "s" : ""} : les autres cartes s'empilent sur elle.
              </p>
            )}
            {!hasFloors && !bases.length && !current?.base_id && (
              <p className="text-sm text-muted-foreground">Ajoute une autre carte pour l'empiler sur celle-ci (ou l'inverse).</p>
            )}
      {/* Étages : poser cette carte sur une autre. Une carte qui a des étages reste une base. */}
      {!hasFloors && bases.length > 0 && (
        // Toujours une valeur et un <SelectValue /> : sans eux, Radix n'a rien où placer le menu et il ne s'ouvre pas.
        <Select value={current?.base_id ? String(current.base_id) : "none"} onValueChange={(v) => {
          const base = v === "none" ? null : Number(v);
          // Nouvel étage : 2 cases au-dessus du plus haut du bâtiment, s'il n'avait pas déjà sa hauteur.
          const top = Math.max(0, ...maps.filter((m) => m.base_id === base && m.id !== mapId).map(floorLevel));
          void onUpdate(mapId, { base_id: base, elevation: base === null ? 0 : current?.base_id ? current.elevation ?? 0 : top + 2 });
        }}>
          <SelectTrigger size="sm" className="w-full" title="Poser cette carte sur une autre : un étage du même bâtiment">
            {/* Carte seule : l'invite plutôt que l'option choisie, pour qu'on comprenne à quoi sert le menu. */}
            <Layers /><SelectValue>{current?.base_id ? undefined : "Empiler sur…"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Ne pas empiler</SelectItem>
            {bases.map((b) => <SelectItem key={b.id} value={String(b.id)}>Étage de {b.name}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
            {current?.base_id && <>
              <div className="flex items-center justify-between gap-2 text-sm">
                <label className="flex items-center gap-1.5" title="Hauteur au-dessus de la base (négatif : sous-sol)">
                  Hauteur
                  <Input inputMode="decimal" value={elevation} className="h-8 w-16" onChange={(e) => setElevation(e.target.value)}
                    onBlur={saveElevation} onKeyDown={(e) => { if (e.key === "Enter") saveElevation(); }} />
                  cases
                </label>
                <span className="flex items-center">
                  <Button variant="outline" size="icon-sm" aria-label="Monter d'un étage"
                    title={above ? `Passer au-dessus de ${above.name}` : "Déjà l'étage du haut"}
                    disabled={!above} onClick={() => above && void swap(above)}><ChevronsUp /></Button>
                  <Button variant="outline" size="icon-sm" className="ml-1" aria-label="Descendre d'un étage"
                    title={below ? `Passer sous ${below.name}` : "Déjà l'étage du bas (sous la base : hauteur négative)"}
                    disabled={!below} onClick={() => below && void swap(below)}><ChevronsDown /></Button>
                </span>
              </div>
              {/* Décalage sur la base : pour caler en 3D un escalier sur celui de l'étage du dessous. Une croix de flèches. */}
              <div className="flex items-center justify-between gap-2 text-sm" title="Décaler l'étage sur sa base (en 3D), par demi-case">
                <span>Décalage <span className="tabular-nums text-muted-foreground">{num(current.offset_x)} ; {num(current.offset_y)}</span></span>
                <span className="grid grid-cols-3 gap-0.5">
                  {([[ArrowUp, 0, -1, "vers le haut", "col-start-2"], [ArrowLeft, -1, 0, "à gauche", "col-start-1"],
                    [ArrowDown, 0, 1, "vers le bas", "col-start-2"], [ArrowRight, 1, 0, "à droite", "col-start-3"]] as const)
                    .map(([Icon, dx, dy, where, col]) => (
                      <Button key={where} variant="outline" size="icon-xs" className={cn(col, where === "vers le bas" && "row-start-2")}
                        aria-label={`Décaler ${where}`} onClick={() => nudge(dx, dy)}><Icon /></Button>
                    ))}
                </span>
              </div>
            </>}
          </section>
          <Separator />
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Carte</h3>
            <div className="flex items-center justify-between gap-2 text-sm">
              Tourner d'un quart de tour
              <span className="flex items-center gap-1">
                <Button variant="outline" size="icon-sm" aria-label="Tourner à gauche" title="Murs, portes et pions compris"
                  onClick={() => onRotate(false)}><RotateCcw /></Button>
                <Button variant="outline" size="icon-sm" aria-label="Tourner à droite" title="Murs, portes et pions compris"
                  onClick={() => onRotate(true)}><RotateCw /></Button>
              </span>
            </div>
            <Button variant="destructive" size="sm" className="self-start" onClick={() => { setOpen(false); onDelete(); }}>
              <Trash2 data-icon="inline-start" />Supprimer la carte
            </Button>
          </section>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** MJ : ajouter une carte, un fichier Universal VTT. Pas de filtre d'extension : le sélecteur d'Android griserait le .dd2vtt. */
export function MapUploadButton({ onUpload }: { onUpload: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" hidden onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = ""; // pour pouvoir renvoyer le même fichier
        if (file) onUpload(file);
      }} />
      <Button variant="outline" size="sm" onClick={() => input.current?.click()}
        title="Export « Universal VTT » de Dungeon Alchemist (.dd2vtt) : image, murs et portes">
        <Upload data-icon="inline-start" />Ajouter une carte
      </Button>
    </>
  );
}
