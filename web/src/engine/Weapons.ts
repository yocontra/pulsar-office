import * as THREE from "three";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import type { OfficeAssets } from "./AssetLoader.ts";

const WEAPON_KINDS: WeaponKind[] = ["bat", "saw", "gun"];

/**
 * Offset from each Blender GLB origin to the frame the procedural meshes use, so the rack
 * and first-person pose tables below serve both. The bat GLB has its origin at the centre
 * of the grip; the procedural bat origin is 0.21 m above that, at the top of the grip.
 */
const GLB_FRAME_OFFSET: Record<WeaponKind, [number, number, number]> = {
	bat: [0, -0.21, 0],
	saw: [0, 0, 0],
	gun: [0, 0, 0],
};

/** First-person rest & ADS poses per weapon (camera space). */
const VIEW_POSE: Record<WeaponKind, { pos: [number, number, number]; rot: [number, number, number]; scale: number }> = {
	bat: { pos: [0.30, -0.26, -0.48], rot: [0.28, -0.24, 0.16], scale: 0.92 },
	saw: { pos: [0.27, -0.2, -0.64], rot: [0.05, Math.PI * 0.48, -0.06], scale: 0.9 },
	gun: { pos: [0.24, -0.21, -0.42], rot: [0.02, 0.04, 0], scale: 1.05 },
};
const ADS_POSE: Record<WeaponKind, { pos: [number, number, number]; rot: [number, number, number] }> = {
	bat: { pos: [0.38, -0.18, -0.40], rot: [0.45, -0.35, 0.35] },
	saw: { pos: [0.22, -0.16, -0.50], rot: [0.04, Math.PI * 0.48, -0.02] },
	gun: { pos: [0.04, -0.135, -0.35], rot: [0.0, 0.0, 0.0] },
};

/** Build a turned walnut baseball bat with ribbed leather grip and brass end cap. */
export function createBatMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponBat";

	const woodMat = new THREE.MeshStandardMaterial({
		color: 0x7a4a27,
		roughness: 0.42,
		metalness: 0.04,
	});
	const gripMat = new THREE.MeshStandardMaterial({
		color: 0x1a1c1e,
		roughness: 0.88,
		metalness: 0.05,
	});
	const brassMat = new THREE.MeshStandardMaterial({
		color: 0xc8a452,
		roughness: 0.24,
		metalness: 0.9,
	});

	// Knob
	const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.022, 0.024, 16), brassMat);
	knob.position.y = -0.34;
	knob.castShadow = true;
	g.add(knob);

	// Wrapped grip handle
	const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.016, 0.24, 16), gripMat);
	grip.position.y = -0.21;
	grip.castShadow = true;
	g.add(grip);

	// Grip tape rings
	for (let i = 0; i < 6; i++) {
		const ring = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.0022, 6, 16), gripMat);
		ring.rotation.x = Math.PI / 2;
		ring.position.y = -0.30 + i * 0.036;
		g.add(ring);
	}

	// Tapered barrel profile via LatheGeometry
	const profile = [
		new THREE.Vector2(0.016, -0.09),
		new THREE.Vector2(0.019, 0.02),
		new THREE.Vector2(0.028, 0.16),
		new THREE.Vector2(0.036, 0.30),
		new THREE.Vector2(0.035, 0.38),
		new THREE.Vector2(0.026, 0.415),
		new THREE.Vector2(0.0, 0.422),
	];
	const barrel = new THREE.Mesh(new THREE.LatheGeometry(profile, 22), woodMat);
	barrel.castShadow = true;
	barrel.receiveShadow = true;
	g.add(barrel);

	// Lumon brass collar band
	const band = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.023, 0.018, 18), brassMat);
	band.position.y = 0.08;
	g.add(band);

	return g;
}

