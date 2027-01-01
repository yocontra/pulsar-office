import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { loadMotion } from "./characters/MotionClips.ts";
import { smoothBody } from "./characters/SmoothBody.ts";
import { applyShade, unpackShade, type ShadeTable } from "./gi/BodyShade.ts";
import { AssetProgressTracker, type AssetProgressItem } from "./LoadProgress.ts";
import type { SurfaceTextures } from "./materials/surfaceShader.ts";

export interface PbrTextureSet {
	albedo?: THREE.Texture;
	normal?: THREE.Texture;
	roughness?: THREE.Texture;
	ao?: THREE.Texture;
}

export interface OfficeAssets {
	envMap: THREE.Texture | null;
	models: {
		dasherTerminal: GLTF | null;
		diamondDesk: GLTF | null;
		officeChair: GLTF | null;
		severanceDoor: GLTF | null;
		receptionDesk: GLTF | null;
		bossDesk: GLTF | null;
		weaponBat: GLTF | null;
		weaponSaw: GLTF | null;
		weaponGun: GLTF | null;
		fpArms: GLTF | null;
		refiners: Array<GLTF | null>;
		/** Poly Haven models, see scripts/blender/build_scans.py. Without them the built-in shapes stay. */
		scanPlant: GLTF | null;
		scanCoffee: GLTF | null;
		scanLoungeChair: GLTF | null;
	};
	textures: {
		/** Packed maps of the large planes, see assets-src/scripts/build_surface_maps.py. */
		surfaces: SurfaceTextures;
		walnut: PbrTextureSet;
		metal: PbrTextureSet;
		paintings: Array<THREE.Texture | null>;
	};
}

export interface LoadAssetsOptions {
	skipEnvMap?: boolean;
}

export function buildAssetManifest(skipEnvMap = false): AssetProgressItem[] {
	const items: AssetProgressItem[] = [];
	if (!skipEnvMap) {
		items.push({ id: "env", weightKb: 1600, label: "Building lighting environment" });
	}
	items.push(
		{ id: "shade", weightKb: 44, label: "Loading character shading" },
		{ id: "motion", weightKb: 264, label: "Loading character motion" },
		{ id: "dasher-terminal", weightKb: 138, label: "Loading office furniture" },
		{ id: "diamond-desk", weightKb: 180, label: "Loading office furniture" },
		{ id: "office-chair", weightKb: 149, label: "Loading office furniture" },
		{ id: "reception-desk", weightKb: 91, label: "Loading office furniture" },
		{ id: "boss-desk", weightKb: 144, label: "Loading office furniture" },
		{ id: "scan-plant", weightKb: 450, label: "Loading office furniture" },
		{ id: "scan-coffee", weightKb: 257, label: "Loading office furniture" },
		{ id: "scan-lounge-chair", weightKb: 257, label: "Loading office furniture" },
		{ id: "weapon-bat", weightKb: 32, label: "Loading tools & equipment" },
		{ id: "weapon-saw", weightKb: 89, label: "Loading tools & equipment" },
		{ id: "weapon-gun", weightKb: 133, label: "Loading tools & equipment" },
		{ id: "fp-arms", weightKb: 140, label: "Loading tools & equipment" },
		{ id: "refiner-0", weightKb: 1100, label: "Loading department staff" },
		{ id: "refiner-1", weightKb: 1200, label: "Loading department staff" },
		{ id: "refiner-2", weightKb: 1000, label: "Loading department staff" },
		{ id: "refiner-3", weightKb: 1400, label: "Loading department staff" },
		{ id: "refiner-4", weightKb: 1100, label: "Loading department staff" },
		{ id: "refiner-5", weightKb: 860, label: "Loading department staff" },
		{ id: "refiner-6", weightKb: 943, label: "Loading department staff" },
		{ id: "refiner-7", weightKb: 938, label: "Loading department staff" },
		{ id: "smooth-0", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-1", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-2", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-3", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-4", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-5", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-6", weightKb: 120, label: "Smoothing character models" },
		{ id: "smooth-7", weightKb: 120, label: "Smoothing character models" },
		{ id: "carpet", weightKb: 2100, label: "Loading architecture textures" },
		{ id: "ceiling", weightKb: 573, label: "Loading architecture textures" },
		{ id: "terrazzo", weightKb: 490, label: "Loading architecture textures" },
		{ id: "paint", weightKb: 294, label: "Loading architecture textures" },
		{ id: "macro", weightKb: 94, label: "Loading architecture textures" },
		{ id: "walnut/albedo", weightKb: 485, label: "Loading surface materials" },
		{ id: "walnut/normal", weightKb: 433, label: "Loading surface materials" },
		{ id: "walnut/roughness", weightKb: 544, label: "Loading surface materials" },
		{ id: "metal/albedo", weightKb: 611, label: "Loading surface materials" },
		{ id: "metal/normal", weightKb: 179, label: "Loading surface materials" },
		{ id: "metal/roughness", weightKb: 890, label: "Loading surface materials" },
		{ id: "painting-coastal", weightKb: 474, label: "Loading gallery artwork" },
		{ id: "painting-courtyard", weightKb: 444, label: "Loading gallery artwork" },
		{ id: "painting-horizon", weightKb: 563, label: "Loading gallery artwork" },
		{ id: "painting-still-life", weightKb: 452, label: "Loading gallery artwork" },
	);
	return items;
}

