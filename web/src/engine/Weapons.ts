import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { EffectPools } from "./player/Effects.ts";
import { HandRig, loadHands } from "./player/Hands.ts";
import { clamp, smooth01, Spring } from "./player/math.ts";
import type { MarkKind } from "./player/marks.ts";
import { playerMotion } from "./player/motion.ts";
import { type HitSurface, raycastLayout, type WorldHit } from "./player/raycast.ts";
import { applySurfaces, officeEnvironment } from "./player/surfaces.ts";

const WEAPON_KINDS: WeaponKind[] = ["bat", "saw", "gun"];

/**
 * Offset from each Blender GLB origin to the frame the procedural meshes use, so the rack
 * and first-person pose tables below serve both.
 */
const GLB_FRAME_OFFSET: Record<WeaponKind, [number, number, number]> = {
	bat: [0, -0.21, 0],
	saw: [0, 0, 0],
	gun: [0, 0, 0],
};

/** End of the barrel in weapon space, and the point between the hands that the view model turns about. */
const MUZZLE = new THREE.Vector3(0, 0.047, -0.252);
const PIVOT = new THREE.Vector3(0.12, -0.26, -0.38);
const UP = new THREE.Vector3(0, 1, 0);

/** Build a turned walnut baseball bat with ribbed leather grip and brass end cap. */
export function createBatMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponBat";

	const woodMat = new THREE.MeshStandardMaterial({ color: 0x58331c, roughness: 0.36, metalness: 0.04 });
	const gripMat = new THREE.MeshStandardMaterial({ color: 0x1a1c1e, roughness: 0.78, metalness: 0.05 });
	const brassMat = new THREE.MeshStandardMaterial({ color: 0xc8a452, roughness: 0.24, metalness: 0.9 });

	const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.022, 0.024, 16), brassMat);
	knob.position.y = -0.34;
	g.add(knob);
	const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.016, 0.24, 16), gripMat);
	grip.position.y = -0.21;
	g.add(grip);
	const profile = [
		new THREE.Vector2(0.016, -0.09),
		new THREE.Vector2(0.019, 0.02),
		new THREE.Vector2(0.028, 0.16),
		new THREE.Vector2(0.036, 0.30),
		new THREE.Vector2(0.035, 0.38),
		new THREE.Vector2(0.026, 0.415),
		new THREE.Vector2(0.0, 0.422),
	];
	g.add(new THREE.Mesh(new THREE.LatheGeometry(profile, 22), woodMat));
	const band = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.023, 0.018, 18), brassMat);
	band.position.y = 0.08;
	g.add(band);
	return g;
}

/** Build a chrome serrated-tooth hand saw with carved walnut handle and brass rivets. */
export function createSawMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponSaw";
	const steelMat = new THREE.MeshStandardMaterial({ color: 0xd0d6d8, roughness: 0.22, metalness: 0.94 });
	const walnutMat = new THREE.MeshStandardMaterial({ color: 0x52301a, roughness: 0.46, metalness: 0.04 });
	const brassMat = new THREE.MeshStandardMaterial({ color: 0xc9a65a, roughness: 0.25, metalness: 0.92 });
	const bladeShape = new THREE.Shape();
	bladeShape.moveTo(-0.08, 0.045);
	bladeShape.lineTo(0.44, 0.028);
	bladeShape.lineTo(0.44, -0.022);
	const teeth = 14;
	const startX = 0.44;
	const step = 0.50 / teeth;
	for (let i = 0; i < teeth; i++) {
		const tx = startX - i * step;
		bladeShape.lineTo(tx - step * 0.42, -0.042);
		bladeShape.lineTo(tx - step, -0.024);
	}
	bladeShape.lineTo(-0.08, -0.055);
	bladeShape.closePath();
	const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.006, bevelEnabled: false });
	bladeGeo.center();
	const blade = new THREE.Mesh(bladeGeo, steelMat);
	blade.position.set(0.11, 0, 0);
	g.add(blade);
	const spine = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.014, 0.016), brassMat);
	spine.position.set(0.11, 0.042, 0);
	g.add(spine);
	const handle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.12, 0.032), walnutMat);
	handle.position.set(-0.20, 0, 0);
	g.add(handle);
	return g;
}

/** Build a matte-slate retro-futuristic sidearm with walnut grips and brass barrel collar. */
export function createGunMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponGun";
	const slateMat = new THREE.MeshStandardMaterial({ color: 0x262c30, roughness: 0.34, metalness: 0.86 });
	const chromeMat = new THREE.MeshStandardMaterial({ color: 0xbfc7ca, roughness: 0.22, metalness: 0.94 });
	const brassMat = new THREE.MeshStandardMaterial({ color: 0xc9a65a, roughness: 0.26, metalness: 0.92 });
	const walnutMat = new THREE.MeshStandardMaterial({ color: 0x4f2d18, roughness: 0.50, metalness: 0.04 });
	const sightMat = new THREE.MeshStandardMaterial({ color: 0x5ef2c2, emissive: 0x5ef2c2, emissiveIntensity: 2.2, roughness: 0.2 });

	const slide = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.052, 0.25), slateMat);
	slide.position.set(0, 0.04, -0.04);
	g.add(slide);
	const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.11, 16), chromeMat);
	barrel.rotation.x = Math.PI / 2;
	barrel.position.set(0, 0.046, -0.195);
	g.add(barrel);
	const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.022, 16), brassMat);
	collar.rotation.x = Math.PI / 2;
	collar.position.set(0, 0.046, -0.165);
	g.add(collar);
	const gripCore = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.145, 0.056), slateMat);
	gripCore.position.set(0, -0.062, 0.058);
	gripCore.rotation.x = 0.24;
	g.add(gripCore);
	for (const sx of [-0.0185, 0.0185]) {
		const panel = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.116, 0.042), walnutMat);
		panel.position.set(sx, -0.062, 0.058);
		panel.rotation.x = 0.24;
		g.add(panel);
	}
	const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.008), sightMat);
	frontSight.position.set(0, 0.07, -0.155);
	g.add(frontSight);
	return g;
}

function createProceduralWeaponMesh(kind: WeaponKind): THREE.Group {
	if (kind === "bat") return createBatMesh();
	if (kind === "saw") return createSawMesh();
	return createGunMesh();
}

export function createWeaponMesh(kind: WeaponKind, assets?: OfficeAssets | null): THREE.Group {
	const gltf =
		kind === "bat" ? assets?.models.weaponBat : kind === "saw" ? assets?.models.weaponSaw : assets?.models.weaponGun;
	if (!gltf) return createProceduralWeaponMesh(kind);
	const g = new THREE.Group();
	g.name = `Weapon_${kind}`;
	const model = gltf.scene.clone(true);
	model.position.set(...GLB_FRAME_OFFSET[kind]);
	g.add(model);
	return g;
}

type V3 = [number, number, number];
const v3 = (a: V3): THREE.Vector3 => new THREE.Vector3(...a);

/** A pose of the weapon in view space: metres, Euler radians. */
interface ViewPose { pos: V3; rot: V3 }
const GUN_REST: ViewPose = { pos: [0.158, -0.200, -0.53], rot: [0.015, 0.055, -0.02] };
const GUN_ADS: ViewPose = { pos: [0, -0.0835, -0.57], rot: [0, 0, 0] };
const GUN_SPRINT: ViewPose = { pos: [0.12, -0.25, -0.44], rot: [-0.42, 0.72, 0.28] };
const GUN_WALL: ViewPose = { pos: [0.14, -0.245, -0.40], rot: [0.72, 0.22, 0.05] };
/** High and close to the eyes, tipped so that the magazine well faces the free hand. */
const GUN_RELOAD: ViewPose = { pos: [0.085, -0.080, -0.54], rot: [0.30, 0.34, -0.40] };
const SAW_REST: ViewPose = { pos: [0.185, -0.165, -0.575], rot: [0.10, Math.PI * 0.45, 0.10] };
const SAW_ADS: ViewPose = { pos: [0.135, -0.145, -0.55], rot: [0.04, Math.PI * 0.48, 0.02] };
const SAW_SPRINT: ViewPose = { pos: [0.22, -0.23, -0.48], rot: [0.25, Math.PI * 0.62, -0.35] };
const SAW_WALL: ViewPose = { pos: [0.21, -0.21, -0.42], rot: [0.05, Math.PI * 0.52, 0.85] };

