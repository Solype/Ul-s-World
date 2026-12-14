import { useEffect, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneModel } from "three/examples/jsm/utils/SkeletonUtils.js";
import { insidePolygon, type Point, type Segment } from "@/lib/vision";

/** Un pion tel que la vue 2D le dessinerait : déjà filtré (vue des joueurs) et à sa place de glisser. */
export type Token3D = {
  id: number; x: number; y: number; color: string; label: string; hidden: boolean; movable: boolean;
  /** Barres de vie au-dessus du pion, de haut en bas : couleur « #rrggbb » et part remplie (0 à 1). */
  bars: { color: string; ratio: number }[];
  /** Pastilles de statut, au-dessus du nom. */
  dots: { color: string; hidden: boolean }[];
  /** Pion 3D téléversé (.glb) à la place de la figurine ; absent : figurine de couleur. */
  model?: string;
};
/** Bloc dessiné par le MJ, en cases. */
export type Volume3D = { x: number; y: number; w: number; h: number; height: number };
/** Autre étage du bâtiment, `y` cases au-dessus (ou au-dessous) de celui qu'on regarde. */
export type Layer3D = {
  id: number; y: number; width: number; height: number; imageUrl: string; walls: Segment[]; volumes: Volume3D[];
  /** Décalage sur l'étage regardé, en cases ; quart de tour de son image ; trous de son sol. */
  x: number; z: number; rotation: number; holes: Hole3D[];
  /** Son brouillard (null : tout voir), en coordonnées de sa carte ; ses pions, déjà filtrés. */
  fog: { seen: Point[][]; explored: Point[][] } | null;
  tokens: Token3D[];
};
/** Trou dans le sol (cage d'escalier, balcon), en cases. */
export type Hole3D = { x: number; y: number; w: number; h: number };
export type Door3D = { id: number; a: number[]; b: number[]; closed: boolean };
/** Torche, brasero... du fichier Universal VTT. `range` en cases, `color` en « #rrggbb ». */
export type Light3D = { x: number; y: number; range: number; intensity: number; color: string };

type Props = {
  imageUrl: string;
  width: number;
  height: number;
  /** Quart de tour (horaire) avec lequel poser l'image : la carte, elle, est déjà tournée. */
  rotation: number;
  holes: Hole3D[];
  walls: Segment[];
  doors: Door3D[];
  lights: Light3D[];
  volumes: Volume3D[];
  /** Les autres étages du bâtiment, translucides. */
  layers: Layer3D[];
  tokens: Token3D[];
  /** Brouillard : null = tout voir (MJ). Sinon ce que voient les PJ et ce qu'ils ont déjà vu. */
  fog: { seen: Point[][]; explored: Point[][] } | null;
  /** Mode « poser un pion » : un clic sur le sol donne la case. */
  placing: boolean;
  onDoor?: (doorId: number, closed: boolean) => void;
  onGround: (x: number, y: number) => void;
  /** Fin d'un glisser de pion, à l'endroit lâché (pas encore calé sur la case). */
  onDrop: (id: number, x: number, y: number) => void;
  /** Reçoit les commandes de la caméra (boutons et clavier de la vue). */
  cameraRef?: RefObject<Camera3D | null>;
  /** L'image de la carte au sol ; sinon un plan (sol clair quadrillé, murs sombres). */
  showImage: boolean;
  /** Tous les étages, écartés (toucher un étage l'ouvre) ; sinon seulement l'étage du dessous, en fantôme. */
  exploded: boolean;
  /** Vue éclatée : l'écart entre étages, en multiple de leur vraie hauteur. */
  spread: number;
  /** Règle : glisser d'un point à un autre (sol, volume, autre étage), hauteur comprise. */
  measuring: boolean;
  onMeasure?: (m: Measure3D | null) => void;
  pings: Ping3D[];
  onPing?: (x: number, y: number) => void;
  /** Pion touché (sans le déplacer) : ses infos. */
  onToken?: (id: number) => void;
  /** Vue éclatée : étage touché. */
  onPickFloor?: (id: number) => void;
};
/** Mesure 3D : écarts en cases, calés sur les centres des cases à plat ; `dy` : écart de hauteur. */
export type Measure3D = { dx: number; dz: number; dy: number };
/** Commandes de la caméra. */
export type Camera3D = {
  /** Revoir toute la carte, sous l'angle de départ. */
  recenter: () => void;
  zoom: (factor: number) => void;
  /** Tourner autour du point regardé, en degrés. */
  turn: (degrees: number) => void;
  /** Vue de dessus, haut de la carte en haut ; déjà de dessus : retour à la vue de biais. */
  top: () => void;
  /** Centrer sur un point de l'étage regardé, d'assez près pour y jouer. */
  focus: (x: number, y: number) => void;
};
export type Ping3D = { key: number; x: number; y: number; fromGM: boolean };

// Mesures en cases (1 case = 1 unité 3D). x de la carte -> X, y de la carte -> Z.
const WALL_H = 1; // un peu plus haut qu'un pion : on voit encore dans les pièces de biais
const FOCUS_CELLS = 14; // cases visibles en hauteur, au plus, quand on centre sur un pion
const LONG_PRESS_MS = 550; // appui long au doigt : ping
// Plan : papier, sol, quadrillage, murs. Image : fond sombre.
const PAPER = "#d6d3d1", FLOOR = "#fafaf9", GRID = "#e7e5e4", DARK = "#101114";
const PLAN_WALL = new THREE.Color("#292524"), PLAN_WALL_DIM = new THREE.Color("#a8a29e");
const WALL_T = 0.14;
const DOOR_T = 0.1;
const LIGHT_Y = 0.8; // hauteur des torches (cases), sous le haut des murs (WALL_H)
const LIGHT_GAIN = 1.6; // intensité du fichier -> intensité Three.js
const LIGHT_MAX = 48; // au-delà, les shaders deviennent lourds sur téléphone
const FOG_PX = 24; // pixels de brouillard par case
const FOG_MAX = 4096;
const CLICK_SLOP = 6; // pixels : au-delà, c'est un glisser de caméra, pas un clic