function makeLoaderBase(): string {
	// Works both at `/p/office/` and at `/` (when root UI)
	const base = import.meta.env.BASE_URL || "./";
	return base.endsWith("/") ? base : `${base}/`;
}

export function cloneTextureRepeat(
	tex: THREE.Texture | undefined,
	rx: number,
	ry: number,
): THREE.Texture | undefined {
	if (!tex) return undefined;
	const t = tex.clone();
	t.wrapS = THREE.RepeatWrapping;
	t.wrapT = THREE.RepeatWrapping;
	t.repeat.set(rx, ry);
	t.needsUpdate = true;
	return t;
}

/** The desk frame, partition trim and centre column: warm grey painted aluminium in place of a noisy dark metal scan. */
function paintDeskFrame(material: THREE.Material | THREE.Material[]) {
	const m = material as THREE.MeshStandardMaterial;
	if (!m.isMeshStandardMaterial) return;
	// Laminate and moulded plastic are even in colour. The painted maps looked like stained concrete.
	if (m.name === "DeskCream" || m.name === "CreamABS") {
		const desk = m.name === "DeskCream";
		m.map = m.roughnessMap = m.metalnessMap = m.aoMap = null;
		m.color.setRGB(desk ? 0.55 : 0.5, desk ? 0.53 : 0.46, desk ? 0.47 : 0.37);
		m.normalScale.setScalar(0.25);
		m.metalness = 0;
		m.roughness = desk ? 0.38 : 0.52;
		return;
	}
	if (!/^(BrassTrim|BrushedSteel|DarkSteel)$/.test(m.name)) return;
	m.map = m.normalMap = m.roughnessMap = m.metalnessMap = m.aoMap = null;
	const dark = m.name === "DarkSteel";
	m.color.setRGB(dark ? 0.07 : 0.36, dark ? 0.073 : 0.36, dark ? 0.07 : 0.335);
	m.metalness = 0;
	m.roughness = 0.46;
}

const yieldTask = () => new Promise<void>((r) => setTimeout(r, 0));