/** Bat poses by grip centre and barrel direction: that is how a person thinks about a swing. */
interface BatPose { grip: V3; dir: V3 }
const BAT_REST: BatPose = { grip: [0.19, -0.285, -0.47], dir: [-0.24, 0.80, -0.55] };
const BAT_READY: BatPose = { grip: [0.22, -0.20, -0.42], dir: [0.12, 0.96, -0.10] };
const BAT_SPRINT: BatPose = { grip: [0.20, -0.27, -0.40], dir: [0.34, 0.88, 0.05] };
const BAT_WALL: BatPose = { grip: [0.21, -0.29, -0.40], dir: [0.34, 0.92, 0.12] };
const BAT_WINDUP: BatPose = { grip: [0.27, -0.12, -0.36], dir: [0.52, 0.80, 0.30] };
const BAT_CONTACT: BatPose = { grip: [0.05, -0.185, -0.55], dir: [-0.10, 0.20, -0.97] };
const BAT_FOLLOW: BatPose = { grip: [-0.19, -0.235, -0.47], dir: [-0.93, -0.06, -0.36] };
const BAT_END: BatPose = { grip: [-0.24, -0.225, -0.41], dir: [-0.90, 0.36, 0.22] };
/** Shares of the swing time at which each pose is reached. Contact is the moment that a hit lands. */
const SWING = { windup: 0.18, contact: 0.34, follow: 0.48, end: 0.64 };
/** Longest wind-up that is still left after the button is released, in seconds. */
const RELEASE_WINDUP = 0.045;
const SAW_CONTACT = 0.42;
/** The saw is drawn over the body until here. */
const SAW_DRAWN = 0.72;
/** From the handle to the part of the barrel that hits, in view metres. */
const SWEET_SPOT = 0.47;
/** Taking a weapon from the wall: reach, close the hand, pull. Seconds. */
const TAKE = { reach: 0.15, grip: 0.2, end: 0.39 };

const VIEW_SCALE: Record<WeaponKind, number> = { bat: 0.86, saw: 0.94, gun: 1 };
/** Handle centre and direction in weapon space, for the hands. */
const GUN_HANDLE = { at: v3([0, -0.046, 0.0478]), up: v3([0, 0.9713, -0.2377]), forward: v3([0, -0.2377, -0.9713]) };
const SAW_HANDLE = { at: v3([-0.2645, -0.002, 0]), up: v3([0.1, 0.995, 0]), forward: v3([0.995, -0.1, 0]) };
const BAT_HANDLE_Y = -0.215;
const ELBOW_R = v3([0.30, -0.46, 0.02]);
const ELBOW_L = v3([-0.27, -0.47, 0.0]);

/** Reload timeline as shares of its duration: magazine out, new one in, slide pulled and released. */
const RELOAD = { out: 0.1, clear: 0.2, fetch: 0.16, entry: 0.46, seated: 0.56, reach: 0.72, pulled: 0.79, release: 0.82, home: 0.95 };
const MAG_TRAVEL = 0.125;
const EJECT_AT = 0.022;
const SLIDE_TRAVEL = 0.042;
/** Rendered frames, not time: a flash is one bright frame and one dying frame at any frame rate. */
const FLASH_FRAMES = 2;

/**
 * The gun file has one mesh per material. Cut the parts of the slide out of those meshes, by connected
 * piece, so that the slide can move on the frame.
 */
function splitSlide(model: THREE.Object3D, disposables: Array<{ dispose(): void }>): THREE.Group {
	const slide = new THREE.Group();
	const meshes: THREE.Mesh[] = [];
	model.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
	for (const mesh of meshes) {
		if (!/Slate|Sight|Chrome/.test(mesh.name + ((mesh.material as THREE.Material).name ?? ""))) continue;
		const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
		const pos = geo.getAttribute("position"), tris = pos.count / 3;
		const parent = new Map<string, string>();
		const find = (k: string): string => {
			let r = k;
			while (parent.get(r) !== r) r = parent.get(r)!;
			while (parent.get(k) !== r) { const n = parent.get(k)!; parent.set(k, r); k = n; }
			return r;
		};
		const key = (i: number): string => {
			const k = `${Math.round(pos.getX(i) * 4e3)},${Math.round(pos.getY(i) * 4e3)},${Math.round(pos.getZ(i) * 4e3)}`;
			if (!parent.has(k)) parent.set(k, k);
			return k;
		};
		for (let t = 0; t < tris; t++) {
			const a = find(key(t * 3));
			parent.set(find(key(t * 3 + 1)), a);
			parent.set(find(key(t * 3 + 2)), find(a));
		}
		const low = new Map<string, number>(), front = new Map<string, number>();
		for (let i = 0; i < pos.count; i++) {
			const r = find(key(i));
			low.set(r, Math.min(low.get(r) ?? 9, pos.getY(i)));
			front.set(r, Math.min(front.get(r) ?? 9, pos.getZ(i)));
		}
		const pick = (moving: boolean): THREE.BufferGeometry | null => {
			const ids: number[] = [];
			// A piece belongs to the slide when all of it is above the frame rails. The barrel is too, but it
			// reaches past the slide's front end and stays with the frame.
			for (let t = 0; t < tris; t++) {
				const k = find(key(t * 3));
				if ((low.get(k)! > SLIDE_FLOOR && front.get(k)! > -0.17) === moving) ids.push(t);
			}
			if (!ids.length) return null;
			const out = new THREE.BufferGeometry();
			for (const name of Object.keys(geo.attributes)) {
				const at = geo.getAttribute(name), arr = new Float32Array(ids.length * 3 * at.itemSize);
				let w = 0;
				for (const t of ids) for (let v = 0; v < 3; v++) for (let c = 0; c < at.itemSize; c++) arr[w++] = at.getComponent(t * 3 + v, c);
				out.setAttribute(name, new THREE.BufferAttribute(arr, at.itemSize));
			}
			disposables.push(out);
			return out;
		};
		const moving = pick(true), fixed = pick(false);
		geo.dispose();
		if (!moving) continue;
		const part = new THREE.Mesh(moving, mesh.material);
		part.frustumCulled = false;
		slide.add(part);
		if (fixed) mesh.geometry = fixed;
		else mesh.visible = false;
	}
	return slide;
}
const SLIDE_FLOOR = 0.02;

/** A single-stack magazine: pressed steel box, brass floor plate, one round at the feed lips. */
function createMagazine(): THREE.Group {
	const g = new THREE.Group(), steel = new THREE.MeshStandardMaterial({ name: "GunChrome" }), brass = new THREE.MeshStandardMaterial({ name: "GunBrass" });
	const body = new THREE.Mesh(new RoundedBoxGeometry(0.0215, 0.104, 0.034, 2, 0.003), steel);
	const floor = new THREE.Mesh(new RoundedBoxGeometry(0.027, 0.0075, 0.041, 2, 0.002), brass);
	floor.position.y = -0.0555;
	const round = new THREE.Mesh(new THREE.CapsuleGeometry(0.0046, 0.018, 4, 10).rotateX(Math.PI / 2), brass);
	round.position.set(0, 0.0535, -0.002);
	// Witness holes show the brass inside.
	const slot = new THREE.Mesh(new THREE.BoxGeometry(0.0218, 0.062, 0.0032), brass);
	slot.position.set(0, -0.004, 0.006);
	g.add(body, floor, round, slot);
	g.visible = false;
	return g;
}

/**
 * First-person arms and weapons in their own depth-cleared overlay scene. Pose tables say where things
 * rest; springs driven by the body (playerMotion) say how they get there.
 */
export class WeaponSystem {
	private readonly scene: THREE.Scene;
	private readonly camera: THREE.PerspectiveCamera;
	private readonly viewScene = new THREE.Scene();
	private readonly viewCamera = new THREE.PerspectiveCamera(62, 16 / 9, 0.03, 4.5);
	private readonly viewRoot = new THREE.Group();
	private readonly models: Record<WeaponKind, THREE.Group>;
	private slide = new THREE.Group();
	private readonly magazine = createMagazine();
	private readonly studioLights: THREE.Light[];
	private traced = false;
	private stopHands: (() => void) | null = null;
	private armDt = 0;
	private leftArm: HandRig | null = null;
	private rightArm: HandRig | null = null;
	private readonly fx = new EffectPools();
	private readonly muzzleLight = new THREE.PointLight(0xffc58a, 0, 2.2, 1.6);
	private readonly flash: THREE.Mesh;
	private readonly flashMat: THREE.ShaderMaterial;
	private readonly tracer: THREE.Mesh;
	private tracerFrames = 0;
	private readonly inventory = new Set<WeaponKind>();
	private equipped: WeaponKind | null = null;
	private aiming = false;
	private equipProgress = 1;
	private attackTimer = 0;
	private attackDuration = 0.42;
	private heavySwing = false;
	private comboFlip = 1;
	private cooldown = 0;
	private charging = false;
	private chargeTime = 0;
	private readonly swingFrom = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
	private readonly swingEnd = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
	private readonly basis = new THREE.Matrix4();
	private readonly qb = new THREE.Quaternion();
	private contactDone = true;
	private struck = false;
	private contactQueue: Array<() => void> = [];
	private sinceContact = 9;
	/** Where the stroke has to land, in the world; null when nobody is in reach. */
	private target: THREE.Vector3 | null = null;
	private readonly targetAt = new THREE.Vector3();
	private lungeTo = 0;
	private takeTime = -1;
	private readonly rackPose = new THREE.Matrix4();
	private readonly takePos = new THREE.Vector3();
	private readonly takeQuat = new THREE.Quaternion();
	private readonly ray = new THREE.Vector3();
	private readonly ve = new THREE.Vector3();
	private readonly shotDir = new THREE.Vector3(0, 0, -1);
	private swingStart = 0;
	private windupDepth = 1;
	private weaponHold = 0;
	private interactTimer = 0;
	private spread = 0;
	private flashLeft = 0;
	private sinceShot = 9;
	private ejected = true;
	private barrelHeat = 0;
	private wispTimer = 0;
	readonly magSize = 12;
	private ammo = 12;
	private reloading = false;
	private reloadFromEmpty = false;
	private reloadTimer = 0;
	private slideReleased = false;
	private readonly reloadDuration = 1.35;
	private clock = 0;
	private disposables: Array<{ dispose: () => void }> = [];