const WALL_SEEN = new THREE.Color("#8b8276");
const WALL_DIM = new THREE.Color("#3f3b36");

/**
 * Vue 3D de la carte : l'image au sol (ou un plan clair quadrillé), les murs du fichier Universal VTT montés en volume,
 * les portes, les pions debout. Caméra orthographique qu'on tourne (un doigt / clic gauche), déplace (deux doigts / clic
 * droit) et zoome (pincer / molette). Tout l'état (brouillard, vision, pions visibles) vient de la vue 2D : ce composant
 * ne fait que le dessiner, avec les mêmes règles. Il remplit son parent (positionné).
 */
export default function MapScene3D(props: Props) {
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<Scene | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [error, setError] = useState<string | null>(null);

  // Scène, caméra et sol : une fois par carte (le parent recrée la vue à chaque autre carte).
  useEffect(() => {
    try {
      const s = createScene(box.current!, props.imageUrl, props.width, props.height, props.rotation, latest);
      scene.current = s;
      if (cameraRef) cameraRef.current = s.camera;
      return () => {
        s.dispose();
        scene.current = null;
        if (cameraRef?.current === s.camera) cameraRef.current = null;
      };
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [props.imageUrl, props.width, props.height, props.rotation]); // le reste passe par `latest`

  const { walls, doors, lights, volumes, layers, tokens, fog, placing, holes, showImage, exploded, measuring, pings } = props;
  const { spread, cameraRef } = props;
  useEffect(() => { scene.current?.setHoles(holes); }, [holes]);
  useEffect(() => { scene.current?.setLook(showImage); }, [showImage]);
  useEffect(() => { scene.current?.setWalls(walls, doors, fog); }, [walls, doors, fog, showImage]);
  useEffect(() => { scene.current?.setVolumes(volumes, fog); }, [volumes, fog, showImage]);
  useEffect(() => { scene.current?.setLayers(layers, exploded); }, [layers, exploded, showImage]);
  useEffect(() => { scene.current?.setSpread(); }, [spread]);
  useEffect(() => { scene.current?.setLights(lights, fog); }, [lights, fog, showImage]);
  useEffect(() => { scene.current?.setTokens(tokens); }, [tokens]);
  useEffect(() => { scene.current?.setFog(fog); }, [fog]);
  useEffect(() => { scene.current?.setPings(pings); }, [pings]);
  useEffect(() => { if (!measuring) scene.current?.clearRuler(); }, [measuring]);
  useEffect(() => { if (box.current) box.current.style.cursor = placing || measuring ? "crosshair" : ""; }, [placing, measuring]);

  if (error) {
    return <div className="absolute inset-0 flex items-center justify-center p-4 text-sm text-neutral-400">
      Vue 3D indisponible sur cet appareil (WebGL) : {error}
    </div>;
  }
  return <div ref={box} className="absolute inset-0 touch-none" onContextMenu={(e) => e.preventDefault()} />;
}

type Scene = {
  setWalls: (walls: Segment[], doors: Door3D[], fog: Props["fog"]) => void;
  setVolumes: (volumes: Volume3D[], fog: Props["fog"]) => void;
  setLayers: (layers: Layer3D[], exploded: boolean) => void;
  /** L'écart (`spread`) a changé : déplacer les étages sans les redessiner. */
  setSpread: () => void;
  setHoles: (holes: Hole3D[]) => void;
  setLook: (showImage: boolean) => void;
  setLights: (lights: Light3D[], fog: Props["fog"]) => void;
  setTokens: (tokens: Token3D[]) => void;
  setFog: (fog: Props["fog"]) => void;
  setPings: (pings: Ping3D[]) => void;
  camera: Camera3D;
  clearRuler: () => void;
  dispose: () => void;
};

/** Sol d'une carte de W × H cases, à plat (x de la carte -> X, y -> Z, face vers le haut), percé de ses trous. Les UV
 * lisent l'image d'origine, jamais tournée : `rotation` (quarts de tour horaires) la pose comme la carte.
 * shortcut: des trous qui se chevauchent sont mal découpés (earcut), les fusionner si le cas se présente. */
function floorGeometry(W: number, H: number, holes: Hole3D[], rotation: number) {
  const rect = (x: number, y: number, w: number, h: number) =>
    [new THREE.Vector2(x, -y), new THREE.Vector2(x + w, -y), new THREE.Vector2(x + w, -y - h), new THREE.Vector2(x, -y - h)];
  const shape = new THREE.Shape(rect(0, 0, W, H));
  shape.holes = holes.map((r) => new THREE.Path(rect(r.x, r.y, r.w, r.h)));
  const g = new THREE.ShapeGeometry(shape);
  g.rotateX(-Math.PI / 2); // (x, -y) de la forme -> (x, 0, y) au sol
  const pos = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) / W, y = pos.getZ(i) / H; // de 0 à 1 sur la carte tournée
    const [u, v] = rotation === 90 ? [y, x] : rotation === 180 ? [1 - x, y] : rotation === 270 ? [1 - y, 1 - x] : [x, 1 - y];
    uv.setXY(i, u, v);
  }
  return g;
}