export async function loadOfficeAssets(
	renderer: THREE.WebGLRenderer,
	onProgress?: (pct: number, label: string, detail?: string) => void,
	options: LoadAssetsOptions = {},
): Promise<OfficeAssets> {
	const base = makeLoaderBase();
	const skipEnvMap = Boolean(options.skipEnvMap);
	const draco = new DRACOLoader();
	draco.setDecoderPath(`${base}draco/`);
	draco.setWorkerLimit(
		Math.min(4, (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4),
	);
	draco.preload();
	const gltfLoader = new GLTFLoader();
	gltfLoader.setDRACOLoader(draco);
	const texLoader = new THREE.TextureLoader();
	const hdrLoader = new HDRLoader();

	const maxAniso = renderer.capabilities.getMaxAnisotropy();

	const tracker = new AssetProgressTracker(buildAssetManifest(skipEnvMap), (snap) => {
		onProgress?.(Math.min(100, Math.round(snap.fraction * 1000) / 10), snap.label, snap.detail);
	});

	/** Light per vertex for the workers. Without the file they are lit as before. */
	const loadShade = async (): Promise<ShadeTable | null> => {
		try {
			const res = await fetch(`${base}models/body-shade.bin`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const table = unpackShade(await res.arrayBuffer());
			tracker.done("shade");
			return table;
		} catch (err) {
			console.warn("[office] body shade not loaded", err);
			tracker.done("shade");
			return null;
		}
	};

	const loadMotionTrack = async (): Promise<void> => {
		try {
			await loadMotion();
		} finally {
			tracker.done("motion");
		}
	};

	const loadGlb = async (id: string, rel: string): Promise<GLTF | null> => {
		try {
			const g = await gltfLoader.loadAsync(`${base}${rel}`, (ev) => {
				if (ev.lengthComputable && ev.total > 0) tracker.progress(id, ev.loaded / ev.total);
			});
			g.scene.traverse((obj) => {
				if ((obj as THREE.Mesh).isMesh) {
					const m = obj as THREE.Mesh;
					m.castShadow = true;
					m.receiveShadow = true;
					paintDeskFrame(m.material);
					// One transmissive material in view makes three.js draw the whole scene twice. Tinted, half-clear glass looks the same here.
					const glass = m.material as THREE.MeshPhysicalMaterial;
					if (glass.transmission > 0) {
						glass.transmission = 0;
						glass.thickness = 0;
						glass.transparent = true;
						glass.opacity = 0.82;
					}
				}
			});
			tracker.done(id);
			return g;
		} catch (err) {
			console.warn(`[office] failed to load GLB ${rel}:`, err);
			tracker.done(id);
			return null;
		}
	};

	const shadePromise = loadShade();
	let smoothQueue: Promise<void> = Promise.resolve();
	const loadRefiner = async (index: number): Promise<GLTF | null> => {
		const g = await loadGlb(`refiner-${index}`, `models/refiner-${index}.glb`);
		const smoothId = `smooth-${index}`;
		if (!g) {
			tracker.done(smoothId, "Smoothing character models");
			return null;
		}
		const task = smoothQueue.then(async () => {
			const shade = await shadePromise;
			if (shade) applyShade(g.scene, index, shade);
			await yieldTask();
			// After the stored light: it belongs to the vertices of the file, and the new vertices take the middle of it.
			smoothBody(g.scene);
			tracker.done(smoothId, "Smoothing character models");
		});
		smoothQueue = task.catch(() => {});
		await task;
		return g;
	};

	const loadTex = async (
		id: string,
		rel: string,
		isColor: boolean,
	): Promise<THREE.Texture | undefined> => {
		try {
			const t = await texLoader.loadAsync(`${base}${rel}`);
			t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
			t.wrapS = THREE.RepeatWrapping;
			t.wrapT = THREE.RepeatWrapping;
			t.anisotropy = maxAniso;
			tracker.done(id);
			return t;
		} catch {
			tracker.done(id);
			return undefined;
		}
	};

	const loadSet = async (folder: string, hasAlbedo = true): Promise<PbrTextureSet> => {
		const [albedo, normal, roughness] = await Promise.all([
			hasAlbedo
				? loadTex(`${folder}/albedo`, `textures/${folder}/albedo.jpg`, true)
				: Promise.resolve(undefined),
			loadTex(`${folder}/normal`, `textures/${folder}/normal.jpg`, false),
			loadTex(`${folder}/roughness`, `textures/${folder}/roughness.jpg`, false),
		]);
		return { albedo, normal, roughness };
	};

	const loadSurfaces = async (): Promise<SurfaceTextures> => {
		const [ceiling, paint, carpet, terrazzo, macro] = await Promise.all([
			loadTex("ceiling", "textures/surfaces/ceiling.jpg", false),
			loadTex("paint", "textures/surfaces/paint.jpg", false),
			loadTex("carpet", "textures/surfaces/carpet.jpg", false),
			loadTex("terrazzo", "textures/surfaces/terrazzo.jpg", true),
			loadTex("macro", "textures/surfaces/macro.jpg", false),
		]);
		return { ceiling, paint, carpet, terrazzo, macro };
	};

	const loadEnv = async (): Promise<THREE.Texture | null> => {
		if (skipEnvMap) return null;
		try {
			const hdr = await hdrLoader.loadAsync(`${base}textures/hdri/office-env.hdr`, (ev) => {
				if (ev.lengthComputable && ev.total > 0) tracker.progress("env", ev.loaded / ev.total);
			});
			hdr.mapping = THREE.EquirectangularReflectionMapping;
			const pmrem = new THREE.PMREMGenerator(renderer);
			pmrem.compileEquirectangularShader();
			const env = pmrem.fromEquirectangular(hdr).texture;
			hdr.dispose();
			pmrem.dispose();
			tracker.done("env");
			return env;
		} catch (err) {
			console.warn("[office] failed to load HDRI:", err);
			tracker.done("env");
			return null;
		}
	};

	const [
		envMap,
		dasherTerminal,
		diamondDesk,
		officeChair,
		receptionDesk,
		bossDesk,
		weaponBat,
		weaponSaw,
		weaponGun,
		fpArms,
		refiner0,
		refiner1,
		refiner2,
		refiner3,
		refiner4,
		refiner5,
		refiner6,
		refiner7,
		_motion,
		surfaces,
		walnut,
		metal,
		p0,
		p1,
		p2,
		p3,
		scanPlant,
		scanCoffee,
		scanLoungeChair,
	] = await Promise.all([
		loadEnv(),
		loadGlb("dasher-terminal", "models/dasher-terminal.glb"),
		loadGlb("diamond-desk", "models/diamond-desk.glb"),
		loadGlb("office-chair", "models/office-chair.glb"),
		loadGlb("reception-desk", "models/reception-desk.glb"),
		loadGlb("boss-desk", "models/boss-desk.glb"),
		loadGlb("weapon-bat", "models/weapon-bat.glb"),
		loadGlb("weapon-saw", "models/weapon-saw.glb"),
		loadGlb("weapon-gun", "models/weapon-gun.glb"),
		loadGlb("fp-arms", "models/fp-arms.glb"),
		loadRefiner(0),
		loadRefiner(1),
		loadRefiner(2),
		loadRefiner(3),
		loadRefiner(4),
		loadRefiner(5),
		loadRefiner(6),
		loadRefiner(7),
		loadMotionTrack(),
		loadSurfaces(),
		loadSet("walnut", true),
		loadSet("metal", true),
		loadTex("painting-coastal", "textures/paintings/painting-coastal.jpg", true).then((t) => t ?? null),
		loadTex("painting-courtyard", "textures/paintings/painting-courtyard.jpg", true).then((t) => t ?? null),
		loadTex("painting-horizon", "textures/paintings/painting-horizon.jpg", true).then((t) => t ?? null),
		loadTex("painting-still-life", "textures/paintings/painting-still-life.jpg", true).then((t) => t ?? null),
		loadGlb("scan-plant", "models/scan-plant.glb"),
		loadGlb("scan-coffee", "models/scan-coffee.glb"),
		loadGlb("scan-lounge-chair", "models/scan-lounge-chair.glb"),
	]);

	await shadePromise;
	draco.dispose();

	const refiners = [refiner0, refiner1, refiner2, refiner3, refiner4, refiner5, refiner6, refiner7];
	return {
		envMap,
		models: {
			dasherTerminal,
			diamondDesk,
			officeChair,
			severanceDoor: null,
			receptionDesk,
			bossDesk,
			weaponBat,
			weaponSaw,
			weaponGun,
			fpArms,
			refiners,
			scanPlant,
			scanCoffee,
			scanLoungeChair,
		},
		textures: {
			surfaces,
			walnut,
			metal,
			paintings: [p0, p1, p2, p3],
		},
	};
}