	private readonly ads = new Spring(19, 1);
	private readonly sprint = new Spring(12, 0.9);
	private readonly wall = new Spring(15, 1);
	private readonly lagYaw = new Spring(15, 0.6);
	private readonly lagPitch = new Spring(15, 0.6);
	private readonly driftX = new Spring(12, 0.62);
	private readonly driftY = new Spring(12, 0.6);
	private readonly driftZ = new Spring(12, 0.62);
	private readonly kickZ = new Spring(30, 0.75);
	private readonly kickPitch = new Spring(23, 0.6);
	private readonly kickRoll = new Spring(25, 0.55);

	private readonly pos = new THREE.Vector3();
	private readonly quat = new THREE.Quaternion();
	private readonly qa = new THREE.Quaternion();
	private readonly euler = new THREE.Euler();
	private readonly va = new THREE.Vector3();
	private readonly vb = new THREE.Vector3();
	private readonly vc = new THREE.Vector3();
	private readonly vd = new THREE.Vector3();
	private readonly magSeat = new THREE.Vector3();
	private readonly magAxis = new THREE.Vector3();
	private readonly magPos = new THREE.Vector3();

	/** World position of the muzzle on the frame of a shot, for a light in the world. */
	onMuzzleFlash?: (pos: THREE.Vector3) => void;
	/** The exact ray of every shot, once per shot. Hits follow the crosshair: spread only moves the reticle. */
	onShotRay?: (origin: THREE.Vector3, dir: THREE.Vector3) => void;
	/** A bullet, bat or saw met the building or its furniture. */
	onSurfaceHit?: (pos: THREE.Vector3, normal: THREE.Vector3, surface: HitSurface) => void;

	constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
		this.scene = scene;
		this.camera = camera;
		this.viewRoot.name = "FirstPersonViewRoot";
		this.viewScene.add(this.viewRoot);

		// Overhead office panels and white walls, as seen by something held at chest height
		const hemi = new THREE.HemisphereLight(0xf4faf7, 0x6d7f76, 0.45);
		const key = new THREE.DirectionalLight(0xfffcf4, 1.3);
		key.position.set(0.5, 2.6, 0.9);
		this.studioLights = [hemi, key];
		this.viewScene.add(hemi, key);
		applySurfaces(this.magazine);
		this.magazine.traverse((o) => {
			o.frustumCulled = false;
			const m = o as THREE.Mesh;
			if (m.isMesh) this.disposables.push(m.geometry);
		});
		this.viewRoot.add(this.magazine);
		this.scene.add(this.fx.group);

		// Procedural weapons first until GLBs finish loading
		this.models = { bat: createBatMesh(), saw: createSawMesh(), gun: createGunMesh() };

		// Burning gas: a hot core with uneven tongues, new on every shot. Seen end-on it is a star, from the side a cone.
		const flashGeo = mergeGeometries([
			new THREE.PlaneGeometry(0.2, 0.2),
			new THREE.PlaneGeometry(0.13, 0.24).rotateX(-Math.PI / 2).translate(0, 0, -0.1),
			new THREE.PlaneGeometry(0.13, 0.24).rotateX(-Math.PI / 2).rotateZ(Math.PI / 2).translate(0, 0, -0.1),
		])!;
		const side = new Float32Array(12).fill(1);
		side.fill(0, 0, 4);
		flashGeo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
		this.flashMat = new THREE.ShaderMaterial({
			transparent: true, depthWrite: false, side: THREE.DoubleSide,
			// Adds light and no coverage: the overlay buffer is laid over the room with its alpha.
			blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
			uniforms: { uSeed: { value: 0 }, uPower: { value: 1 } },
			vertexShader: "attribute float aSide; varying vec2 vUv; varying float vSide; void main() { vUv = uv * 2.0 - 1.0; vSide = aSide; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
			fragmentShader: /* glsl */ `
				uniform float uSeed, uPower; varying vec2 vUv; varying float vSide;
				float h(float n) { return fract(sin(n * 91.345 + uSeed * 47.13) * 43758.5453); }
				void main() {
					float a = atan(vUv.y, vUv.x + 1e-5) * 0.95493 + uSeed * 6.0, i = floor(a), f = fract(a);
					float reach = mix(h(mod(i, 6.0)), h(mod(i + 1.0, 6.0)), f * f * (3.0 - 2.0 * f)) * 0.55 + 0.3;
					float star = pow(max(0.0, 1.0 - length(vUv) / reach), 1.7);
					// Multisampling can evaluate this just outside the square.
					float along = clamp(vUv.y * 0.5 + 0.5, 0.0, 1.0);
					float cone = smoothstep(1.0, 0.0, abs(vUv.x) / (0.12 + 0.5 * along * (1.0 - along) * (1.4 + h(3.0)))) * pow(1.0 - along, 1.3) * smoothstep(0.0, 0.05, along);
					float k = mix(star, cone * 0.9, vSide) * uPower;
					gl_FragColor = vec4(mix(vec3(1.0, 0.42, 0.12), vec3(1.0, 0.93, 0.78), smoothstep(0.15, 0.7, k)) * k * 2.2, 1.0);
				}`,
		});
		this.flash = new THREE.Mesh(flashGeo, this.flashMat);
		this.flash.frustumCulled = false;
		this.flash.visible = false;