/** Build a chrome serrated-tooth hand saw with carved walnut handle and brass rivets. */
export function createSawMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponSaw";

	const steelMat = new THREE.MeshStandardMaterial({
		color: 0xd0d6d8,
		roughness: 0.22,
		metalness: 0.94,
	});
	const walnutMat = new THREE.MeshStandardMaterial({
		color: 0x5c361d,
		roughness: 0.5,
		metalness: 0.04,
	});
	const brassMat = new THREE.MeshStandardMaterial({
		color: 0xc9a65a,
		roughness: 0.25,
		metalness: 0.92,
	});

	// Blade shape with crisp serrated teeth along bottom edge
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

	const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
		depth: 0.006,
		bevelEnabled: false,
	});
	bladeGeo.center();
	const blade = new THREE.Mesh(bladeGeo, steelMat);
	blade.position.set(0.11, 0, 0);
	blade.castShadow = true;
	g.add(blade);

	// Spine stiffener rib
	const spine = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.014, 0.016), brassMat);
	spine.position.set(0.11, 0.042, 0);
	g.add(spine);

	// Carved walnut D-handle
	const handleTop = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.028, 0.032), walnutMat);
	handleTop.position.set(-0.20, 0.048, 0);
	g.add(handleTop);
	const handleBot = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.026, 0.032), walnutMat);
	handleBot.position.set(-0.20, -0.052, 0);
	g.add(handleBot);
	const handleBack = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.128, 0.034), walnutMat);
	handleBack.position.set(-0.255, -0.002, 0);
	handleBack.castShadow = true;
	g.add(handleBack);
	const handlePlate = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.116, 0.03), walnutMat);
	handlePlate.position.set(-0.145, -0.002, 0);
	handlePlate.castShadow = true;
	g.add(handlePlate);

	// Brass rivets
	for (const ry of [-0.032, 0.0, 0.032]) {
		const rivet = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.036, 12), brassMat);
		rivet.rotation.x = Math.PI / 2;
		rivet.position.set(-0.145, ry, 0);
		g.add(rivet);
	}

	return g;
}

/** Build a matte-slate retro-futuristic Lumon sidearm with walnut grips and brass barrel collar. */
export function createGunMesh(): THREE.Group {
	const g = new THREE.Group();
	g.name = "WeaponGun";

	const slateMat = new THREE.MeshStandardMaterial({
		color: 0x262c30,
		roughness: 0.34,
		metalness: 0.86,
	});
	const chromeMat = new THREE.MeshStandardMaterial({
		color: 0xbfc7ca,
		roughness: 0.22,
		metalness: 0.94,
	});
	const brassMat = new THREE.MeshStandardMaterial({
		color: 0xc9a65a,
		roughness: 0.26,
		metalness: 0.92,
	});
	const walnutMat = new THREE.MeshStandardMaterial({
		color: 0x5c361d,
		roughness: 0.56,
		metalness: 0.04,
	});
	const sightMat = new THREE.MeshStandardMaterial({
		color: 0x5ef2c2,
		emissive: 0x5ef2c2,
		emissiveIntensity: 2.2,
		roughness: 0.2,
	});

	// Receiver / slide
	const slide = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.052, 0.25), slateMat);
	slide.position.set(0, 0.04, -0.04);
	slide.castShadow = true;
	g.add(slide);

	// Brushed barrel shroud & brass muzzle collar
	const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.11, 16), chromeMat);
	barrel.rotation.x = Math.PI / 2;
	barrel.position.set(0, 0.046, -0.195);
	g.add(barrel);
	const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.022, 16), brassMat);
	collar.rotation.x = Math.PI / 2;
	collar.position.set(0, 0.046, -0.165);
	g.add(collar);

	// Frame & trigger guard
	const frame = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.028, 0.19), chromeMat);
	frame.position.set(0, 0.008, -0.015);
	g.add(frame);
	const guardBot = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.008, 0.068), slateMat);
	guardBot.position.set(0, -0.032, -0.022);
	g.add(guardBot);
	const guardFront = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.04, 0.008), slateMat);
	guardFront.position.set(0, -0.014, -0.054);
	g.add(guardFront);
	const trigger = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.028, 0.01), brassMat);
	trigger.position.set(0, -0.014, -0.012);
	trigger.rotation.x = 0.25;
	g.add(trigger);

	// Angled grip with walnut side scales
	const gripCore = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.145, 0.056), slateMat);
	gripCore.position.set(0, -0.062, 0.058);
	gripCore.rotation.x = 0.24;
	gripCore.castShadow = true;
	g.add(gripCore);
	for (const sx of [-0.0185, 0.0185]) {
		const panel = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.116, 0.042), walnutMat);
		panel.position.set(sx, -0.062, 0.058);
		panel.rotation.x = 0.24;
		g.add(panel);
	}

	// Tritium green Lumon front & rear sights
	const frontSight = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.008), sightMat);
	frontSight.position.set(0, 0.07, -0.155);
	g.add(frontSight);
	const rearSightL = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.007, 0.008), sightMat);
	rearSightL.position.set(-0.012, 0.07, 0.076);
	g.add(rearSightL);
	const rearSightR = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.007, 0.008), sightMat);
	rearSightR.position.set(0.012, 0.07, 0.076);
	g.add(rearSightR);

	return g;
}