function createScene(el: HTMLDivElement, imageUrl: string, W: number, H: number, rotation: number,
  props: RefObject<Props>): Scene {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  el.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block";

  const scene = new THREE.Scene();
  const center = new THREE.Vector3(W / 2, 0, H / 2);

  // Caméra isométrique : orthographique, ~50° au-dessus du sol, un peu de biais. On la tourne (un doigt, clic gauche),
  // la déplace (deux doigts, clic droit) et zoome (pincer, molette).
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 3000);
  // La distance ne change pas l'échelle (orthographique) : assez loin pour que les étages très écartés restent devant.
  const dist = Math.max(W, H) * 2 + 500;
  const iso = new THREE.Vector3(0.35, 1.25, 0.9).normalize().multiplyScalar(dist);
  camera.position.copy(center).add(iso);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.enableDamping = true;
  controls.maxPolarAngle = THREE.MathUtils.degToRad(80); // jamais sous le sol
  controls.minZoom = 0.1;
  controls.maxZoom = 12;
  controls.zoomToCursor = true; // la molette (le pincement) rapproche ce qu'on montre, pas le centre
  controls.screenSpacePanning = false; // le déplacement reste parallèle au sol
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

  /** Cadrage de départ : toute la carte, ou tout le bâtiment en vue éclatée (regard à mi-hauteur, zoom arrière). */
  const framing = { y: 0, zoom: 1 };
  function recenter() {
    controls.target.set(center.x, framing.y, center.z);
    camera.position.copy(controls.target).add(iso);
    camera.zoom = framing.zoom;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }
  /** Placer la caméra, sans changer le point regardé. */
  const lookFrom = (offset: THREE.Vector3) => {
    camera.position.copy(controls.target).add(offset);
    controls.update();
    render();
  };
  const setZoom = (zoom: number) => {
    camera.zoom = THREE.MathUtils.clamp(zoom, controls.minZoom, controls.maxZoom);
    camera.updateProjectionMatrix();
    render();
  };
  const cameraApi: Camera3D = {
    recenter,
    zoom: (factor) => setZoom(camera.zoom * factor),
    turn: (degrees) => lookFrom(camera.position.clone().sub(controls.target)
      .applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(degrees))),
    // Pas tout à fait à la verticale : l'angle autour de l'axe y serait indéfini.
    top: () => lookFrom(controls.getPolarAngle() < 0.05 ? iso : new THREE.Vector3(0, dist, dist * 0.001)),
    focus: (x, y) => {
      const offset = camera.position.clone().sub(controls.target);
      controls.target.set(x, 0, y);
      setZoom(Math.max(camera.zoom, (camera.top - camera.bottom) / FOCUS_CELLS));
      lookFrom(offset);
    },
  };

  const sky = new THREE.HemisphereLight("#ffffff", "#404040", 2.2);
  scene.add(sky);
  const sun = new THREE.DirectionalLight("#fff4e0", 1.6);
  sun.position.set(center.x - W * 0.4, Math.max(W, H), center.z - H * 0.6);
  sun.target.position.copy(center);
  sun.castShadow = true;
  const half = Math.max(W, H) * 0.75;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.1, far: Math.max(W, H) * 4 });
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const disposables: { dispose: () => void }[] = [];
  const keep = <T extends { dispose: () => void }>(d: T) => { disposables.push(d); return d; };

  // Sol : l'image de la carte, ou le plan (sol clair quadrillé). L'image n'est chargée qu'à la première demande.
  let texture: THREE.Texture | null = null;
  const groundMaterial = keep(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide })); // vu d'en dessous : un plafond
  const ground = new THREE.Mesh(floorGeometry(W, H, props.current.holes, rotation), groundMaterial);
  ground.receiveShadow = true;
  scene.add(ground);
  const gridPoints: number[] = [];
  for (let x = 0; x <= W; x++) gridPoints.push(x, 0, 0, x, 0, H);
  for (let z = 0; z <= H; z++) gridPoints.push(0, 0, z, W, 0, z);
  const grid = new THREE.LineSegments(keep(new THREE.BufferGeometry().setAttribute("position",
    new THREE.Float32BufferAttribute(gridPoints, 3))), keep(new THREE.LineBasicMaterial({ color: GRID })));
  grid.position.y = 0.004;
  scene.add(grid);
  function setLook(showImage: boolean) {
    if (showImage && !texture) {
      texture = keep(new THREE.TextureLoader().load(imageUrl, () => render()));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
    groundMaterial.map = showImage ? texture : null;
    groundMaterial.color.set(showImage ? "#ffffff" : FLOOR);
    groundMaterial.needsUpdate = true;
    grid.visible = !showImage;
    scene.background = new THREE.Color(showImage ? DARK : PAPER);
    render();
  }

  // Brouillard : une texture posée juste au-dessus du sol, redessinée quand la vision change.
  const mainFog = fogOverlay(W, H);
  mainFog.mesh.visible = false;
  scene.add(mainFog.mesh);

  const box = keep(new THREE.BoxGeometry(1, 1, 1));
  const wallMaterial = keep(new THREE.MeshLambertMaterial({ color: "#ffffff" }));
  let wallMesh: THREE.InstancedMesh | null = null;
  const doorGroup = new THREE.Group();
  const tokenGroup = new THREE.Group();
  const lightGroup = new THREE.Group();
  const volumeGroup = new THREE.Group();
  const layerGroup = new THREE.Group();
  scene.add(doorGroup, tokenGroup, lightGroup, volumeGroup, layerGroup);
  const flame = keep(new THREE.SphereGeometry(0.09, 12, 8));
  const edges = keep(new THREE.EdgesGeometry(box)); // arêtes des volumes, trait sombre du plan

  /** Mur ou porte, de (x1, y1) à (x2, y2) sur la carte. */
  const segmentMatrix = (x1: number, y1: number, x2: number, y2: number, h: number, t: number, lift = 0) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    return new THREE.Matrix4().compose(
      new THREE.Vector3((x1 + x2) / 2, lift + h / 2, (y1 + y2) / 2),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(y2 - y1, x2 - x1)),
      new THREE.Vector3(len + t, h, t),
    );
  };

  /** Sous le brouillard, un mur n'apparaît que si un de ses côtés a été vu : sinon il trahirait le plan. */
  const wallState = (s: Segment, fog: Props["fog"]): "seen" | "explored" | "hidden" => {
    if (!fog) return "seen";
    const [x1, y1, x2, y2] = s;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = -(y2 - y1) / len * 0.08, ny = (x2 - x1) / len * 0.08;
    const sides: Point[] = [[mx + nx, my + ny], [mx - nx, my - ny]];
    if (sides.some((p) => fog.seen.some((poly) => insidePolygon(p, poly)))) return "seen";
    if (sides.some((p) => fog.explored.some((poly) => insidePolygon(p, poly)))) return "explored";
    return "hidden";
  };

  const release = (c: THREE.Object3D) => {
    if (c.userData.shared) return; // pion 3D tiré du cache : ses géométries et textures servent encore
    if (c instanceof THREE.Light || c instanceof THREE.InstancedMesh) c.dispose();
    if (c instanceof THREE.Mesh || c instanceof THREE.Sprite || c instanceof THREE.LineSegments) {
      if (c.geometry !== box && c.geometry !== flame && c.geometry !== edges) c.geometry.dispose();
      const m = c.material as THREE.Material & { map?: THREE.Texture | null };
      if (!m.map?.userData.shared) m.map?.dispose(); // l'image d'un étage sert à chaque redessin : gardée
      m.dispose();
    }
    c.children.forEach(release);
  };
  const clear = (g: THREE.Group) => {
    for (const o of [...g.children]) {
      g.remove(o);
      release(o);
    }
  };

  /** Un volume : un bloc de pierre. Sous le brouillard, comme un mur : seulement si un de ses côtés a été vu. */
  const volumeMesh = (v: Volume3D, material: THREE.Material, lift = 0) => {
    const mesh = new THREE.Mesh(box, material);
    mesh.position.set(v.x + v.w / 2, lift + v.height / 2, v.y + v.h / 2);
    mesh.scale.set(v.w, v.height, v.h);
    return mesh;
  };
  function setVolumes(volumes: Volume3D[], fog: Props["fog"]) {
    clear(volumeGroup);
    const plan = !props.current.showImage;
    for (const v of volumes) {
      const x2 = v.x + v.w, y2 = v.y + v.h;
      const states = ([[v.x, v.y, x2, v.y], [x2, v.y, x2, y2], [x2, y2, v.x, y2], [v.x, y2, v.x, v.y]] as Segment[])
        .map((s) => wallState(s, fog));
      if (states.every((s) => s === "hidden")) continue;
      const seen = states.includes("seen");
      const mesh = volumeMesh(v, new THREE.MeshLambertMaterial({
        color: plan ? (seen ? "#e7e5e4" : "#a8a29e") : seen ? "#9a8f80" : "#4a453f" }));
      mesh.castShadow = mesh.receiveShadow = true;
      if (plan) mesh.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: PLAN_WALL })));
      volumeGroup.add(mesh);
    }
    render();
  }

  // Images des étages : chargées une fois (les étages se redessinent à chaque pion qui bouge).
  const layerTextures = new Map<string, THREE.Texture>();
  const layerTexture = (url: string) => {
    let t = layerTextures.get(url);
    if (!t) {
      t = new THREE.TextureLoader().load(url, () => render());
      t.colorSpace = THREE.SRGBColorSpace;
      t.userData.shared = true;
      layerTextures.set(url, t);
    }
    return t;
  };

  /** Les autres étages : leur sol, leurs murs, volumes et pions, translucides. En coupe, seulement l'étage juste
   * au-dessous (les étages du dessus cacheraient celui qu'on regarde) ; en vue éclatée, tous, écartés, et on touche un
   * étage pour l'ouvrir. Sous le brouillard, chacun le sien : ce que les PJ y voient, de cet étage ou d'en haut par
   * les trous. `userData.realY` : sa vraie hauteur, pour la règle. */
  let lastFraming = "false:0"; // au départ : l'étage seul, cadré par `resize`
  const shownY = (y: number) => (props.current.exploded ? y * props.current.spread : y);
  /** Cadrage qui montre les étages affichés : tout le bâtiment en vue éclatée, sinon la carte seule. */
  function updateFraming(levels: number[]) {
    const ys = [0, WALL_H, ...levels.map(shownY)];
    const span = Math.max(...ys) - Math.min(...ys), exploded = props.current.exploded;
    framing.y = exploded ? (Math.max(...ys) + Math.min(...ys)) / 2 : 0;
    framing.zoom = exploded ? Math.min(1, Math.hypot(W, H) / (Math.hypot(W, H) + span * 1.5)) : 1;
  }
  function setSpread() {
    if (!props.current.exploded) return;
    const before = { ...framing };
    for (const level of layerGroup.children) level.position.y = shownY(level.userData.realY);
    updateFraming(layerGroup.children.map((level) => level.userData.realY));
    // La caméra suit l'écart, en gardant l'angle, le déplacement et le zoom choisis.
    const dy = framing.y - before.y;
    controls.target.y += dy;
    camera.position.y += dy;
    setZoom(camera.zoom * (framing.zoom / before.zoom));
    clearRuler(); // ses bouts étaient à l'ancienne hauteur
  }
  function setLayers(layers: Layer3D[], exploded: boolean) {
    clear(layerGroup);
    const below = layers.filter((l) => l.y < 0).sort((a, b) => b.y - a.y)[0];
    const plan = !props.current.showImage;
    const list = exploded ? layers : below ? [below] : [];
    // Vue éclatée : tout le bâtiment doit tenir dans la vue ; retour à l'étage seul : on revient au sol. Seulement quand
    // le mode ou le nombre d'étages change, pas à chaque mise à jour d'un étage. La caméra garde son angle.
    const key = `${exploded}:${list.length}`;
    if (key !== lastFraming) {
      lastFraming = key;
      updateFraming(list.map((l) => l.y));
      const offset = camera.position.clone().sub(controls.target);
      controls.target.y = framing.y;
      camera.position.copy(controls.target).add(offset);
      camera.zoom = framing.zoom;
      camera.updateProjectionMatrix();
      controls.update();
    }
    for (const l of list) {
      // Tout l'étage dans un groupe placé à sa hauteur et à son décalage : sol, murs et volumes en coordonnées de sa carte.
      const level = new THREE.Group();
      level.position.set(l.x, shownY(l.y), l.z);
      level.userData = { floorId: l.id, realY: l.y };
      layerGroup.add(level);
      // L'étage du dessous presque net : on le regarde par les trous.
      const opacity = l.y > 0 ? (exploded ? 0.35 : 0.22) : exploded ? 0.85 : 0.8;
      const ghost = () => new THREE.MeshLambertMaterial({ color: plan ? "#57534e" : "#8b8276", transparent: true, opacity, depthWrite: false });
      const floorMaterial = new THREE.MeshLambertMaterial({ color: plan ? FLOOR : "#ffffff",
        transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide });
      if (!plan) floorMaterial.map = layerTexture(l.imageUrl);
      const floor = new THREE.Mesh(floorGeometry(l.width, l.height, l.holes, l.rotation), floorMaterial);
      floor.name = "floor";
      level.add(floor);
      // Sous le brouillard, comme sur l'étage regardé : un mur ou un volume seulement si un de ses côtés a été vu.
      const walls = l.walls.filter((s) => wallState(s, l.fog) !== "hidden");
      if (walls.length) {
        const mesh = new THREE.InstancedMesh(box, ghost(), walls.length);
        walls.forEach((s, i) => mesh.setMatrixAt(i, segmentMatrix(...s, WALL_H, WALL_T)));
        level.add(mesh);
      }
      for (const v of l.volumes) {
        const x2 = v.x + v.w, y2 = v.y + v.h;
        const sides: Segment[] = [[v.x, v.y, x2, v.y], [x2, v.y, x2, y2], [x2, y2, v.x, y2], [v.x, y2, v.x, v.y]];
        if (sides.some((s) => wallState(s, l.fog) !== "hidden")) level.add(volumeMesh(v, ghost()));
      }
      if (l.fog) {
        const fog = fogOverlay(l.width, l.height);
        fog.draw(l.fog, l.holes);
        level.add(fog.mesh);
      }
      for (const t of l.tokens) {
        const figure = tokenFigure(t);
        figure.position.set(t.x, 0, t.y);
        level.add(figure);
      }
    }
    render();
  }

  function setWalls(walls: Segment[], doors: Door3D[], fog: Props["fog"]) {
    if (wallMesh) { scene.remove(wallMesh); wallMesh.dispose(); }
    wallMesh = new THREE.InstancedMesh(box, wallMaterial, Math.max(walls.length, 1));
    wallMesh.castShadow = wallMesh.receiveShadow = true;
    wallMesh.count = walls.length;
    const plan = !props.current.showImage;
    walls.forEach((s, i) => {
      const state = wallState(s, fog);
      wallMesh!.setMatrixAt(i, state === "hidden" ? new THREE.Matrix4().makeScale(0, 0, 0) : segmentMatrix(...s, WALL_H, WALL_T));
      wallMesh!.setColorAt(i, state === "explored" ? (plan ? PLAN_WALL_DIM : WALL_DIM) : plan ? PLAN_WALL : WALL_SEEN);
    });
    scene.add(wallMesh);

    clear(doorGroup);
    for (const d of doors) {
      const s = [...d.a, ...d.b] as Segment;
      const state = wallState(s, fog);
      if (state === "hidden") continue;
      // Fermée : un battant de bois debout. Ouverte : un seuil vert au sol.
      const mesh = new THREE.Mesh(box, new THREE.MeshLambertMaterial({
        color: d.closed ? (state === "explored" ? "#5c3a12" : "#b45309") : "#22c55e",
        transparent: !d.closed, opacity: d.closed ? 1 : 0.8,
      }));
      mesh.applyMatrix4(d.closed ? segmentMatrix(...s, WALL_H * 0.9, DOOR_T) : segmentMatrix(...s, 0.05, DOOR_T * 1.5, 0.02));
      mesh.castShadow = d.closed;
      mesh.userData = { doorId: d.id, closed: d.closed };
      doorGroup.add(mesh);
    }
    render();
  }

  /** Une torche éclaire autour d'elle. Sous le brouillard, seulement là où un PJ voit (ou a vu : plus faible) :
   * une lueur dans le noir trahirait une pièce que personne n'a encore ouverte. */
  function setLights(lights: Light3D[], fog: Props["fog"]) {
    clear(lightGroup);
    // Sur le plan, une torche n'est qu'un repère (sa flamme) : pas d'ambiance, une lumière égale partout.
    const plan = !props.current.showImage;
    let shown = 0;
    for (const l of lights) {
      if (shown >= LIGHT_MAX) break;
      const p: Point = [l.x, l.y];
      const seen = !fog || fog.seen.some((poly) => insidePolygon(p, poly));
      if (fog && !seen && !fog.explored.some((poly) => insidePolygon(p, poly))) continue;
      const glow = new THREE.Mesh(flame, new THREE.MeshBasicMaterial({ color: l.color }));
      glow.position.set(l.x, LIGHT_Y, l.y);
      lightGroup.add(glow);
      if (!plan) {
        const light = new THREE.PointLight(l.color, l.intensity * LIGHT_GAIN * (seen ? 1 : 0.35), l.range * 1.25, 1.5);
        light.position.copy(glow.position);
        lightGroup.add(light);
      }
      shown++;
    }
    // Avec des torches, le jour qui tombe d'en haut s'efface pour qu'on voie leur lueur.
    const dim = shown > 0 && !plan;
    sky.intensity = dim ? 1.1 : plan ? 2.6 : 2.2;
    sun.intensity = dim ? 0.7 : plan ? 0.9 : 1.6;
    render();
  }

  function setTokens(tokens: Token3D[]) {
    clear(tokenGroup);
    for (const t of tokens) {
      const g = tokenFigure(t);
      // Un pion en cours de glisser garde sa place sous le doigt, même si une mise à jour arrive entre-temps.
      if (dragging?.id === t.id) g.position.copy(dragging.at);
      else g.position.set(t.x, 0, t.y);
      g.userData = { tokenId: t.id, movable: t.movable };
      if (dragging?.id === t.id) (g.getObjectByName("ring") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.color.set("#facc15");
      tokenGroup.add(g);
    }
    render();
  }

  /** Figurine d'un pion : socle, corps (son modèle 3D une fois chargé), anneau, étiquette. L'appelant la place. */
  function tokenFigure(t: Token3D) {
    const g = new THREE.Group();
    const material = () => new THREE.MeshLambertMaterial({ color: t.color, transparent: t.hidden, opacity: t.hidden ? 0.5 : 1 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.42, 0.1, 32), material());
    base.position.y = 0.05;
    // Le pion 3D du joueur s'il est chargé, sinon la figurine de couleur (le temps du chargement, ou s'il est illisible).
    const model = t.model ? models.get(t.model) : undefined;
    let body: THREE.Object3D;
    if (model) {
      body = cloneModel(model);
      body.userData.shared = true;
    } else {
      body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.35, 6, 16), material());
      body.position.y = 0.1 + 0.2 + 0.175;
      body.castShadow = true;
    }
    if (t.model && !models.has(t.model)) void loadModel(t.model).then(() => {
      if (disposed) return;
      setTokens(props.current.tokens);
      setLayers(props.current.layers, props.current.exploded);
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.41, 0.03, 8, 40),
      new THREE.MeshBasicMaterial({ color: "#ffffff" }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.1;
    ring.name = "ring";
    base.castShadow = true;
    g.add(base, body, ring, labelSprite(t));
    return g;
  }

  function setFog(fog: Props["fog"]) {
    mainFog.mesh.visible = !!fog;
    if (fog) mainFog.draw(fog, props.current.holes);
    render();
  }

  // Pointeur : glisser un pion, toucher une porte (MJ) ou une case (pose), sinon la caméra.
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const ndc = (e: PointerEvent) => {
    const r = renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  };
  const onGroundAt = (e: PointerEvent) => {
    raycaster.setFromCamera(ndc(e), camera);
    const p = raycaster.ray.intersectPlane(groundPlane, new THREE.Vector3());
    return p && p.x >= 0 && p.x <= W && p.z >= 0 && p.z <= H ? { x: p.x, y: p.z } : null;
  };
  const hit = (e: PointerEvent, objects: THREE.Object3D[]) => {
    raycaster.setFromCamera(ndc(e), camera);
    return raycaster.intersectObjects(objects, true)[0]?.object;
  };
  const tokenOf = (o?: THREE.Object3D) => {
    for (let c: THREE.Object3D | null | undefined = o; c; c = c.parent) if (c.userData.tokenId !== undefined) return c;
    return null;
  };

  const floorOf = (o?: THREE.Object3D) => {
    for (let c: THREE.Object3D | null | undefined = o; c; c = c.parent) if (c.userData.floorId !== undefined) return c;
    return null;
  };

  // Règle : du point touché au point lâché, sur le sol, un volume ou un autre étage montré. Les deux bouts sont calés
  // au centre de leur case ; la hauteur est la vraie (un étage écarté de la vue éclatée compte pour sa hauteur réelle).
  const rulerGroup = new THREE.Group();
  rulerGroup.renderOrder = 3;
  scene.add(rulerGroup);
  /** Bout de règle : `real` pour la mesure, `shown` où le dessiner (vue éclatée : à la hauteur écartée). */
  type End = { real: THREE.Vector3; shown: THREE.Vector3 };
  const surfaceAt = (e: PointerEvent): End | null => {
    raycaster.setFromCamera(ndc(e), camera);
    const floors = layerGroup.children.map((l) => l.getObjectByName("floor")!).filter(Boolean);
    const found = raycaster.intersectObjects([ground, ...volumeGroup.children, ...floors], false)[0];
    if (!found) return null;
    const level = floorOf(found.object);
    const lift = found.point.y - (level?.position.y ?? 0);
    const x = Math.floor(found.point.x) + 0.5, z = Math.floor(found.point.z) + 0.5;
    return { real: new THREE.Vector3(x, Math.round(((level?.userData.realY ?? 0) + lift) * 10) / 10, z),
      shown: new THREE.Vector3(x, found.point.y, z) };
  };
  let ruler: { a: End; pointer: number } | null = null;
  function drawRuler(a: End, b: End) {
    clear(rulerGroup);
    const corner = new THREE.Vector3(b.shown.x, a.shown.y, b.shown.z); // l'équerre : à plat, puis à la verticale
    const line = (points: THREE.Vector3[], color: string, dashed: boolean) => {
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 0.2, gapSize: 0.12, depthTest: false })
        : new THREE.LineBasicMaterial({ color, depthTest: false }));
      l.computeLineDistances();
      l.renderOrder = 3;
      rulerGroup.add(l);
    };
    if (a.shown.y !== b.shown.y) line([a.shown, corner, b.shown], "#78716c", true);
    line([a.shown, b.shown], "#facc15", false);
    for (const p of [a, b]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), new THREE.MeshBasicMaterial({ color: "#facc15", depthTest: false }));
      dot.position.copy(p.shown);
      dot.renderOrder = 3;
      rulerGroup.add(dot);
    }
    props.current.onMeasure?.({ dx: Math.abs(b.real.x - a.real.x), dz: Math.abs(b.real.z - a.real.z),
      dy: +(b.real.y - a.real.y).toFixed(1) });
    render();
  }
  function clearRuler() {
    ruler = null;
    clear(rulerGroup);
    props.current.onMeasure?.(null);
    render();
  }

  // Pings : un anneau qui s'élargit et s'efface, en boucle tant que le ping est là (le parent le retire).
  const pingGroup = new THREE.Group();
  scene.add(pingGroup);
  const pingBorn = new Map<number, number>();
  function setPings(pings: Ping3D[]) {
    clear(pingGroup);
    for (const p of pings) {
      if (!pingBorn.has(p.key)) pingBorn.set(p.key, performance.now());
      const color = p.fromGM ? "#f43f5e" : "#facc15";
      const g = new THREE.Group();
      g.position.set(p.x, 0.03, p.y);
      g.userData.born = pingBorn.get(p.key);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 40),
        new THREE.MeshBasicMaterial({ color, transparent: true, depthTest: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      ring.name = "wave";
      const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.6, 16), new THREE.MeshBasicMaterial({ color }));
      dot.position.y = 0.3;
      g.add(ring, dot);
      pingGroup.add(g);
    }
    render();
  }
  const animatePings = () => {
    const now = performance.now();
    for (const g of pingGroup.children) {
      const k = ((now - g.userData.born) % 1200) / 1200;
      const wave = g.getObjectByName("wave") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
      wave.scale.setScalar(0.2 + 1.4 * k);
      wave.material.opacity = 1 - k;
    }
    return pingGroup.children.length > 0;
  };

  let dragging: { id: number; at: THREE.Vector3; pointer: number } | null = null;
  let down: { x: number; y: number } | null = null;
  let pressTimer = 0;
  const cancelPress = () => { window.clearTimeout(pressTimer); pressTimer = 0; };
  const draggedGroup = () => tokenGroup.children.find((g) => g.userData.tokenId === dragging?.id);
  const ping = (e: PointerEvent | MouseEvent) => {
    const p = onGroundAt(e as PointerEvent);
    if (p) props.current.onPing?.(+p.x.toFixed(2), +p.y.toFixed(2));
  };
  // En phase de capture : avant OrbitControls, pour lui retirer la main quand on prend un pion ou qu'on mesure.
  const pointerDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY };
    cancelPress();
    if (props.current.measuring) {
      const a = surfaceAt(e);
      if (!a) return;
      controls.enabled = false;
      ruler = { a, pointer: e.pointerId };
      renderer.domElement.setPointerCapture(e.pointerId);
      drawRuler(a, a);
      return;
    }
    const token = tokenOf(hit(e, tokenGroup.children));
    if (token?.userData.movable && !props.current.placing) {
      controls.enabled = false;
      dragging = { id: token.userData.tokenId, at: token.position.clone(), pointer: e.pointerId };
      renderer.domElement.setPointerCapture(e.pointerId);
      (token.getObjectByName("ring") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.color.set("#facc15");
      render();
      return;
    }
    if (e.pointerType !== "mouse" && !props.current.placing && !token) {
      pressTimer = window.setTimeout(() => {
        pressTimer = 0;
        down = null; // le lâcher qui suit n'est pas un clic
        navigator.vibrate?.(25);
        ping(e);
      }, LONG_PRESS_MS);
    }
  };
  const pointerMove = (e: PointerEvent) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) cancelPress();
    if (ruler && e.pointerId === ruler.pointer) {
      const b = surfaceAt(e);
      if (b) drawRuler(ruler.a, b);
      return;
    }
    if (!dragging || e.pointerId !== dragging.pointer) return;
    const p = onGroundAt(e);
    if (p) {
      dragging.at.set(p.x, 0, p.y);
      draggedGroup()?.position.copy(dragging.at);
      render();
    }
  };
  const pointerUp = (e: PointerEvent) => {
    cancelPress();
    const tap = !!down && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= CLICK_SLOP;
    down = null;
    if (ruler && e.pointerId === ruler.pointer) {
      ruler = null; // le trait reste, jusqu'à la prochaine mesure
      controls.enabled = true;
      return;
    }
    if (dragging && e.pointerId === dragging.pointer) {
      const { id, at } = dragging;
      dragging = null;
      controls.enabled = true;
      // Touché sans le déplacer : ses infos, et il reste à sa place.
      if (tap) {
        setTokens(props.current.tokens);
        props.current.onToken?.(id);
      } else props.current.onDrop(id, at.x, at.z);
      return;
    }
    if (!tap) return;
    const { placing, onDoor, onGround, onToken, onPickFloor } = props.current;
    if (placing) {
      const p = onGroundAt(e);
      if (p) onGround(p.x, p.y);
      return;
    }
    const token = tokenOf(hit(e, tokenGroup.children));
    if (token) return onToken?.(token.userData.tokenId);
    const door = onDoor && hit(e, doorGroup.children);
    if (door && onDoor) return onDoor(door.userData.doorId, !door.userData.closed);
    if (props.current.exploded) {
      const floor = floorOf(hit(e, layerGroup.children.map((l) => l.getObjectByName("floor")!).filter(Boolean)));
      if (floor) onPickFloor?.(floor.userData.floorId);
    }
  };
  const pointerCancel = () => {
    cancelPress();
    if (ruler) { ruler = null; controls.enabled = true; }
    if (!dragging) return;
    dragging = null;
    controls.enabled = true;
    setTokens(props.current.tokens); // retour à sa case
  };
  const hover = (e: PointerEvent) => {
    if (dragging || ruler || props.current.placing || props.current.measuring || e.pointerType !== "mouse") return;
    const token = tokenOf(hit(e, tokenGroup.children));
    const door = props.current.onDoor && hit(e, doorGroup.children);
    const floor = props.current.exploded && hit(e, layerGroup.children.map((l) => l.getObjectByName("floor")!).filter(Boolean));
    renderer.domElement.style.cursor = token?.userData.movable ? "grab" : token || door || floor ? "pointer" : "";
  };
  const doubleClick = (e: MouseEvent) => { if (!props.current.measuring && !props.current.placing) ping(e); };
  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", pointerDown, { capture: true });
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointermove", hover);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerCancel);
  canvas.addEventListener("dblclick", doubleClick);

  // Taille : suit la boîte ; la carte entière tient dans la vue au départ.
  const resize = () => {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    // Vue de biais, la carte occupe à peu près sa diagonale en largeur et un peu moins en hauteur.
    const diag = Math.hypot(W, H), aspect = w / h;
    const halfH = Math.max(diag * 0.36, (diag * 0.52) / aspect);
    Object.assign(camera, { left: -halfH * aspect, right: halfH * aspect, top: halfH, bottom: -halfH });
    camera.updateProjectionMatrix();
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(el);

  // Rendu à la demande (batterie des téléphones) : seulement quand quelque chose bouge.
  let frame = 0;
  function render() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (controls.update()) render(); // amortissement de la caméra en cours
      if (animatePings()) render(); // un ping s'anime tant qu'il est là
      renderer.render(scene, camera);
    });
  }
  controls.addEventListener("change", render);
  resize();

  let disposed = false;
  return {
    setWalls, setVolumes, setLayers, setLights, setTokens, setFog, setLook, setPings, setSpread, clearRuler, camera: cameraApi,
    setHoles(holes: Hole3D[]) {
      ground.geometry.dispose();
      ground.geometry = floorGeometry(W, H, holes, rotation);
      setFog(props.current.fog); // les trous restent clairs : l'étage du dessous y a son brouillard
    },
    dispose() {
      ground.geometry.dispose();
      disposed = true;
      cancelAnimationFrame(frame);
      cancelPress();
      canvas.removeEventListener("dblclick", doubleClick);
      clear(rulerGroup);
      clear(pingGroup);
      observer.disconnect();
      controls.dispose();
      canvas.removeEventListener("pointerdown", pointerDown, { capture: true });
      canvas.removeEventListener("pointermove", pointerMove);
      canvas.removeEventListener("pointermove", hover);
      canvas.removeEventListener("pointerup", pointerUp);
      canvas.removeEventListener("pointercancel", pointerCancel);
      clear(tokenGroup);
      clear(doorGroup);
      clear(lightGroup);
      clear(volumeGroup);
      clear(layerGroup);
      release(mainFog.mesh);
      layerTextures.forEach((t) => t.dispose());
      wallMesh?.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      canvas.remove();
    },
  };
}

