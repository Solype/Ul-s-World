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
/** Autre étage du bâtiment, `y` cases au-dessus (ou au-dessous) de celui qu'on regarde. Sans `imageUrl` (brouillard
 * des joueurs) : une simple dalle, pour ne rien révéler du plan. */
export type Layer3D = {
  id: number; y: number; width: number; height: number; imageUrl?: string; walls: Segment[]; volumes: Volume3D[];
  /** Décalage sur l'étage regardé, en cases ; quart de tour de son image ; trous de son sol. */
  x: number; z: number; rotation: number; holes: Hole3D[];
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
  /** Plein écran : toute la hauteur du parent au lieu de 75 % de l'écran. */
  fill?: boolean;
};

// Mesures en cases (1 case = 1 unité 3D). x de la carte -> X, y de la carte -> Z.
const WALL_H = 1.1;
const WALL_T = 0.14;
const DOOR_T = 0.1;
const LIGHT_Y = 0.9; // hauteur des torches (cases), sous le haut des murs (WALL_H)
const LIGHT_GAIN = 1.6; // intensité du fichier -> intensité Three.js
const LIGHT_MAX = 48; // au-delà, les shaders deviennent lourds sur téléphone
const FOG_PX = 24; // pixels de brouillard par case
const FOG_MAX = 4096;
const CLICK_SLOP = 6; // pixels : au-delà, c'est un glisser de caméra, pas un clic

const WALL_SEEN = new THREE.Color("#8b8276");
const WALL_DIM = new THREE.Color("#3f3b36");