function createProceduralWeaponMesh(kind: WeaponKind): THREE.Group {
	if (kind === "bat") return createBatMesh();
	if (kind === "saw") return createSawMesh();
	return createGunMesh();
}

/**
 * Weapon prop in the shared weapon frame (bat along +Y, saw blade along +X with teeth on -Y,
 * gun muzzle toward -Z). Uses the Blender GLB when it loaded and the procedural mesh otherwise.
 */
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

interface BurstParticle {
	mesh: THREE.Mesh;
	vel: THREE.Vector3;
	rotVel: THREE.Vector3;
	life: number;
	maxLife: number;
}

interface ShotTracer {
	line: THREE.Line;
	life: number;
	maxLife: number;
}

export class WeaponSystem {
	private readonly scene: THREE.Scene;
	private readonly camera: THREE.PerspectiveCamera;
	private readonly viewRoot = new THREE.Group();
	private readonly models: Record<WeaponKind, THREE.Group>;
	private readonly muzzleLight: THREE.PointLight;
	private readonly muzzleStar: THREE.Mesh;
	private readonly fxGroup = new THREE.Group();
	private readonly inventory = new Set<WeaponKind>();
	private equipped: WeaponKind | null = null;
	private aiming = false;
	private adsBlend = 0;
	private equipProgress = 1;
	private attackTimer = 0;
	private attackDuration = 0.42;
	private cooldown = 0;
	private muzzleFlash = 0;
	readonly magSize = 12;
	private ammo = 12;
	private reloading = false;
	private reloadTimer = 0;
	private readonly reloadDuration = 1.25;
	private particles: BurstParticle[] = [];
	private tracers: ShotTracer[] = [];
	private disposables: Array<{ dispose: () => void }> = [];