		const tracerGeo = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 5, 1, true).rotateX(Math.PI / 2);
		const tracerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 2.3, 1.2) });
		this.tracer = new THREE.Mesh(tracerGeo, tracerMat);
		this.tracer.visible = false;
		this.fx.group.add(this.tracer);
		this.disposables.push(flashGeo, this.flashMat, tracerGeo, tracerMat, this.fx);
		for (const k of WEAPON_KINDS) this.mountViewModel(k, this.models[k]);
	}

	setShellBounceHandler(fn: (pos: THREE.Vector3) => void): void {
		this.fx.onShellBounce = fn;
	}

	private mountViewModel(kind: WeaponKind, model: THREE.Group): void {
		model.scale.setScalar(VIEW_SCALE[kind]);
		model.visible = this.equipped === kind;
		if (kind === "gun") {
			this.slide = splitSlide(model, this.disposables);
			// Slide parts keep the frame of the meshes they came from (the GLB root has no offset for the gun).
			model.add(this.slide, this.flash, this.muzzleLight);
			this.flash.position.copy(MUZZLE);
			this.muzzleLight.position.copy(MUZZLE).add(this.va.set(0, 0.03, -0.04));
		}
		applySurfaces(model);
		model.traverse((obj) => {
			obj.castShadow = false;
			obj.frustumCulled = false;
		});
		this.models[kind] = model;
		this.viewRoot.add(model);
	}

	/** Swap in Blender weapon GLBs, first-person arms, and the HDR environment. */
	useAssets(assets: OfficeAssets): void {
		for (const k of WEAPON_KINDS) {
			const hasGlb = k === "bat" ? assets.models.weaponBat : k === "saw" ? assets.models.weaponSaw : assets.models.weaponGun;
			if (!hasGlb) continue;
			this.viewRoot.remove(this.models[k]);
			this.mountViewModel(k, createWeaponMesh(k, assets));
		}
		if (assets.models.fpArms) {
			const rig = assets.models.fpArms.scene.clone(true);
			rig.updateMatrixWorld(true);
			applySurfaces(rig);
			for (const old of [this.leftArm, this.rightArm]) if (old) this.viewRoot.remove(old.group);
			this.leftArm = HandRig.fromRig(rig, "Left");
			this.rightArm = HandRig.fromRig(rig, "Right");
			for (const a of [this.leftArm, this.rightArm]) if (a) this.viewRoot.add(a.group);
			this.stopHands?.();
			if (this.leftArm && this.rightArm) this.stopHands = loadHands({ Left: this.leftArm, Right: this.rightArm }, this.disposables);
		}
	}

	triggerInteractGesture(): void {
		if (!this.equipped) this.interactTimer = 0.48;
	}

	startCharge(): void {
		if (this.equipped === "bat" && this.cooldown <= 0) {
			this.charging = true;
			this.chargeTime = 0;
		}
	}

	isCharging(): boolean {
		return this.charging && this.equipped === "bat";
	}

	getChargeRatio(): number {
		return Math.min(1, this.chargeTime / 0.65);
	}

	/** Release charged bat swing; returns whether swing fired and whether it was heavy. */
	releaseCharge(): { fired: boolean; heavy: boolean } {
		if (!this.charging) return { fired: false, heavy: false };
		const heavy = this.chargeTime >= 0.24;
		const ratio = this.getChargeRatio();
		const fired = this.triggerAttack(heavy);
		// The wind-up happened while the button was down. What is left of it is short, so the bat moves on release.
		if (fired) this.skipWindup(smooth01(ratio * 1.6));
		this.charging = false;
		this.chargeTime = 0;
		return { fired, heavy };
	}

	private skipWindup(done: number): void {
		const left = Math.min(SWING.windup * (1 - done), RELEASE_WINDUP / this.attackDuration);
		this.swingStart = SWING.windup - left;
		this.windupDepth = Math.max(0.6, done);
		this.attackTimer = this.attackDuration * (1 - this.swingStart);
	}

	getSpread(): number {
		return this.spread;
	}

	pickup(kind: WeaponKind): void {
		this.inventory.add(kind);
		this.equip(kind);
	}

	equip(kind: WeaponKind | null): void {
		if (kind !== null) this.inventory.add(kind);
		if (kind !== this.equipped) {
			this.equipProgress = kind ? 0 : 1;
			this.takeTime = -1;
			if (kind) this.takeFromRack(kind);
		}
		this.target = null;
		if (kind !== "gun" && this.reloading) { this.reloading = false; this.reloadTimer = 0; if (this.ammo === 0) this.ammo = this.magSize; }
		this.equipped = kind;
		this.aiming = false;
		this.charging = false;
		this.chargeTime = 0;
		this.attackTimer = 0;
		this.contactDone = true;
		this.contactQueue.length = 0;
		for (const k of WEAPON_KINDS) this.models[k].visible = k === kind;
	}

	/** The weapon on the wall is still visible: the hand goes there and takes that one. */
	private takeFromRack(kind: WeaponKind): void {
		const onWall = this.scene.getObjectByName(`Weapon_${kind}`);
		if (!onWall?.visible) return;
		onWall.updateWorldMatrix(true, false);
		const at = this.va.setFromMatrixPosition(onWall.matrixWorld).sub(this.camera.position), far = at.length();
		if (far > 3.8 || at.dot(this.vb.set(0, 0, -1).applyQuaternion(this.camera.quaternion)) < far * 0.6) return;
		this.rackPose.copy(onWall.matrixWorld);
		this.takeTime = 0;
		this.equipProgress = 1;
	}

	/**
	 * The engine names the point that the bat or saw stroke has to meet, before the stroke moves. The arc ends
	 * there, the body leans in, and the weapon stops on it. Null: a free swing.
	 */
	aimStroke(point: { x: number; y: number; z: number } | null): void {
		this.target = null;
		if (!point || !this.equipped || this.equipped === "gun") return;
		// From the middle of the limb to its near side, on the side that the weapon comes from.
		const toEye = this.va.copy(this.camera.position).sub(this.targetAt.set(point.x, point.y, point.z)).normalize();
		this.targetAt.addScaledVector(toEye, 0.09).addScaledVector(this.vb.set(1, 0, 0).applyQuaternion(this.camera.quaternion), this.equipped === "bat" ? 0.06 : 0.02);
		this.target = this.targetAt;
		const far = this.targetAt.distanceTo(this.camera.position);
		this.lungeTo = clamp(far - (this.equipped === "bat" ? 1.05 : 0.85), 0, 0.42) * playerMotion.comfort;
	}

	/** The point on the body that the stroke meets, or null for a free swing. */
	getContactPoint(): THREE.Vector3 | null {
		return this.target?.clone() ?? null;
	}

	setAiming(on: boolean): void {
		this.aiming = on && this.equipped !== null;
	}

	isAiming(): boolean {
		return this.aiming && this.equipped !== null;
	}

	/** Seconds from now until the current bat or saw stroke lands; 0 for the gun and after contact. */
	timeToContact(): number {
		if (this.attackTimer <= 0 || this.contactDone) return 0;
		const at = this.equipped === "bat" ? SWING.contact : SAW_CONTACT;
		return Math.max(0, this.attackTimer - this.attackDuration * (1 - at));
	}

	private shellSpawner: ((pos: THREE.Vector3, vel: THREE.Vector3) => boolean) | null = null;

	/** Hands casings to the prop physics. Return false to keep the short-lived particle. */
	setShellSpawner(fn: (pos: THREE.Vector3, vel: THREE.Vector3) => boolean): void {
		this.shellSpawner = fn;
	}

	/**
	 * Run fn when the current bat or saw stroke lands. Returns false when there is no stroke to wait for,
	 * and then fn is not used.
	 */
	whenContact(fn: () => void): boolean {
		if (!this.equipped || this.equipped === "gun" || this.attackTimer <= 0 || this.contactDone) return false;
		this.contactQueue.push(fn);
		return true;
	}

	getMuzzleWorldPos(out = new THREE.Vector3()): THREE.Vector3 {
		return this.viewToWorld(out.copy(MUZZLE));
	}

	/** Weapon space to world space, through the pose that is on screen. */
	private viewToWorld(p: THREE.Vector3): THREE.Vector3 {
		this.viewRoot.updateMatrixWorld(true);
		return p.applyMatrix4(this.models.gun.matrixWorld).applyQuaternion(this.camera.quaternion).add(this.camera.position);
	}

	/** Show the shot. A miss is traced against the building, so that it leaves a mark where it lands. */
	spawnShotTracer(fromWorld: THREE.Vector3, toWorld: THREE.Vector3): void {
		const end = this.va.copy(toWorld), dir = this.vb.copy(toWorld).sub(this.camera.position);
		const len = dir.length();
		// A miss goes where the barrel pointed, not where the crosshair is.
		if (len > 17) end.copy(this.camera.position).addScaledVector(dir.copy(this.shotDir), len);
		else dir.divideScalar(len || 1);
		const hit = playerMotion.layout ? raycastLayout(playerMotion.layout, this.camera.position.x, this.camera.position.y, this.camera.position.z, dir.x, dir.y, dir.z, 40) : null;
		// The engine sends a point 18 m out for a miss; anything nearer is a person.
		if (hit && (len > 17 || hit.t < len - 1.2)) {
			const solid = this.furnitureHit(dir, hit);
			if (solid) {
				end.copy(solid.at);
				this.hitSurface(end, solid.normal, solid.surface, 1, true, solid.mark);
			} else {
				// The box was hit but not the furniture in it: the bullet goes on to the building.
				const o = this.camera.position, wall = hit.furniture ? raycastLayout(playerMotion.layout!, o.x, o.y, o.z, dir.x, dir.y, dir.z, 40, false) : hit;
				if (wall) {
					end.set(wall.x, wall.y, wall.z);
					this.hitSurface(end, this.vc.set(wall.nx, wall.ny, wall.nz), wall.surface, 1, true);
				}
			}
		}
		const d = this.vd.copy(end).sub(fromWorld), dist = d.length();
		const show = Math.min(dist * 0.5, 4);
		this.tracer.position.copy(fromWorld).addScaledVector(d, 0.55);
		this.tracer.lookAt(end);
		this.tracer.scale.set(1, 1, show);
		this.tracerFrames = dist > 2.5 ? 1 : 0;
		this.tracer.visible = this.tracerFrames > 0;
	}

	/** One ray per shot against the meshes in front of the building: the true surface, its direction and its material. */
	private furnitureHit(dir: THREE.Vector3, box: WorldHit): { at: THREE.Vector3; normal: THREE.Vector3; surface: HitSurface; mark?: MarkKind } | null {
		const ray = new THREE.Raycaster(this.camera.position, dir, 0.3, box.furniture ? box.t + 2.2 : box.t - 0.06), hits: THREE.Intersection[] = [];
		const visit = (o: THREE.Object3D) => {
			// People, loose things and effects move away from under a mark.
			if (!o.visible || o === this.fx.group || o === this.tracer || /PropPhysics|Character|Actor|Casing|Shadow|Decal|Steam|Lenses/i.test(o.name)) return;
			const m = o as THREE.Mesh, mat = m.material as THREE.MeshStandardMaterial | undefined;
			if (m.isMesh && !(m as unknown as THREE.SkinnedMesh).isSkinnedMesh && mat && !Array.isArray(mat) && (mat.isMeshStandardMaterial || (mat.type === "MeshBasicMaterial" && !mat.transparent))) m.raycast(ray, hits);
			for (const c of o.children) visit(c);
		};
		visit(this.scene);
		const h = hits.sort((a, b) => a.distance - b.distance).find((x) => x.face);
		if (!h?.face) return null;
		const mesh = h.object as THREE.InstancedMesh, mat = mesh.material as THREE.MeshStandardMaterial, m = mesh.matrixWorld.clone();
		if (mesh.isInstancedMesh && h.instanceId !== undefined) { const i = new THREE.Matrix4(); mesh.getMatrixAt(h.instanceId, i); m.multiply(i); }
		const normal = h.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(m)).normalize();
		if (normal.dot(dir) > 0) normal.negate();
		const glass = /glass|screen|crt|display/i.test(`${mat.name} ${mesh.name}`) || mat.type === "MeshBasicMaterial";
		return { at: h.point.clone(), normal, surface: glass ? "tile" : (mat.metalness ?? 0) > 0.5 ? "metal" : /wood|walnut|oak|veneer/i.test(mat.name) ? "wood" : box.furniture && h.distance > box.t - 0.025 ? box.surface : "metal", mark: glass ? "glass" : undefined };
	}

	private hitSurface(p: THREE.Vector3, n: THREE.Vector3, s: HitSurface, power: number, mark: boolean, as?: MarkKind): void {
		this.fx.surface(p, n, s, power, mark, as);
		this.onSurfaceHit?.(p, n, s);
	}

	/** The engine calls this on the frame that a stroke lands on someone, so it is also the signal to stop the weapon. */
	spawnImpactSparks(worldPos: THREE.Vector3, heavy = false): void {
		this.fx.sparks(worldPos, heavy ? 14 : 8, heavy ? 2.8 : 2);
		this.fx.puff(worldPos, this.va.set(0, 0.15, 0), 0.08, 0.3, 0.5, heavy ? 0.3 : 0.2, 0xd9d5c8);
		if (this.sinceContact < 0.05 && this.equipped !== "gun" && !this.struck) this.stopOnTarget();
	}

	spawnPaperBurst(worldPos: THREE.Vector3, count = 6): void {
		this.fx.paper(worldPos, count, 1.7, 2.3);
	}

	spawnSeveranceBurst(worldPos: THREE.Vector3): void {
		this.fx.paper(worldPos, 14, 1.8, 2.9);
		this.fx.sparks(worldPos, 16, 3);
	}

	private ejectShell(): void {
		const start = this.viewToWorld(new THREE.Vector3(0.02, 0.05, 0));
		const right = this.vb.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
		const up = this.vc.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
		const back = this.vd.set(0, 0, 1).applyQuaternion(this.camera.quaternion);
		const vel = right.multiplyScalar(2.1 + Math.random() * 0.7).addScaledVector(up, 1.35 + Math.random() * 0.5).addScaledVector(back, 0.05 + Math.random() * 0.15);
		// The case keeps the speed of the person who fired.
		const m = playerMotion, sideways = this.va.set(1, 0, 0).applyQuaternion(this.camera.quaternion).setY(0);
		vel.addScaledVector(sideways, m.velRight).addScaledVector(back.setY(0).normalize(), -m.velForward);
		// Casings stay on the floor when the prop physics takes them.
		if (this.shellSpawner?.(start, vel)) return;
		this.fx.shell(start, vel, this.qa.setFromAxisAngle(this.vc.set(1, 0, 0), Math.PI / 2).premultiply(this.camera.quaternion));
	}

	has(kind: WeaponKind): boolean {
		return this.inventory.has(kind);
	}

	/** Something of the player is in view: a weapon, or a bare hand that reaches out. */
	get inView(): boolean {
		return this.equipped !== null || this.interactTimer > 0;
	}

	getEquipped(): WeaponKind | null {
		return this.equipped;
	}

	getInventory(): WeaponKind[] {
		return [...this.inventory];
	}

	getAmmoState(): { ammo: number; magSize: number; reloading: boolean } {
		return { ammo: this.ammo, magSize: this.magSize, reloading: this.reloading };
	}

	reload(): boolean {
		if (this.equipped !== "gun" || this.reloading || this.ammo >= this.magSize) return false;
		this.beginReload();
		this.aiming = false;
		return true;
	}

	private beginReload(): void {
		this.reloading = true;
		this.reloadFromEmpty = this.ammo === 0;
		this.reloadTimer = this.reloadDuration;
		this.slideReleased = false;
	}

	triggerAttack(heavy = false): boolean {
		if (!this.equipped || this.cooldown > 0) return false;
		if (this.equipped === "gun") {
			if (this.reloading) return false;
			if (this.ammo <= 0) {
				this.reload();
				return false;
			}
			this.ammo--;
			this.attackDuration = this.attackTimer = this.cooldown = 0.14;
			this.contactDone = true;
			this.spread = Math.min(1, this.spread + 0.45);
			this.fireGun();
			if (this.ammo === 0) this.beginReload();
			return true;
		}
		this.heavySwing = heavy;
		this.comboFlip = -this.comboFlip;
		this.contactDone = false;
		this.target = null;
		this.swingFrom.pos.copy(this.pos);
		this.swingFrom.quat.copy(this.quat);
		this.attackDuration = this.equipped === "saw" ? 0.34 : heavy ? 0.5 : 0.4;
		this.attackTimer = this.attackDuration;
		this.cooldown = this.attackDuration * 0.94;
		this.swingStart = 0;
		this.windupDepth = 1;
		if (this.equipped === "bat" && !this.charging) this.skipWindup(0);
		this.spread = Math.min(1, this.spread + (heavy ? 0.7 : 0.35));
		return true;
	}

	private fireGun(): void {
		const steady = 1 - 0.45 * this.ads.x, r = Math.random;
		this.flashLeft = FLASH_FRAMES;
		this.flashMat.uniforms.uSeed!.value = r();
		this.flash.rotation.z = r() * 6.3;
		this.sinceShot = 0;
		this.ejected = false;
		this.barrelHeat = Math.min(1.6, this.barrelHeat + 0.45);
		this.kickZ.kick(0.036 * steady);
		this.kickPitch.kick((0.12 + r() * 0.03) * steady);
		this.kickRoll.kick((r() - 0.35) * 0.09 * steady);
		const muzzle = this.getMuzzleWorldPos(this.va);
		this.onMuzzleFlash?.(muzzle);
		const fwd = this.vb.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
		// A little spread: about 5 cm at 3 m from the hip, less than 1 cm when aiming, more in quick fire.
		const cone = (0.018 - 0.0155 * clamp(this.ads.x, 0, 1)) * (0.7 + this.spread), turn = r() * 6.283, off = Math.sqrt(r()) * cone;
		this.shotDir.set(Math.cos(turn) * off, Math.sin(turn) * off, -1).normalize().applyQuaternion(this.camera.quaternion);
		this.onShotRay?.(this.camera.position.clone(), this.shotDir.clone());
		for (let i = 0; i < 3; i++) {
			this.vc.copy(fwd).multiplyScalar(0.9 - i * 0.3).add(this.vd.set((r() - 0.5) * 0.12, 0.05, (r() - 0.5) * 0.12));
			this.fx.puff(muzzle, this.vc, 0.03, 0.16 + i * 0.05, 0.5 + i * 0.14, 0.16, 0xd4d6d4);
		}
	}

	private lerpPose(p: ViewPose, t: number): void {
		if (t < 0.001) return;
		this.pos.lerp(this.va.set(...p.pos), t);
		this.quat.slerp(this.qa.setFromEuler(this.euler.set(...p.rot)), t);
	}

	private batAt(p: BatPose, t: number): void {
		if (t < 0.001) return;
		// Interpolate the hands and the barrel, not the mesh origin, so the bat turns about the grip.
		this.pos.lerp(this.va.set(...p.grip), t);
		this.quat.slerp(this.qa.setFromUnitVectors(UP, this.va.set(...p.dir).normalize()), t);
	}

	update(dt: number, _elapsed: number, _moveSpeed: number, _bobPhase?: number, _motion?: object): void {
		const m = playerMotion;
		this.clock += dt;
		// Hit-stop belongs to the weapon: the view and the body never freeze.
		if (this.weaponHold > 0) this.weaponHold = Math.max(0, this.weaponHold - dt);
		const wdt = this.weaponHold > 0 ? dt * 0.05 : dt;
		this.cooldown = Math.max(0, this.cooldown - dt);
		if (this.charging) this.chargeTime = Math.min(1, this.chargeTime + dt);
		if (this.interactTimer > 0) this.interactTimer = Math.max(0, this.interactTimer - dt);
		this.spread = Math.max(0, this.spread - dt * 2.8);
		if (this.reloading) {
			this.reloadTimer -= dt;
			if (this.reloadTimer <= 0) { this.reloading = false; this.reloadTimer = 0; this.ammo = this.magSize; }
		}
		this.equipProgress = Math.min(1, this.equipProgress + dt * 3.6);
		this.attackTimer = Math.max(0, this.attackTimer - wdt);
		let p = this.attackTimer > 0 ? 1 - this.attackTimer / this.attackDuration : 0;
		// The frame of contact shows the contact itself, not a point somewhere past it.
		const meets = this.equipped === "bat" ? SWING.contact : SAW_CONTACT;
		if (!this.contactDone && p >= meets) { p = meets; this.attackTimer = this.attackDuration * (1 - meets); }
		this.leanIn(p, meets, dt);

		const eq = this.equipped, busy = p > 0 || this.charging || this.reloading || this.sinceShot < 0.35;
		const ads = this.ads.step(this.aiming && eq && !this.reloading ? 1 : 0, dt);
		const sprint = clamp(this.sprint.step(m.sprinting && !busy && !this.aiming ? 1 : 0, dt), 0, 1.1);
		const wall = clamp(this.wall.step(eq && p === 0 ? clamp((eq === "gun" ? 0.98 : 0.9) - m.wallDistance, 0, 0.4) / 0.4 : 0, dt), 0, 1);

		// Body motion: the hands lag behind the look, overshoot a stop, and swing with the gait.
		const free = 1 - 0.82 * ads, calm = 0.3 + 0.7 * m.comfort;
		const lagY = this.lagYaw.step(clamp(m.yawRate * 0.018, -0.13, 0.13), dt) * free * calm;
		const lagP = this.lagPitch.step(clamp(m.pitchRate * 0.015, -0.1, 0.1), dt) * free * calm;
		const dx = this.driftX.step(clamp(-m.velRight * 0.0056, -0.02, 0.02), dt) * free * calm;
		const dy = this.driftY.step(clamp(-m.velUp * 0.006, -0.03, 0.03), dt) * free * calm;
		const dz = this.driftZ.step(clamp(m.velForward * 0.003, -0.012, 0.022), dt) * free * calm;
		const g = m.gait * m.comfort * (1 - 0.86 * ads) * (1 + 0.7 * sprint);
		const swing = Math.sin(m.step * Math.PI - 0.35), bob = -Math.cos(m.step * Math.PI * 2 - 0.95);
		const drift = (1 - 0.7 * ads) * m.comfort * (1 + 1.6 * m.exertion);
		const t = this.clock;
		const rx = -lagP + (Math.sin(t * 0.9) * 0.0035 + m.breath * 0.0025) * drift + bob * 0.006 * g + m.dip * 0.5 * free + m.strike * 0.0035 * g;
		const ry = -lagY + Math.sin(t * 0.63 + 1) * 0.004 * drift + swing * 0.011 * g;
		const rz = -lagY * 0.55 - dx * 1.6 + swing * 0.017 * g;
		this.euler.set(rx, ry, rz);
		const root = this.viewRoot;
		root.quaternion.setFromEuler(this.euler);
		// Turn about the hands, not about the eye.
		root.position.copy(PIVOT).applyQuaternion(root.quaternion).negate().add(PIVOT);
		root.position.x += dx + lagY * 0.16 + swing * 0.0085 * g;
		root.position.y += dy - lagP * 0.12 + bob * 0.0062 * g + m.breath * 0.0011 * drift + clamp(m.dip, -0.15, 0.03) * 0.3 * free + m.strike * 0.0022 * g;
		root.position.z += dz;

		this.sinceShot += dt;
		const kz = this.kickZ.step(0, dt), kp = this.kickPitch.step(0, dt), kr = this.kickRoll.step(0, dt);
		if (eq === "gun") this.poseGun(ads, sprint, wall, kz, kp, kr);
		else if (eq === "bat") this.poseBat(p, ads, sprint, wall, kp);
		else if (eq === "saw") this.poseSaw(p, ads, sprint, wall, kp);

		if (eq) {
			// Draw: up from the hip with a small settle at the end.
			const u = 1 - this.equipProgress, drop = u * u * (1 + 0.5 * u);
			this.pos.y -= drop * 0.3;
			this.quat.premultiply(this.qa.setFromAxisAngle(this.va.set(1, 0, 0), -drop * 0.7));
			if (this.takeTime >= 0) this.poseTake(eq, dt);
			const model = this.models[eq];
			model.quaternion.copy(this.quat);
			if (eq === "bat") model.position.copy(this.pos).sub(this.va.set(0, BAT_HANDLE_Y * VIEW_SCALE.bat, 0).applyQuaternion(this.quat));
			else model.position.copy(this.pos);
		}
		this.poseArms(eq, ads, sprint);

		this.armDt = dt;
		const landedLastFrame = this.sinceContact === 0;
		this.sinceContact += dt;
		if (landedLastFrame && !this.struck) this.strikeBuilding();
		if (p > 0 && !this.contactDone && p >= meets) {
			this.contactDone = true;
			this.struck = false;
			this.sinceContact = 0;
			// A hit on someone calls spawnImpactSparks from here, and that stops the weapon.
			for (const fn of this.contactQueue.splice(0)) fn();
		}

		if (!this.ejected && this.sinceShot >= EJECT_AT) { this.ejected = true; this.ejectShell(); }
		this.updateFlash(dt);
		this.fx.update(dt);
	}

	/** The body goes with a stroke that has a target, and towards the rack. */
	private leanIn(p: number, meets: number, dt: number): void {
		const m = playerMotion;
		let want = 0;
		if (this.takeTime >= 0) want = clamp(this.takeTime / TAKE.reach, 0, 1) * (this.takeTime < TAKE.grip ? 0.5 : 0) * m.comfort;
		else if (this.target && p > 0) want = p <= meets ? this.lungeTo * smooth01(p / meets) : p < 0.62 ? this.lungeTo : 0;
		want = Math.min(want, Math.max(0, m.wallDistance + m.lunge - 0.3));
		m.lunge += (want - m.lunge) * (1 - Math.exp(-(want > m.lunge ? 34 : 9) * dt));
		if (m.lunge < 0.0005) m.lunge = 0;
	}

	/** A world point as a direction and distance in the frame of the hands. */
	private inHands(world: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
		out.copy(world).sub(this.camera.position).applyQuaternion(this.qa.copy(this.camera.quaternion).invert());
		return out.sub(this.viewRoot.position).applyQuaternion(this.qa.copy(this.viewRoot.quaternion).invert());
	}

	/** Reach to the peg, close the hand, pull the weapon to the body. It starts exactly where it hung. */
	private poseTake(eq: WeaponKind, dt: number): void {
		this.takeTime += dt;
		const t = this.takeTime;
		if (t >= TAKE.end) { this.takeTime = -1; return; }
		const scale = this.vc, pos = this.takePos, q = this.takeQuat;
		this.rackPose.decompose(pos, q, scale);
		this.inHands(pos, pos);
		q.premultiply(this.qb.copy(this.camera.quaternion).multiply(this.viewRoot.quaternion).invert());
		// The rack shows the weapons larger than life. Nearer and at true size gives the same picture, within reach of an arm.
		pos.multiplyScalar(VIEW_SCALE[eq] / scale.x);
		if (eq === "bat") pos.add(this.va.set(0, BAT_HANDLE_Y * VIEW_SCALE.bat, 0).applyQuaternion(q));
		// Off the peg first, then home.
		pos.y += 0.035 * smooth01((t - TAKE.reach) / 0.07);
		const u = smooth01((t - TAKE.grip) / (TAKE.end - TAKE.grip));
		this.pos.lerpVectors(pos, this.va.copy(this.pos), u);
		this.quat.copy(q.slerp(this.qb.copy(this.quat), u));
	}

	/** Hit-stop and rebound. */
	private stopOnTarget(): void {
		const bat = this.equipped === "bat";
		this.struck = true;
		this.weaponHold = bat ? (this.heavySwing ? 0.085 : 0.055) : 0.035;
		this.kickPitch.kick(bat ? 0.13 : 0.05);
	}

	/** One frame after contact: nobody was hit, so the building may be. */
	private strikeBuilding(): void {
		const l = playerMotion.layout;
		if (!l) return;
		const o = this.camera.position, d = this.vb.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
		const hit = raycastLayout(l, o.x, o.y, o.z, d.x, d.y, d.z, this.equipped === "bat" ? 1.35 : 1.0);
		if (!hit) return;
		this.hitSurface(this.va.set(hit.x, hit.y, hit.z), this.vc.set(hit.nx, hit.ny, hit.nz), hit.surface, this.heavySwing ? 0.9 : 0.55, false);
		this.stopOnTarget();
	}

	private updateFlash(dt: number): void {
		const on = this.flashLeft > 0;
		this.flash.visible = on;
		const k = this.flashLeft / FLASH_FRAMES;
		this.muzzleLight.intensity = on ? 1.1 * k * k : 0;
		if (on) {
			this.flashMat.uniforms.uPower!.value = k > 0.6 ? 1.25 : 0.5;
			this.flash.scale.setScalar(k > 0.6 ? 1 : 1.2);
			this.flashLeft--;
		}
		if (this.tracerFrames > 0) this.tracerFrames--;
		else this.tracer.visible = false;
		// A warm barrel keeps smoking for a moment, more after quick fire.
		this.barrelHeat = Math.max(0, this.barrelHeat - dt * 0.55);
		this.wispTimer -= dt;
		if (this.equipped === "gun" && this.barrelHeat > 0.12 && this.sinceShot > 0.12 && this.wispTimer <= 0) {
			this.wispTimer = 0.055;
			this.fx.puff(this.getMuzzleWorldPos(this.va), this.vb.set((Math.random() - 0.5) * 0.03, 0.22, (Math.random() - 0.5) * 0.03), 0.012, 0.06, 0.8, 0.13 * Math.min(1, this.barrelHeat), 0xdadcda);
		}
	}

	private poseGun(ads: number, sprint: number, wall: number, kz: number, kp: number, kr: number): void {
		this.pos.set(...GUN_REST.pos);
		this.quat.setFromEuler(this.euler.set(...GUN_REST.rot));
		this.lerpPose(GUN_ADS, clamp(ads, 0, 1));
		this.lerpPose(GUN_SPRINT, smooth01(sprint));
		this.lerpPose(GUN_WALL, wall * (1 - 0.6 * ads));
		const r = this.reloading ? 1 - this.reloadTimer / this.reloadDuration : 0;
		if (this.reloading) this.lerpPose(GUN_RELOAD, smooth01(r / 0.13) * smooth01((1 - r) / 0.14));
		// The magazine seats with a push up into the grip.
		const seat = this.reloading ? Math.exp(-Math.pow((r - RELOAD.seated) / 0.028, 2)) : 0;
		this.pos.y += seat * 0.012 + kp * 0.06;
		this.pos.z += kz;
		this.quat.multiply(this.qa.setFromEuler(this.euler.set(kp + seat * 0.05, 0, kr)));

		const s = this.sinceShot;
		let back = s < 0.024 ? Math.sin((s / 0.024) * Math.PI * 0.5) : s < 0.038 ? 1 : s < 0.085 ? 1 - smooth01((s - 0.038) / 0.047) : 0;
		if (this.reloading) {
			// Locked open if the last round is gone. Then the hand pulls the slide home and lets it fly.
			const locked = this.reloadFromEmpty && s > 0.024 ? 0.88 : back;
			const pull = smooth01((r - RELOAD.reach) / (RELOAD.pulled - RELOAD.reach));
			back = r < RELOAD.release ? locked + (1 - locked) * pull : Math.max(0, 1 - (r - RELOAD.release) / 0.022);
			if (r > RELOAD.release && !this.slideReleased) { this.slideReleased = true; this.kickPitch.kick(-0.03); this.kickZ.kick(-0.006); }
		}
		this.slide.position.z = back * SLIDE_TRAVEL;
	}

	private poseBat(p: number, ads: number, sprint: number, wall: number, kp: number): void {
		this.pos.set(...BAT_REST.grip);
		this.quat.setFromUnitVectors(UP, this.va.set(...BAT_REST.dir).normalize());
		this.batAt(BAT_READY, clamp(ads, 0, 1));
		this.batAt(BAT_SPRINT, smooth01(sprint));
		this.batAt(BAT_WALL, wall);
		if (this.charging) {
			const c = this.getChargeRatio();
			this.batAt(BAT_WINDUP, smooth01(c * 1.6));
			if (c > 0.4) this.pos.x += Math.sin(this.clock * 47) * 0.0016 * c;
		} else if (p > 0) {
			if (p < SWING.follow) {
				const w = smooth01((p - this.swingStart) / Math.max(0.001, SWING.windup - this.swingStart));
				this.pos.copy(this.swingFrom.pos);
				this.quat.copy(this.swingFrom.quat);
				this.batAt(BAT_WINDUP, w * this.windupDepth);
				if (p > SWING.windup) {
					// The hips lead and the barrel whips through: slow start, greatest speed at contact.
					const u = (p - SWING.windup) / (SWING.contact - SWING.windup);
					this.batAt(BAT_CONTACT, Math.min(1, Math.pow(u, 2.2)));
				}
				if (this.target) this.batMeets(clamp((p - SWING.windup) / (SWING.contact - SWING.windup), 0, 1), p);
				else if (p > SWING.contact) this.batAt(BAT_FOLLOW, Math.pow((p - SWING.contact) / (SWING.follow - SWING.contact), 0.85));
			} else {
				// Momentum carries the bat round, then the arms bring it home.
				if (this.target) { this.batHome(p); this.quat.premultiply(this.qa.setFromAxisAngle(this.va.set(1, 0, 0), kp)); return; }
				const home = smooth01((p - SWING.end) / (1 - SWING.end));
				const px = this.vb.copy(this.pos), qx = this.swingFrom.quat.copy(this.quat);
				this.pos.set(...BAT_FOLLOW.grip);
				this.quat.setFromUnitVectors(UP, this.va.set(...BAT_FOLLOW.dir).normalize());
				const u = clamp((p - SWING.follow) / (SWING.end - SWING.follow), 0, 1);
				this.batAt(BAT_END, 1 - (1 - u) * (1 - u));
				this.pos.lerp(px, home);
				this.quat.slerp(qx, home);
			}
		}
		this.quat.premultiply(this.qa.setFromAxisAngle(this.va.set(1, 0, 0), kp));
	}

	/** Bends the arc so that the barrel lies on the target at contact, then lets it bounce back. */
	private batMeets(u: number, p: number): void {
		const ray = this.inHands(this.target!, this.ray).normalize(), grip = this.takePos.set(clamp(0.13 + ray.x * 0.5, -0.05, 0.26), -0.21 + ray.y * 0.12, -0.50);
		const along = ray.dot(grip), root = along * along - grip.lengthSq() + SWEET_SPOT * SWEET_SPOT;
		const dir = this.ve.copy(ray).multiplyScalar(along + Math.sqrt(Math.max(0, root))).sub(grip).normalize();
		// After contact the barrel springs back the way it came.
		const back = p > SWING.contact ? Math.sin(clamp((p - SWING.contact) / (SWING.follow - SWING.contact), 0, 1) * Math.PI * 0.5) : 0;
		dir.applyAxisAngle(this.va.set(0, 1, 0), -back * (this.heavySwing ? 0.38 : 0.55)).applyAxisAngle(this.va.set(1, 0, 0), back * 0.22);
		grip.x += back * 0.05; grip.z += back * 0.05;
		const w = Math.pow(u, 2.2);
		// Undo the general contact pose in the last part of the arc.
		this.pos.lerp(grip, smooth01(w));
		this.quat.slerp(this.qb.setFromUnitVectors(UP, dir), smooth01(w));
		if (p >= SWING.contact) { this.swingEnd.pos.copy(this.pos); this.swingEnd.quat.copy(this.quat); }
	}

	private batHome(p: number): void {
		const u = smooth01((p - SWING.follow) / (0.92 - SWING.follow));
		this.pos.lerpVectors(this.swingEnd.pos, this.va.copy(this.pos), u);
		this.quat.copy(this.qb.copy(this.swingEnd.quat).slerp(this.quat, u));
	}

	/** The blade is laid across the body with its teeth on it, and pulled back over its length. */
	private sawAcross(p: number): void {
		const ray = this.inHands(this.target!, this.ray).normalize(), tilt = 0.22 * this.comboFlip;
		const x = this.ve.set(-0.80, tilt, -0.52).normalize();
		const y = this.vb.copy(ray).negate().add(this.va.set(0, 0.75, 0));
		y.addScaledVector(x, -y.dot(x)).normalize();
		const z = this.vc.crossVectors(x, y);
		this.qb.setFromRotationMatrix(this.basis.makeBasis(x, y, z));
		const drawn = smooth01((p - SAW_CONTACT) / (SAW_DRAWN - SAW_CONTACT));
		// Part of the blade on the target, measured from the middle: heel first, tip last.
		const part = -0.02 + 0.27 * drawn, touch = this.takePos.copy(ray).multiplyScalar(0.74);
		touch.addScaledVector(x, -part * VIEW_SCALE.saw).addScaledVector(y, 0.02);
		// It comes down on the body from above and from the right.
		const near = smooth01((p - 0.16) / (SAW_CONTACT - 0.16));
		touch.addScaledVector(this.va.set(0.10, 0.16, 0.05), 1 - near);
		const w = near * (1 - smooth01((p - SAW_DRAWN) / (0.98 - SAW_DRAWN)));
		this.pos.lerp(touch, w);
		this.quat.slerp(this.qb, w);
	}

	private poseSaw(p: number, ads: number, sprint: number, wall: number, kp: number): void {
		this.pos.set(...SAW_REST.pos);
		this.quat.setFromEuler(this.euler.set(...SAW_REST.rot));
		this.lerpPose(SAW_ADS, clamp(ads, 0, 1));
		this.lerpPose(SAW_SPRINT, smooth01(sprint));
		this.lerpPose(SAW_WALL, wall);
		if (p > 0) {
			// Draw back, slash across, return: the side changes with every stroke.
			const f = this.target ? 1 : this.comboFlip;
			const back = smooth01(p / 0.24) * (1 - smooth01((p - 0.24) / 0.2));
			const cut = this.target ? 0 : smooth01((p - 0.24) / 0.26) * (1 - smooth01((p - 0.58) / 0.42));
			this.pos.x += back * 0.07 * f - cut * 0.17 * f;
			this.pos.y += back * 0.07 - cut * 0.02;
			this.pos.z += back * 0.05 - cut * 0.13;
			this.quat.premultiply(this.qa.setFromEuler(this.euler.set(back * 0.28 - cut * 0.22, -back * 0.3 * f + cut * 0.55 * f, -back * 0.35 * f + cut * 0.5 * f)));
			if (this.target) this.sawAcross(p);
		}
		this.quat.premultiply(this.qa.setFromAxisAngle(this.va.set(1, 0, 0), kp));
	}

	private poseArms(eq: WeaponKind | null, ads: number, sprint: number): void {
		const L = this.leftArm, R = this.rightArm;
		L?.blend(this.armDt);
		R?.blend(this.armDt);
		if (!L || !R) return;
		const at = this.va, up = this.vb, fwd = this.vc, q = this.quat;
		R.group.visible = L.group.visible = true;
		if (eq !== "gun") this.magazine.visible = false;
		if (eq === "bat") {
			up.copy(UP).applyQuaternion(q);
			// Top hand right, bottom hand left, thumbs towards the barrel. Both arms come from the chest.
			at.copy(this.pos).addScaledVector(up, 0.044);
			R.hold("bat", at, up, fwd.copy(at).sub(ELBOW_R), ELBOW_R, this.reachFor(at));
			at.copy(this.pos).addScaledVector(up, -0.046);
			this.joinHand(at);
			L.hold("bat", at, up, fwd.copy(at).sub(ELBOW_L), ELBOW_L);
			return;
		}
		if (eq) {
			const h = eq === "gun" ? GUN_HANDLE : SAW_HANDLE;
			up.copy(h.up).applyQuaternion(q);
			fwd.copy(h.forward).applyQuaternion(q);
			at.copy(h.at).multiplyScalar(VIEW_SCALE[eq]).applyQuaternion(q).add(this.pos);
			// On the wall the weapon lies across the view: the hand comes from the body and turns with the pull.
			if (this.takeTime >= 0) fwd.lerp(this.vd.copy(at).sub(ELBOW_R).normalize(), 1 - smooth01((this.takeTime - TAKE.grip) / (TAKE.end - TAKE.grip)));
			R.hold(eq, at, up, fwd, ELBOW_R, this.reachFor(at));
			if (eq === "saw") { L.group.visible = false; return; }
			this.poseSupportHand(L, sprint);
			return;
		}
		// Empty hands stay below the view, swing up with a run, and reach out to use something.
		const s = Math.sin(playerMotion.step * Math.PI) * playerMotion.gait * playerMotion.comfort;
		const reach = this.interactTimer > 0 ? Math.sin((1 - this.interactTimer / 0.48) * Math.PI) : 0;
		const run = smooth01(sprint) * 0.13;
		up.set(-0.55, 0.83, 0.05);
		R.hold("relaxed", at.set(0.25 - reach * 0.09, -0.50 + run + s * 0.045 + reach * 0.27, -0.40 - s * 0.06 - reach * 0.2), up, fwd.set(-0.12, 0.25 + run * 2, -1), this.vd.copy(ELBOW_R).setY(-0.6 + reach * 0.12));
		up.set(0.55, 0.83, 0.05);
		L.hold("relaxed", at.set(-0.25, -0.50 + run - s * 0.045, -0.40 + s * 0.06), up, fwd.set(0.12, 0.25 + run * 2, -1), this.vd.copy(ELBOW_L).setY(-0.6));
	}

	/** Light the hands from a probe of the room that the player stands in. Without one, a generic office is used. */
	setEnvironment(map: THREE.Texture, intensity = 1): void {
		this.viewScene.environment = map;
		this.viewScene.environmentIntensity = intensity;
	}

	/**
	 * With the path tracer on, the overlay gets its light and reflections from the volume like everything else.
	 * The studio lights and the generic reflections are only for the fallback. The muzzle light always stays.
	 */
	setTracedLighting(on: boolean): void {
		if (on === this.traced) return;
		this.traced = on;
		if (on) {
			this.viewScene.remove(...this.studioLights);
			this.viewScene.environment = null;
		} else this.viewScene.add(...this.studioLights);
	}

	private ensureEnvironment(renderer: THREE.WebGLRenderer): void {
		if (this.traced || this.viewScene.environment) return;
		const target = officeEnvironment(renderer);
		this.disposables.push(target);
		this.setEnvironment(target.texture);
	}

	/** While the hand is on its way to the rack: how open it is. Moves `at` along the way. */
	private reachFor(at: THREE.Vector3): boolean {
		if (this.takeTime < 0 || this.takeTime >= TAKE.reach) return false;
		at.lerp(this.vd.set(0.24, -0.46, -0.36), 1 - smooth01(this.takeTime / TAKE.reach));
		return this.takeTime < TAKE.reach * 0.8;
	}

	/** The other hand stays low until the weapon arrives. */
	private joinHand(at: THREE.Vector3): void {
		if (this.takeTime >= 0) at.lerp(this.vd.set(-0.24, -0.52, -0.36), 1 - smooth01((this.takeTime - TAKE.grip) / (TAKE.end - TAKE.grip)));
	}

	/** The left hand steadies the gun, changes the magazine, works the slide, and hangs back in a sprint. */
	private poseSupportHand(L: HandRig, sprint: number): void {
		const q = this.quat, at = this.va, up = this.vb, fwd = this.vc, h = GUN_HANDLE;
		const r = this.reloading ? 1 - this.reloadTimer / this.reloadDuration : -1;
		const gun = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).applyQuaternion(q).add(this.pos);
		// On the grip: over the fingers of the firing hand.
		const onGrip = gun(-0.002, h.at.y - 0.012, h.at.z - 0.008, at);
		up.copy(h.up).applyQuaternion(q);
		fwd.set(0.34, h.forward.y, h.forward.z).applyQuaternion(q);
		const mag = this.magazine;
		mag.visible = false;
		if (r < 0) {
			onGrip.lerp(this.vd.set(-0.18, -0.55, -0.30), smooth01(sprint));
			this.joinHand(onGrip);
			L.hold("support", at, up, fwd, ELBOW_L);
			return;
		}
		// Seated centre of the magazine in the grip, and the direction in which it leaves.
		const seat = gun(0, h.at.y - 0.022, h.at.z + 0.0055, this.magSeat), axis = this.magAxis.copy(h.up).applyQuaternion(q);
		if (r >= RELOAD.out && r < RELOAD.entry - 0.06) {
			// The old one slides out of the well, then falls free.
			const t = (r - RELOAD.out) * this.reloadDuration, out = Math.min(MAG_TRAVEL, 0.35 * t + 4.9 * t * t);
			const free = Math.max(0, t - 0.127);
			mag.position.copy(seat).addScaledVector(axis, -out);
			mag.position.y -= 0.9 * free + 4.9 * free * free;
			mag.quaternion.copy(q).multiply(this.qa.setFromAxisAngle(this.vd.set(1, 0, 0), free * 2.2));
			mag.visible = mag.position.y > -0.5;
		}
		if (r < RELOAD.fetch) {
			at.lerp(this.vd.set(-0.17, -0.50, -0.33), smooth01(r / RELOAD.fetch));
			L.hold("support", at, up, fwd, ELBOW_L);
		} else if (r < RELOAD.seated + 0.04) {
			// The new one comes up from the belt in the fist, lines up with the well, and is pushed home.
			const lift = smooth01((r - RELOAD.fetch) / (RELOAD.entry - RELOAD.fetch)), push = smooth01((r - RELOAD.entry) / (RELOAD.seated - RELOAD.entry));
			const target = this.vd.copy(seat).addScaledVector(axis, -MAG_TRAVEL * (1 - push));
			this.magPos.set(-0.17, -0.50, -0.33).lerp(target, lift);
			if (r > RELOAD.fetch + 0.1) {
				mag.position.copy(this.magPos);
				mag.quaternion.copy(q);
				mag.visible = push < 0.98;
			}
			at.copy(this.magPos).addScaledVector(axis, -0.042);
			L.hold("magazine", at, up, fwd, ELBOW_L);
		} else {
			// Over the top of the slide, pull, let go, and back to the grip.
			const reach = smooth01((r - RELOAD.seated - 0.04) / (RELOAD.reach - RELOAD.seated - 0.04)), home = smooth01((r - RELOAD.release - 0.015) / (RELOAD.home - RELOAD.release - 0.015));
			const top = gun(0, 0.0445, 0.046 + this.slide.position.z, this.vd);
			if (r > RELOAD.release) top.addScaledVector(axis, 0.03 * smooth01((r - RELOAD.release) / 0.03));
			if (home > 0.45) {
				at.lerpVectors(top, onGrip.clone(), home);
				L.hold("support", at, up, fwd, ELBOW_L);
				return;
			}
			this.magPos.copy(seat).addScaledVector(axis, -0.042).x -= 0.05 * Math.sin(reach * Math.PI);
			const grip = onGrip.clone();
			at.lerpVectors(this.magPos, top, reach).lerp(grip, home);
			up.lerp(this.magPos.set(0, 0, 1).applyQuaternion(q), reach).normalize();
			// From the lower left with the fingers over the top, so that the arm stays clear of the sights.
			fwd.lerp(this.magPos.set(0.5, 0.86, 0).applyQuaternion(q), reach).normalize();
			L.hold(reach < 0.35 ? "magazine" : "slide", at, up, fwd, ELBOW_L);
		}
	}

	/** Render depth-cleared first-person arms & weapon overlay on top of the post-processed scene. */
	renderOverlay(renderer: THREE.WebGLRenderer): void {
		if (this.viewCamera.fov !== this.camera.fov || this.viewCamera.aspect !== this.camera.aspect) {
			this.viewCamera.fov = this.camera.fov;
			this.viewCamera.aspect = this.camera.aspect;
			this.viewCamera.updateProjectionMatrix();
		}
		this.ensureEnvironment(renderer);
		const prevAuto = renderer.autoClear;
		renderer.autoClear = false;
		renderer.clearDepth();
		renderer.render(this.viewScene, this.viewCamera);
		renderer.autoClear = prevAuto;
	}

	prewarm(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
		this.ensureEnvironment(renderer);
		const vis = WEAPON_KINDS.map((k) => this.models[k].visible);
		for (const k of WEAPON_KINDS) this.models[k].visible = true;
		this.flash.visible = this.magazine.visible = true;
		this.fx.setAllVisible(true);
		renderer.compile(scene, camera);
		renderer.compile(this.viewScene, this.viewCamera);
		this.fx.setAllVisible(false);
		this.flash.visible = this.magazine.visible = false;
		WEAPON_KINDS.forEach((k, i) => { this.models[k].visible = vis[i]!; });
	}

	dispose(): void {
		this.stopHands?.();
		this.contactQueue.length = 0;
		this.viewScene.remove(this.viewRoot);
		this.scene.remove(this.fx.group);
		for (const d of this.disposables) d.dispose();
	}
}