/**
 * Vue 3D isométrique de la carte : l'image au sol, les murs du fichier Universal VTT montés en volume, les portes,
 * les pions debout. Caméra orthographique qu'on tourne (un doigt / clic gauche), déplace (deux doigts / clic droit)
 * et zoome (pincer / molette). Tout l'état (brouillard, vision, pions visibles) vient de la vue 2D : ce composant
 * ne fait que le dessiner, avec les mêmes règles.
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
      return () => { s.dispose(); scene.current = null; };
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [props.imageUrl, props.width, props.height, props.rotation]); // le reste passe par `latest`

  const { walls, doors, lights, volumes, layers, tokens, fog, placing, holes } = props;
  useEffect(() => { scene.current?.setHoles(holes); }, [holes]);
  useEffect(() => { scene.current?.setWalls(walls, doors, fog); }, [walls, doors, fog]);
  useEffect(() => { scene.current?.setVolumes(volumes, fog); }, [volumes, fog]);
  useEffect(() => { scene.current?.setLayers(layers); }, [layers]);
  useEffect(() => { scene.current?.setLights(lights, fog); }, [lights, fog]);
  useEffect(() => { scene.current?.setTokens(tokens); }, [tokens]);
  useEffect(() => { scene.current?.setFog(fog); }, [fog]);
  useEffect(() => { if (box.current) box.current.style.cursor = placing ? "crosshair" : ""; }, [placing]);

  if (error) {
    return <div className="flex h-[75svh] items-center justify-center rounded-lg border p-4 text-sm text-muted-foreground">
      Vue 3D indisponible sur cet appareil (WebGL) : {error}
    </div>;
  }
  return <div ref={box} className={`relative ${props.fill ? "min-h-0 flex-1" : "h-[75svh]"} touch-none overflow-hidden rounded-lg border bg-neutral-950`}
    onContextMenu={(e) => e.preventDefault()} />;
}

type Scene = {
  setWalls: (walls: Segment[], doors: Door3D[], fog: Props["fog"]) => void;
  setVolumes: (volumes: Volume3D[], fog: Props["fog"]) => void;
  setLayers: (layers: Layer3D[]) => void;
  setHoles: (holes: Hole3D[]) => void;
  setLights: (lights: Light3D[], fog: Props["fog"]) => void;
  setTokens: (tokens: Token3D[]) => void;
  setFog: (fog: Props["fog"]) => void;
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
  scene.background = new THREE.Color("#0a0a0a");
  const center = new THREE.Vector3(W / 2, 0, H / 2);

  // Caméra isométrique : orthographique, ~50° au-dessus du sol, un peu de biais.
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  const dist = Math.max(W, H) * 2;
  camera.position.copy(center).add(new THREE.Vector3(0.35, 1.25, 0.9).normalize().multiplyScalar(dist));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.enableDamping = true;
  controls.maxPolarAngle = THREE.MathUtils.degToRad(80); // jamais sous le sol
  controls.minZoom = 0.3;
  controls.maxZoom = 12;
  controls.screenSpacePanning = false; // le déplacement reste parallèle au sol
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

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

  // Sol : l'image de la carte.
  const texture = keep(new THREE.TextureLoader().load(imageUrl, () => render()));
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const ground = new THREE.Mesh(floorGeometry(W, H, props.current.holes, rotation),
    keep(new THREE.MeshLambertMaterial({ map: texture, side: THREE.DoubleSide }))); // vu d'en dessous : un plafond
  ground.receiveShadow = true;
  scene.add(ground);

  // Brouillard : une texture posée juste au-dessus du sol, redessinée quand la vision change.
  const fogScale = Math.min(FOG_PX, FOG_MAX / Math.max(W, H));
  const fogCanvas = document.createElement("canvas");
  fogCanvas.width = Math.ceil(W * fogScale);
  fogCanvas.height = Math.ceil(H * fogScale);
  const fogTexture = keep(new THREE.CanvasTexture(fogCanvas));
  const fogMesh = new THREE.Mesh(keep(new THREE.PlaneGeometry(W, H)),
    keep(new THREE.MeshBasicMaterial({ map: fogTexture, transparent: true, depthWrite: false })));
  fogMesh.rotation.x = -Math.PI / 2;
  fogMesh.position.set(center.x, 0.02, center.z);
  fogMesh.renderOrder = 1;
  fogMesh.visible = false;
  scene.add(fogMesh);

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
    if (c instanceof THREE.Mesh || c instanceof THREE.Sprite) {
      if (c.geometry !== box && c.geometry !== flame) c.geometry.dispose();
      const m = c.material as THREE.Material & { map?: THREE.Texture | null };
      m.map?.dispose();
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
    for (const v of volumes) {
      const x2 = v.x + v.w, y2 = v.y + v.h;
      const states = ([[v.x, v.y, x2, v.y], [x2, v.y, x2, y2], [x2, y2, v.x, y2], [v.x, y2, v.x, v.y]] as Segment[])
        .map((s) => wallState(s, fog));
      if (states.every((s) => s === "hidden")) continue;
      const mesh = volumeMesh(v, new THREE.MeshLambertMaterial({ color: states.includes("seen") ? "#9a8f80" : "#4a453f" }));
      mesh.castShadow = mesh.receiveShadow = true;
      volumeGroup.add(mesh);
    }
    render();
  }

  /** Les autres étages : leur sol (ou une dalle sombre), leurs murs et volumes, translucides. Au-dessus plus
   * effacés, pour voir l'étage courant à travers ; on ne les touche pas (pas de rayon sur ce groupe). */
  function setLayers(layers: Layer3D[]) {
    clear(layerGroup);
    for (const l of layers) {
      // Tout l'étage dans un groupe placé à sa hauteur et à son décalage : sol, murs et volumes en coordonnées de sa carte.
      const level = new THREE.Group();
      level.position.set(l.x, l.y, l.z);
      layerGroup.add(level);
      const opacity = l.y > 0 ? 0.22 : 0.55;
      const ghost = () => new THREE.MeshLambertMaterial({ color: "#8b8276", transparent: true, opacity, depthWrite: false });
      const floorMaterial = new THREE.MeshLambertMaterial({ color: l.imageUrl ? "#ffffff" : "#1f2937", transparent: true,
        opacity, depthWrite: false, side: THREE.DoubleSide });
      if (l.imageUrl) {
        floorMaterial.map = new THREE.TextureLoader().load(l.imageUrl, () => render());
        floorMaterial.map.colorSpace = THREE.SRGBColorSpace;
      }
      level.add(new THREE.Mesh(floorGeometry(l.width, l.height, l.holes, l.rotation), floorMaterial));
      if (l.walls.length) {
        const walls = new THREE.InstancedMesh(box, ghost(), l.walls.length);
        l.walls.forEach((s, i) => walls.setMatrixAt(i, segmentMatrix(...s, WALL_H, WALL_T)));
        level.add(walls);
      }
      for (const v of l.volumes) level.add(volumeMesh(v, ghost()));
    }
    render();
  }

  function setWalls(walls: Segment[], doors: Door3D[], fog: Props["fog"]) {
    if (wallMesh) { scene.remove(wallMesh); wallMesh.dispose(); }
    wallMesh = new THREE.InstancedMesh(box, wallMaterial, Math.max(walls.length, 1));
    wallMesh.castShadow = wallMesh.receiveShadow = true;
    wallMesh.count = walls.length;
    walls.forEach((s, i) => {
      const state = wallState(s, fog);
      wallMesh!.setMatrixAt(i, state === "hidden" ? new THREE.Matrix4().makeScale(0, 0, 0) : segmentMatrix(...s, WALL_H, WALL_T));
      wallMesh!.setColorAt(i, state === "explored" ? WALL_DIM : WALL_SEEN);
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
    let shown = 0;
    for (const l of lights) {
      if (shown >= LIGHT_MAX) break;
      const p: Point = [l.x, l.y];
      const seen = !fog || fog.seen.some((poly) => insidePolygon(p, poly));
      if (fog && !seen && !fog.explored.some((poly) => insidePolygon(p, poly))) continue;
      const light = new THREE.PointLight(l.color, l.intensity * LIGHT_GAIN * (seen ? 1 : 0.35), l.range * 1.25, 1.5);
      light.position.set(l.x, LIGHT_Y, l.y);
      const glow = new THREE.Mesh(flame, new THREE.MeshBasicMaterial({ color: l.color }));
      glow.position.copy(light.position);
      lightGroup.add(light, glow);
      shown++;
    }
    // Avec des torches, le jour qui tombe d'en haut s'efface pour qu'on voie leur lueur.
    sky.intensity = shown ? 1.1 : 2.2;
    sun.intensity = shown ? 0.7 : 1.6;
    render();
  }

  function setTokens(tokens: Token3D[]) {
    clear(tokenGroup);
    for (const t of tokens) {
      const g = new THREE.Group();
      // Un pion en cours de glisser garde sa place sous le doigt, même si une mise à jour arrive entre-temps.
      if (dragging?.id === t.id) g.position.copy(dragging.at);
      else g.position.set(t.x, 0, t.y);
      g.userData = { tokenId: t.id, movable: t.movable };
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
      if (t.model && !models.has(t.model)) void loadModel(t.model).then(() => { if (!disposed) setTokens(props.current.tokens); });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.41, 0.03, 8, 40),
        new THREE.MeshBasicMaterial({ color: "#ffffff" }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.1;
      ring.name = "ring";
      base.castShadow = true;
      if (dragging?.id === t.id) ring.material.color.set("#facc15");
      g.add(base, body, ring, labelSprite(t));
      tokenGroup.add(g);
    }
    render();
  }

  function setFog(fog: Props["fog"]) {
    fogMesh.visible = !!fog;
    if (fog) {
      const ctx = fogCanvas.getContext("2d")!;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, fogCanvas.width, fogCanvas.height);
      // Comme le masque de la vue 2D : déjà vu à moitié sombre, vu maintenant en clair.
      ctx.globalCompositeOperation = "destination-out";
      const fill = (poly: Point[], alpha: number) => {
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        poly.forEach(([x, y], i) => (i ? ctx.lineTo(x * fogScale, y * fogScale) : ctx.moveTo(x * fogScale, y * fogScale)));
        ctx.closePath();
        ctx.fill();
      };
      fog.explored.forEach((p) => fill(p, 0.45));
      fog.seen.forEach((p) => fill(p, 1));
      ctx.globalAlpha = 1;
      fogTexture.needsUpdate = true;
    }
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

  let dragging: { id: number; at: THREE.Vector3; pointer: number } | null = null;
  let down: { x: number; y: number } | null = null;
  const draggedGroup = () => tokenGroup.children.find((g) => g.userData.tokenId === dragging?.id);
  // En phase de capture : avant OrbitControls, pour lui retirer la main quand on prend un pion.
  const pointerDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY };
    const token = tokenOf(hit(e, tokenGroup.children));
    if (token?.userData.movable && !props.current.placing) {
      controls.enabled = false;
      dragging = { id: token.userData.tokenId, at: token.position.clone(), pointer: e.pointerId };
      renderer.domElement.setPointerCapture(e.pointerId);
      (token.getObjectByName("ring") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.color.set("#facc15");
      render();
    }
  };
  const pointerMove = (e: PointerEvent) => {
    if (!dragging || e.pointerId !== dragging.pointer) return;
    const p = onGroundAt(e);
    if (p) {
      dragging.at.set(p.x, 0, p.y);
      draggedGroup()?.position.copy(dragging.at);
      render();
    }
  };
  const pointerUp = (e: PointerEvent) => {
    if (dragging && e.pointerId === dragging.pointer) {
      const { id, at } = dragging;
      dragging = null;
      controls.enabled = true;
      props.current.onDrop(id, at.x, at.z);
      return;
    }
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_SLOP) return;
    down = null;
    const { placing, onDoor, onGround } = props.current;
    if (placing) {
      const p = onGroundAt(e);
      if (p) onGround(p.x, p.y);
      return;
    }
    const door = onDoor && hit(e, doorGroup.children);
    if (door && onDoor) onDoor(door.userData.doorId, !door.userData.closed);
  };
  const pointerCancel = () => {
    if (!dragging) return;
    dragging = null;
    controls.enabled = true;
    setTokens(props.current.tokens); // retour à sa case
  };
  const hover = (e: PointerEvent) => {
    if (dragging || props.current.placing) return;
    const token = tokenOf(hit(e, tokenGroup.children));
    const door = props.current.onDoor && hit(e, doorGroup.children);
    renderer.domElement.style.cursor = token?.userData.movable ? "grab" : door ? "pointer" : "";
  };
  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", pointerDown, { capture: true });
  canvas.addEventListener("pointermove", pointerMove);
  canvas.addEventListener("pointermove", hover);
  canvas.addEventListener("pointerup", pointerUp);
  canvas.addEventListener("pointercancel", pointerCancel);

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
      renderer.render(scene, camera);
    });
  }
  controls.addEventListener("change", render);
  resize();

  let disposed = false;
  return {
    setWalls, setVolumes, setLayers, setLights, setTokens, setFog,
    setHoles(holes: Hole3D[]) {
      ground.geometry.dispose();
      ground.geometry = floorGeometry(W, H, holes, rotation);
      render();
    },
    dispose() {
      ground.geometry.dispose();
      disposed = true;
      cancelAnimationFrame(frame);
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