/** Pions 3D chargés, partagés par toutes les scènes de la page ; null : fichier illisible (on garde la figurine).
 * shortcut: jamais vidé (un modèle par personnage, 8 Mo au plus) ; à vider si on en change souvent en jeu. */
const models = new Map<string, THREE.Object3D | null>();
const loading = new Map<string, Promise<void>>();

function loadModel(url: string): Promise<void> {
  let pending = loading.get(url);
  if (!pending) {
    pending = new GLTFLoader().loadAsync(url).then((gltf) => { models.set(url, fitModel(gltf.scene)); },
      () => { models.set(url, null); });
    loading.set(url, pending);
  }
  return pending;
}

/** Ramène le modèle à la taille d'une figurine : 0,9 case de haut au plus, 0,75 de large, posé sur le socle. */
/** Brouillard d'un étage : une texture posée juste au-dessus de son sol (coordonnées de sa carte), redessinée quand la
 * vision change. Comme le masque de la vue 2D : déjà vu à moitié sombre, vu maintenant en clair. Les trous restent
 * clairs : on y voit l'étage du dessous, qui a son propre brouillard. */
function fogOverlay(W: number, H: number) {
  const scale = Math.min(FOG_PX, FOG_MAX / Math.max(W, H));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(W * scale);
  canvas.height = Math.ceil(H * scale);
  const texture = new THREE.CanvasTexture(canvas);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, H),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(W / 2, 0.02, H / 2);
  mesh.renderOrder = 1;
  const draw = (fog: { seen: Point[][]; explored: Point[][] }, holes: Hole3D[]) => {
    const ctx = canvas.getContext("2d")!;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = "destination-out";
    const fill = (poly: Point[], alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * scale, y * scale) : ctx.moveTo(x * scale, y * scale)));
      ctx.closePath();
      ctx.fill();
    };
    fog.explored.forEach((p) => fill(p, 0.45));
    fog.seen.forEach((p) => fill(p, 1));
    ctx.globalAlpha = 1;
    holes.forEach((h) => ctx.fillRect(h.x * scale, h.y * scale, h.w * scale, h.h * scale));
    texture.needsUpdate = true;
  };
  return { mesh, draw };
}

