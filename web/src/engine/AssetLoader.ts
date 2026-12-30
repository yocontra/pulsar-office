import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { smoothBody } from "./characters/SmoothBody.ts";
import { applyShade, unpackShade, type ShadeTable } from "./gi/BodyShade.ts";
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

export async function loadOfficeAssets(
	renderer: THREE.WebGLRenderer,
	onProgress?: (pct: number, label: string) => void,
): Promise<OfficeAssets> {
	const base = makeLoaderBase();
	const draco = new DRACOLoader();
	draco.setDecoderPath(`${base}draco/`);
	draco.preload();
	const gltfLoader = new GLTFLoader();
	gltfLoader.setDRACOLoader(draco);
	const texLoader = new THREE.TextureLoader();
	const hdrLoader = new HDRLoader();

	const maxAniso = renderer.capabilities.getMaxAnisotropy();

	let completed = 0;
	// 1 HDRI + 20 GLBs + 3 PBR texture sets + 4 paintings
	const total = 28;
	const tick = (label: string) => {
		completed++;
		onProgress?.(Math.min(100, Math.round((completed / total) * 100)), label);
	};

	/** Light per vertex for the workers. Without the file they are lit as before. */
	const loadShade = async (): Promise<ShadeTable | null> => {
		try {
			const res = await fetch(`${base}models/body-shade.bin`);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			return unpackShade(await res.arrayBuffer());
		} catch (err) {
			console.warn("[office] body shade not loaded", err);
			return null;
		}
	};
	const loadGlb = async (rel: string): Promise<GLTF | null> => {
		try {
			const g = await gltfLoader.loadAsync(`${base}${rel}`);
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
			tick(rel);
			return g;
		} catch (err) {
			console.warn(`[office] failed to load GLB ${rel}:`, err);
			tick(rel);
			return null;
		}
	};

	const loadTex = async (rel: string, isColor: boolean): Promise<THREE.Texture | undefined> => {
		try {
			const t = await texLoader.loadAsync(`${base}${rel}`);
			t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
			t.wrapS = THREE.RepeatWrapping;
			t.wrapT = THREE.RepeatWrapping;
			t.anisotropy = maxAniso;
			return t;
		} catch {
			return undefined;
		}
	};

	const loadSet = async (folder: string, hasAlbedo = true): Promise<PbrTextureSet> => {
		const [albedo, normal, roughness] = await Promise.all([
			hasAlbedo ? loadTex(`textures/${folder}/albedo.jpg`, true) : Promise.resolve(undefined),
			loadTex(`textures/${folder}/normal.jpg`, false),
			loadTex(`textures/${folder}/roughness.jpg`, false),
		]);
		tick(`textures/${folder}`);
		return { albedo, normal, roughness };
	};

	const loadSurfaces = async (): Promise<SurfaceTextures> => {
		const [ceiling, paint, carpet, terrazzo, macro] = await Promise.all([
			loadTex("textures/surfaces/ceiling.jpg", false),
			loadTex("textures/surfaces/paint.jpg", false),
			loadTex("textures/surfaces/carpet.jpg", false),
			loadTex("textures/surfaces/terrazzo.jpg", true),
			loadTex("textures/surfaces/macro.jpg", false),
		]);
		tick("textures/surfaces");
		return { ceiling, paint, carpet, terrazzo, macro };
	};

	const loadEnv = async (): Promise<THREE.Texture | null> => {
		try {
			const hdr = await hdrLoader.loadAsync(`${base}textures/hdri/office-env.hdr`);
			hdr.mapping = THREE.EquirectangularReflectionMapping;
			const pmrem = new THREE.PMREMGenerator(renderer);
			pmrem.compileEquirectangularShader();
			const env = pmrem.fromEquirectangular(hdr).texture;
			hdr.dispose();
			pmrem.dispose();
			tick("office-env.hdr");
			return env;
		} catch (err) {
			console.warn("[office] failed to load HDRI:", err);
			tick("office-env.hdr");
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
		bodyShade,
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
		loadGlb("models/dasher-terminal.glb"),
		loadGlb("models/diamond-desk.glb"),
		loadGlb("models/office-chair.glb"),
		loadGlb("models/reception-desk.glb"),
		loadGlb("models/boss-desk.glb"),
		loadGlb("models/weapon-bat.glb"),
		loadGlb("models/weapon-saw.glb"),
		loadGlb("models/weapon-gun.glb"),
		loadGlb("models/fp-arms.glb"),
		loadGlb("models/refiner-0.glb"),
		loadGlb("models/refiner-1.glb"),
		loadGlb("models/refiner-2.glb"),
		loadGlb("models/refiner-3.glb"),
		loadGlb("models/refiner-4.glb"),
		loadGlb("models/refiner-5.glb"),
		loadGlb("models/refiner-6.glb"),
		loadGlb("models/refiner-7.glb"),
		loadShade(),
		loadSurfaces(),
		loadSet("walnut", true),
		loadSet("metal", true),
		loadTex("textures/paintings/painting-coastal.jpg", true).then((t) => {
			tick("painting-coastal");
			return t ?? null;
		}),
		loadTex("textures/paintings/painting-courtyard.jpg", true).then((t) => {
			tick("painting-courtyard");
			return t ?? null;
		}),
		loadTex("textures/paintings/painting-horizon.jpg", true).then((t) => {
			tick("painting-horizon");
			return t ?? null;
		}),
		loadTex("textures/paintings/painting-still-life.jpg", true).then((t) => {
			tick("painting-still-life");
			return t ?? null;
		}),
		loadGlb("models/scan-plant.glb"),
		loadGlb("models/scan-coffee.glb"),
		loadGlb("models/scan-lounge-chair.glb"),
	]);

	draco.dispose();

	const refiners = [refiner0, refiner1, refiner2, refiner3, refiner4, refiner5, refiner6, refiner7];
	if (bodyShade) refiners.forEach((g, i) => { if (g) applyShade(g.scene, i, bodyShade); });
	// After the stored light: it belongs to the vertices of the file, and the new vertices take the middle of it.
	for (const g of refiners) if (g) smoothBody(g.scene);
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