	private readonly paperGeo = new THREE.PlaneGeometry(0.16, 0.21);
	private readonly sparkGeo = new THREE.BoxGeometry(0.032, 0.032, 0.032);
	private readonly shellGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.024, 6);
	private readonly paperMat = new THREE.MeshStandardMaterial({
		color: 0xf4ecd6,
		roughness: 0.85,
		side: THREE.DoubleSide,
	});
	private readonly sparkCrimsonMat = new THREE.MeshStandardMaterial({
		color: 0xff4e5e,
		emissive: 0xff2840,
		emissiveIntensity: 2.6,
		roughness: 0.2,
	});
	private readonly sparkGoldMat = new THREE.MeshStandardMaterial({
		color: 0xffd175,
		emissive: 0xffb833,
		emissiveIntensity: 2.4,
		roughness: 0.2,
	});
	private readonly shellMat = new THREE.MeshStandardMaterial({
		color: 0xd9a84e,
		metalness: 0.92,
		roughness: 0.26,
	});
	private readonly muzzleMat = new THREE.MeshBasicMaterial({
		color: 0xffe49e,
		transparent: true,
		opacity: 0.95,
		blending: THREE.AdditiveBlending,
		depthWrite: false,
	});

	constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
		this.scene = scene;
		this.camera = camera;
		this.viewRoot.name = "FirstPersonWeapon";
		this.camera.add(this.viewRoot);
		this.fxGroup.name = "SeveranceFX";
		this.scene.add(this.fxGroup);

		// Procedural meshes first: the GLBs arrive later through useAssets().
		this.models = {
			bat: createProceduralWeaponMesh("bat"),
			saw: createProceduralWeaponMesh("saw"),
			gun: createProceduralWeaponMesh("gun"),
		};
		for (const k of WEAPON_KINDS) this.mountViewModel(k, this.models[k]);

		this.muzzleLight = new THREE.PointLight(0xffd28a, 0, 5.5, 1.8);
		this.muzzleLight.position.set(0.24, -0.14, -0.72);
		this.viewRoot.add(this.muzzleLight);

		const muzzleGeo = new THREE.OctahedronGeometry(0.065, 0);
		this.muzzleStar = new THREE.Mesh(muzzleGeo, this.muzzleMat);
		this.muzzleStar.position.set(0.24, -0.15, -0.68);
		this.muzzleStar.scale.set(1.2, 1.2, 2.2);
		this.muzzleStar.visible = false;
		this.viewRoot.add(this.muzzleStar);

		this.disposables.push(
			this.paperGeo,
			this.sparkGeo,
			this.shellGeo,
			muzzleGeo,
			this.paperMat,
			this.sparkCrimsonMat,
			this.sparkGoldMat,
			this.shellMat,
			this.muzzleMat,
		);
	}

	private mountViewModel(kind: WeaponKind, model: THREE.Group): void {
		const pose = VIEW_POSE[kind];
		model.position.set(...pose.pos);
		model.rotation.set(...pose.rot);
		model.scale.setScalar(pose.scale);
		model.visible = this.equipped === kind;
		// A viewmodel sits a few centimetres from the eye; its shadow on the room reads as a glitch.
		model.traverse((obj) => {
			obj.castShadow = false;
			obj.frustumCulled = false;
		});
		this.models[kind] = model;
		this.viewRoot.add(model);
	}

	/** Swap in the Blender weapon GLBs once assets have loaded (procedural meshes stay if one is missing). */
	useAssets(assets: OfficeAssets): void {
		for (const k of WEAPON_KINDS) {
			const hasGlb = k === "bat" ? assets.models.weaponBat : k === "saw" ? assets.models.weaponSaw : assets.models.weaponGun;
			if (!hasGlb) continue;
			this.viewRoot.remove(this.models[k]);
			this.mountViewModel(k, createWeaponMesh(k, assets));
		}
	}

	pickup(kind: WeaponKind): void {
		this.inventory.add(kind);
		this.equip(kind);
	}

	equip(kind: WeaponKind | null): void {
		if (kind !== null && !this.inventory.has(kind)) {
			this.inventory.add(kind);
		}
		if (kind !== this.equipped) {
			this.equipProgress = kind ? 0 : 1;
		}
		this.equipped = kind;
		this.aiming = false;
		this.attackTimer = 0;
		for (const k of WEAPON_KINDS) {
			this.models[k].visible = k === kind;
		}
	}

	setAiming(on: boolean): void {
		this.aiming = on && this.equipped !== null;
	}

	isAiming(): boolean {
		return this.aiming && this.equipped !== null;
	}

	getMuzzleWorldPos(out = new THREE.Vector3()): THREE.Vector3 {
		this.muzzleStar.getWorldPosition(out);
		return out;
	}

	spawnShotTracer(fromWorld: THREE.Vector3, toWorld: THREE.Vector3): void {
		const geo = new THREE.BufferGeometry().setFromPoints([fromWorld.clone(), toWorld.clone()]);
		const mat = new THREE.LineBasicMaterial({ color: 0xffe49e, transparent: true, opacity: 0.9 });
		const line = new THREE.Line(geo, mat);
		this.fxGroup.add(line);
		this.tracers.push({ line, life: 0, maxLife: 0.095 });
	}

	spawnImpactSparks(worldPos: THREE.Vector3): void {
		for (let i = 0; i < 10; i++) {
			const mesh = new THREE.Mesh(this.sparkGeo, i % 2 === 0 ? this.sparkGoldMat : this.sparkCrimsonMat);
			mesh.position.copy(worldPos);
			mesh.scale.setScalar(0.65);
			const vel = new THREE.Vector3(
				(Math.random() - 0.5) * 4.2,
				0.8 + Math.random() * 2.4,
				(Math.random() - 0.5) * 4.2,
			);
			const rotVel = new THREE.Vector3(Math.random() * 10, Math.random() * 10, Math.random() * 10);
			this.fxGroup.add(mesh);
			this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 0.34 + Math.random() * 0.16 });
		}
	}

	private ejectBrassShell(): void {
		const start = new THREE.Vector3(0.18, -0.14, -0.36);
		this.camera.localToWorld(start);
		const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
		const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
		const mesh = new THREE.Mesh(this.shellGeo, this.shellMat);
		mesh.position.copy(start);
		const vel = right.multiplyScalar(1.5 + Math.random() * 0.6).addScaledVector(up, 1.4 + Math.random() * 0.4);
		const rotVel = new THREE.Vector3(14, 9, 18);
		this.fxGroup.add(mesh);
		this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 0.65 });
	}

	has(kind: WeaponKind): boolean {
		return this.inventory.has(kind);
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
		this.reloading = true;
		this.reloadTimer = this.reloadDuration;
		this.aiming = false;
		return true;
	}

	triggerAttack(): boolean {
		if (!this.equipped || this.cooldown > 0) return false;
		if (this.equipped === "gun") {
			if (this.reloading) return false;
			if (this.ammo <= 0) {
				this.reload();
				return false;
			}
			this.ammo = Math.max(0, this.ammo - 1);
			this.attackDuration = 0.14;
			this.attackTimer = this.attackDuration;
			this.cooldown = 0.14;
			this.muzzleFlash = 0.085;
			this.ejectBrassShell();
			if (this.ammo === 0) {
				this.reloading = true;
				this.reloadTimer = this.reloadDuration;
			}
			return true;
		}
		this.attackDuration = this.equipped === "saw" ? 0.22 : 0.36;
		this.attackTimer = this.attackDuration;
		this.cooldown = this.attackDuration + 0.02;
		return true;
	}

	spawnPaperBurst(worldPos: THREE.Vector3, count = 6): void {
		for (let i = 0; i < count; i++) {
			const mesh = new THREE.Mesh(this.paperGeo, this.paperMat);
			mesh.position.copy(worldPos);
			const angle = Math.random() * Math.PI * 2;
			const speed = 1.0 + Math.random() * 1.6;
			const vel = new THREE.Vector3(Math.cos(angle) * speed, 1.4 + Math.random() * 1.8, Math.sin(angle) * speed);
			const rotVel = new THREE.Vector3((Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9, (Math.random() - 0.5) * 9);
			this.fxGroup.add(mesh);
			this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 1.2 + Math.random() * 0.45 });
		}
	}

	/** Stylized non-gore severance effect: crimson/gold sparks + drifting Lumon memo papers. */
	spawnSeveranceBurst(worldPos: THREE.Vector3): void {
		const count = 20;
		for (let i = 0; i < count; i++) {
			const isPaper = i < 8;
			const mat = isPaper
				? this.paperMat
				: i % 2 === 0
					? this.sparkCrimsonMat
					: this.sparkGoldMat;
			const mesh = new THREE.Mesh(isPaper ? this.paperGeo : this.sparkGeo, mat);
			mesh.position.copy(worldPos);
			const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
			const speed = isPaper ? 1.1 + Math.random() * 1.4 : 2.2 + Math.random() * 2.8;
			const vel = new THREE.Vector3(
				Math.cos(angle) * speed,
				(isPaper ? 1.8 : 1.0) + Math.random() * 2.0,
				Math.sin(angle) * speed,
			);
			const rotVel = new THREE.Vector3(
				(Math.random() - 0.5) * 8,
				(Math.random() - 0.5) * 8,
				(Math.random() - 0.5) * 8,
			);
			this.fxGroup.add(mesh);
			this.particles.push({
				mesh,
				vel,
				rotVel,
				life: 0,
				maxLife: isPaper ? 1.35 + Math.random() * 0.4 : 0.65 + Math.random() * 0.35,
			});
		}
	}

	update(dt: number, elapsed: number, moveSpeed: number): void {
		if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
		if (this.reloading) {
			this.reloadTimer -= dt;
			if (this.reloadTimer <= 0) {
				this.reloading = false;
				this.reloadTimer = 0;
				this.ammo = this.magSize;
			}
		}
		if (this.equipProgress < 1) {
			this.equipProgress = Math.min(1, this.equipProgress + dt * 4.5);
		}
		const drawDrop = (1 - this.equipProgress * this.equipProgress) * -0.24;
		const targetAds = this.aiming && this.equipped ? 1 : 0;
		this.adsBlend += (targetAds - this.adsBlend) * Math.min(1, dt * 13);

		// Idle breathing sway + walk bob (dampened while aiming down sights)
		const bobScale = 1 - this.adsBlend * 0.72;
		const bobAmt = Math.min(1, moveSpeed / 3.2) * bobScale;
		const swayX = (Math.sin(elapsed * 1.4) * 0.005 + Math.sin(elapsed * 8.2) * 0.012 * bobAmt) * bobScale;
		const swayY = (Math.cos(elapsed * 2.8) * 0.004 + Math.abs(Math.cos(elapsed * 8.2)) * 0.012 * bobAmt) * bobScale;

		let p = 0;
		if (this.attackTimer > 0) {
			this.attackTimer = Math.max(0, this.attackTimer - dt);
			p = 1 - this.attackTimer / this.attackDuration;
		}
		const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

		if (this.equipped === "bat") {
			const base = VIEW_POSE.bat;
			const ads = ADS_POSE.bat;
			// Multi-phase bat: windup back-right (0..0.22) -> fast whip across (0.22..0.52) -> recovery (0.52..1)
			let ox = 0, oy = 0, oz = 0, rx = 0, ry = 0, rz = 0;
			if (p > 0 && p < 0.22) {
				const k = p / 0.22;
				ox = k * 0.14; oy = k * 0.08; rx = -k * 0.28; ry = -k * 0.35; rz = -k * 0.45;
			} else if (p >= 0.22 && p < 0.52) {
				const k = (p - 0.22) / 0.30;
				const s = Math.sin(k * Math.PI * 0.5);
				ox = lerp(0.14, -0.34, s); oy = lerp(0.08, -0.02, s); oz = -s * 0.16;
				rx = lerp(-0.28, 0.72, s); ry = lerp(-0.35, 1.15, s); rz = lerp(-0.45, 1.25, s);
			} else if (p >= 0.52) {
				const k = 1 - (p - 0.52) / 0.48;
				const ease = k * k;
				ox = -0.34 * ease; oy = -0.02 * ease; oz = -0.16 * ease;
				rx = 0.72 * ease; ry = 1.15 * ease; rz = 1.25 * ease;
			}
			this.models.bat.position.set(
				lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX + ox,
				lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + oy + drawDrop,
				lerp(base.pos[2], ads.pos[2], this.adsBlend) + oz,
			);
			this.models.bat.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) + rx,
				lerp(base.rot[1], ads.rot[1], this.adsBlend) + ry,
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + rz,
			);
		} else if (this.equipped === "saw") {
			const base = VIEW_POSE.saw;
			const ads = ADS_POSE.saw;
			const swing = Math.sin(p * Math.PI);
			const buzz = this.attackTimer > 0 ? Math.sin(elapsed * 82) * 0.014 : this.adsBlend * Math.sin(elapsed * 42) * 0.004;
			this.models.saw.position.set(
				lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX - swing * 0.08,
				lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + buzz + drawDrop,
				lerp(base.pos[2], ads.pos[2], this.adsBlend) - swing * 0.28,
			);
			this.models.saw.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) - swing * 0.14,
				lerp(base.rot[1], ads.rot[1], this.adsBlend),
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + buzz * 1.8,
			);
		} else if (this.equipped === "gun") {
			const base = VIEW_POSE.gun;
			const ads = ADS_POSE.gun;
			const kick = Math.sin(Math.min(1, p * 2.0) * Math.PI);
			const relFrac = this.reloading ? Math.sin((1 - this.reloadTimer / this.reloadDuration) * Math.PI) : 0;
			const gx = lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX;
			const gy = lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + kick * 0.028 + drawDrop - relFrac * 0.16;
			const gz = lerp(base.pos[2], ads.pos[2], this.adsBlend) + kick * 0.085;
			this.models.gun.position.set(gx, gy, gz);
			this.models.gun.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) + kick * 0.36 - relFrac * 0.65,
				lerp(base.rot[1], ads.rot[1], this.adsBlend) + relFrac * 0.32,
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + kick * 0.05 - relFrac * 0.58,
			);
			this.muzzleStar.position.set(gx, gy + 0.05, gz - 0.24);
			this.muzzleLight.position.set(gx, gy + 0.05, gz - 0.28);
		}

		if (this.muzzleFlash > 0) {
			this.muzzleFlash = Math.max(0, this.muzzleFlash - dt);
			const k = this.muzzleFlash / 0.085;
			this.muzzleLight.intensity = 10.5 * k;
			this.muzzleStar.visible = true;
			this.muzzleStar.rotation.z = elapsed * 27;
			this.muzzleStar.scale.set(1.1 + k * 0.9, 1.1 + k * 0.9, 2.0 + k * 1.4);
			this.muzzleMat.opacity = k;
		} else {
			this.muzzleLight.intensity = 0;
			this.muzzleStar.visible = false;
		}

		// Update shot tracers
		for (let i = this.tracers.length - 1; i >= 0; i--) {
			const tr = this.tracers[i]!;
			tr.life += dt;
			if (tr.life >= tr.maxLife) {
				this.fxGroup.remove(tr.line);
				tr.line.geometry.dispose();
				(tr.line.material as THREE.Material).dispose();
				this.tracers.splice(i, 1);
				continue;
			}
			(tr.line.material as THREE.LineBasicMaterial).opacity = 1 - tr.life / tr.maxLife;
		}

		// Update burst particles & brass shells
		for (let i = this.particles.length - 1; i >= 0; i--) {
			const pt = this.particles[i]!;
			pt.life += dt;
			if (pt.life >= pt.maxLife) {
				this.fxGroup.remove(pt.mesh);
				this.particles.splice(i, 1);
				continue;
			}
			const isPaper = pt.mesh.geometry === this.paperGeo;
			pt.vel.y -= (isPaper ? 2.6 : 7.5) * dt;
			if (isPaper) pt.vel.multiplyScalar(1 - dt * 1.4);
			pt.mesh.position.addScaledVector(pt.vel, dt);
			pt.mesh.rotation.x += pt.rotVel.x * dt;
			pt.mesh.rotation.y += pt.rotVel.y * dt;
			pt.mesh.rotation.z += pt.rotVel.z * dt;
			const fade = 1 - pt.life / pt.maxLife;
			pt.mesh.scale.setScalar(Math.max(0.05, fade));
		}
	}

	dispose(): void {
		for (const tr of this.tracers) {
			this.fxGroup.remove(tr.line);
			tr.line.geometry.dispose();
			(tr.line.material as THREE.Material).dispose();
		}
		this.tracers.length = 0;
		this.camera.remove(this.viewRoot);
		this.scene.remove(this.fxGroup);
		for (const d of this.disposables) d.dispose();
	}
}