function fitModel(model: THREE.Object3D) {
  const bounds = new THREE.Box3().setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3());
  model.scale.multiplyScalar(Math.min(0.9 / (size.y || 1), 0.75 / (Math.max(size.x, size.z) || 1)));
  bounds.setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y += 0.1 - bounds.min.y;
  model.traverse((c) => { if (c instanceof THREE.Mesh) c.castShadow = true; });
  return model;
}

/** Au-dessus du pion, toujours face à la caméra : pastilles de statut, nom court, puis une barre de vie par moniteur. */
function labelSprite({ label, hidden, bars, dots }: Token3D) {
  const W = 128, DOTS = dots.length ? 20 : 0, NAME = 52, BAR = 9, GAP = 3;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = DOTS + NAME + bars.length * (BAR + GAP);
  const ctx = canvas.getContext("2d")!;
  dots.forEach((d, n) => {
    ctx.beginPath();
    ctx.arc(W / 2 + (n - (dots.length - 1) / 2) * 18, DOTS / 2, 7, 0, Math.PI * 2);
    ctx.fillStyle = d.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#000";
    ctx.setLineDash(d.hidden ? [3, 2] : []); // pointillé : caché aux joueurs
    ctx.stroke();
  });
  ctx.setLineDash([]);
  ctx.font = "bold 36px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 8;
  ctx.strokeStyle = "rgba(0,0,0,0.85)";
  ctx.strokeText(label, W / 2, DOTS + NAME / 2);
  ctx.fillStyle = "#fff";
  ctx.fillText(label, W / 2, DOTS + NAME / 2);
  bars.forEach((b, n) => {
    const y = DOTS + NAME + n * (BAR + GAP), x = 14, w = W - 28;
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.fillRect(x - 2, y - 2, w + 4, BAR + 4);
    ctx.fillStyle = b.color;
    ctx.fillRect(x, y, w * b.ratio, BAR);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true, opacity: hidden ? 0.6 : 1 }));
  // Même échelle qu'avant (128 px = 0,9 case), bas du dessin juste au-dessus de la tête.
  sprite.scale.set(0.9, (0.9 * canvas.height) / W, 1);
  sprite.position.y = 1 + sprite.scale.y / 2;
  sprite.renderOrder = 2;
  return sprite;
}
