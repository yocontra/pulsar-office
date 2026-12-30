import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import type { OfficeAssets } from "./AssetLoader.ts";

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

/** First-person rest & ADS poses per weapon (viewCamera space). */
const VIEW_POSE: Record<WeaponKind, { pos: [number, number, number]; rot: [number, number, number]; scale: number }> = {
	bat: { pos: [0.30, -0.32, -0.56], rot: [0.36, -0.54, 0.52], scale: 0.78 },
	saw: { pos: [0.24, -0.17, -0.54], rot: [0.06, Math.PI * 0.45, -0.06], scale: 0.94 },
	gun: { pos: [0.18, -0.185, -0.40], rot: [0.02, 0.04, 0.01], scale: 1.02 },
};
const ADS_POSE: Record<WeaponKind, { pos: [number, number, number]; rot: [number, number, number] }> = {
	bat: { pos: [0.34, -0.22, -0.48], rot: [0.58, -0.52, 0.62] },
	saw: { pos: [0.18, -0.14, -0.46], rot: [0.04, Math.PI * 0.48, -0.02] },
	gun: { pos: [0.0, -0.088, -0.34], rot: [0.0, 0.0, 0.0] },
};

interface ArmRigPose {
	lPos: [number, number, number];
	lRot: [number, number, number];
	rPos: [number, number, number];
	rRot: [number, number, number];
	visible: boolean;
}

const ARM_POSE_UNARMED: ArmRigPose = {
	lPos: [-0.28, -0.45, -0.14],
	lRot: [0.16, -0.24, -0.10],
	rPos: [0.28, -0.45, -0.14],
	rRot: [0.16, 0.24, 0.10],
	visible: true,
};
const ARM_POSE_BAT: ArmRigPose = {
	lPos: [0.09, -0.43, -0.29],
	lRot: [0.34, -0.50, 0.36],
	rPos: [0.29, -0.39, -0.26],
	rRot: [0.30, -0.18, 0.16],
	visible: true,
};
const ARM_POSE_SAW: ArmRigPose = {
	lPos: [-0.42, -0.78, -0.08],
	lRot: [0.2, -0.3, -0.1],
	rPos: [0.27, -0.28, -0.25],
	rRot: [0.14, 0.12, -0.05],
	visible: true,
};
const ARM_POSE_GUN: ArmRigPose = {
	lPos: [-0.40, -0.76, -0.08],
	lRot: [0.16, -0.36, -0.10],
	rPos: [0.19, -0.27, -0.12],
	rRot: [0.12, 0.08, 0.03],
	visible: true,
};
const ARM_POSE_GUN_ADS: ArmRigPose = {
	lPos: [-0.36, -0.74, -0.08],
	lRot: [0.10, -0.24, -0.06],
	rPos: [0.04, -0.24, -0.06],
	rRot: [0.08, 0.10, 0.02],
	visible: true,
};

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

interface BurstParticle {
	mesh: THREE.Mesh;
	vel: THREE.Vector3;
	rotVel: THREE.Vector3;
	life: number;
	maxLife: number;
	kind: "spark" | "paper" | "shell" | "smoke";
	bounced?: boolean;
}

interface ShotTracer {
	line: THREE.Line;
	life: number;
	maxLife: number;
}

/**
 * First-person articulated executive arms + weapons rendered inside a dedicated depth-cleared
 * overlay scene so hands and weapons NEVER clip into walls or desks.
 */
export class WeaponSystem {
	private readonly scene: THREE.Scene;
	private readonly camera: THREE.PerspectiveCamera;
	private readonly viewScene = new THREE.Scene();
	private readonly viewCamera = new THREE.PerspectiveCamera(62, 16 / 9, 0.03, 4.5);
	private readonly viewRoot = new THREE.Group();
	private readonly armsGroup = new THREE.Group();
	private leftArmPivot: THREE.Object3D | null = null;
	private rightArmPivot: THREE.Object3D | null = null;
	private readonly models: Record<WeaponKind, THREE.Group>;
	private readonly swingTrail: THREE.Mesh;
	private readonly swingTrailMat: THREE.ShaderMaterial;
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
	private lastAttackHeavy = false;
	private comboFlip = 1;
	private cooldown = 0;
	private charging = false;
	private chargeTime = 0;
	private interactTimer = 0;
	private spread = 0;
	private muzzleFlash = 0;
	readonly magSize = 12;
	private ammo = 12;
	private reloading = false;
	private reloadTimer = 0;
	private readonly reloadDuration = 1.20;
	// Critically-damped spring-damper state for organic first-person hand inertia
	private lagX = 0;
	private lagY = 0;
	private lagVx = 0;
	private lagVy = 0;
	private rollLag = 0;
	private rollLagV = 0;
	private vertLag = 0;
	private vertLagV = 0;
	private prevVerticalVel = 0;
	private armLPos = new THREE.Vector3(...ARM_POSE_UNARMED.lPos);
	private armLRot = new THREE.Vector3(...ARM_POSE_UNARMED.lRot);
	private armRPos = new THREE.Vector3(...ARM_POSE_UNARMED.rPos);
	private armRRot = new THREE.Vector3(...ARM_POSE_UNARMED.rRot);
	private particles: BurstParticle[] = [];
	private tracers: ShotTracer[] = [];
	private disposables: Array<{ dispose: () => void }> = [];
	private onShellBounce?: (pos: THREE.Vector3) => void;

	private readonly paperGeo = new THREE.PlaneGeometry(0.16, 0.21);
	private readonly sparkGeo = new THREE.BoxGeometry(0.032, 0.032, 0.032);
	private readonly shellGeo = new THREE.CylinderGeometry(0.0065, 0.0065, 0.025, 8);
	private readonly smokeGeo = new THREE.PlaneGeometry(0.16, 0.16);
	private readonly smokeTex: THREE.CanvasTexture;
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
		roughness: 0.22,
	});
	private readonly smokeMat: THREE.MeshBasicMaterial;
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
		this.viewRoot.name = "FirstPersonViewRoot";
		this.viewScene.add(this.viewRoot);
		this.viewRoot.add(this.armsGroup);

		// Soft radial Gaussian smoke texture (replaces hard-edged sphere circles!)
		const sc = document.createElement("canvas");
		sc.width = 64;
		sc.height = 64;
		const sctx = sc.getContext("2d")!;
		const sg = sctx.createRadialGradient(32, 32, 2, 32, 32, 31);
		sg.addColorStop(0, "rgba(218, 224, 222, 0.42)");
		sg.addColorStop(0.55, "rgba(205, 212, 210, 0.16)");
		sg.addColorStop(1, "rgba(205, 212, 210, 0.0)");
		sctx.fillStyle = sg;
		sctx.fillRect(0, 0, 64, 64);
		this.smokeTex = new THREE.CanvasTexture(sc);
		this.smokeMat = new THREE.MeshBasicMaterial({
			map: this.smokeTex,
			transparent: true,
			opacity: 0.65,
			depthWrite: false,
			side: THREE.DoubleSide,
		});

		// Matched crisp office lighting + frontal fill so ADS gun steel/walnut bevels never crush pure black
		const hemi = new THREE.HemisphereLight(0xf4faf7, 0x38584a, 1.15);
		const key = new THREE.DirectionalLight(0xfffcf4, 1.75);
		key.position.set(1.2, 2.6, 1.8);
		const frontFill = new THREE.PointLight(0xeef7f4, 2.8, 3.0, 1.2);
		frontFill.position.set(-0.08, 0.16, 0.28);
		const rim = new THREE.DirectionalLight(0xbce8dc, 0.72);
		rim.position.set(-1.6, 1.2, -0.8);
		this.viewScene.add(hemi, key, frontFill, rim);

		this.fxGroup.name = "SeveranceFX";
		this.scene.add(this.fxGroup);

		// Procedural weapons first until GLBs finish loading
		this.models = {
			bat: createProceduralWeaponMesh("bat"),
			saw: createProceduralWeaponMesh("saw"),
			gun: createProceduralWeaponMesh("gun"),
		};
		for (const k of WEAPON_KINDS) this.mountViewModel(k, this.models[k]);

		// Soft feathered crescent smear shader (replaces harsh opaque ring slice!)
		const trailGeo = new THREE.RingGeometry(0.24, 0.42, 24, 1, -0.85, 1.7);
		this.swingTrailMat = new THREE.ShaderMaterial({
			transparent: true,
			depthWrite: false,
			side: THREE.DoubleSide,
			blending: THREE.AdditiveBlending,
			uniforms: {
				uColor: { value: new THREE.Color(0xe6f8f2) },
				uOpacity: { value: 0 },
			},
			vertexShader: /* glsl */ `
				varying vec2 vPos;
				void main() {
					vPos = position.xy;
					gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
				}
			`,
			fragmentShader: /* glsl */ `
				uniform vec3 uColor;
				uniform float uOpacity;
				varying vec2 vPos;
				void main() {
					float r = length(vPos);
					float radial = smoothstep(0.24, 0.33, r) * smoothstep(0.42, 0.33, r);
					float ang = atan(vPos.y, vPos.x);
					float arc = smoothstep(-0.85, -0.15, ang) * smoothstep(0.85, 0.15, ang);
					float a = radial * arc * uOpacity;
					if (a < 0.005) discard;
					gl_FragColor = vec4(uColor, a);
				}
			`,
		});
		this.swingTrail = new THREE.Mesh(trailGeo, this.swingTrailMat);
		this.swingTrail.position.set(0.02, -0.06, -0.54);
		this.swingTrail.rotation.set(0.22, -0.35, -0.45);
		this.swingTrail.visible = false;
		this.viewRoot.add(this.swingTrail);

		this.muzzleLight = new THREE.PointLight(0xffd28a, 0, 5.5, 1.8);
		this.muzzleLight.position.set(0.22, -0.11, -0.68);
		this.viewRoot.add(this.muzzleLight);

		const muzzleGeo = new THREE.OctahedronGeometry(0.06, 0);
		this.muzzleStar = new THREE.Mesh(muzzleGeo, this.muzzleMat);
		this.muzzleStar.position.set(0.22, -0.11, -0.66);
		this.muzzleStar.scale.set(1.1, 1.1, 2.0);
		this.muzzleStar.visible = false;
		this.viewRoot.add(this.muzzleStar);

		this.disposables.push(
			this.paperGeo,
			this.sparkGeo,
			this.shellGeo,
			this.smokeGeo,
			this.smokeTex,
			trailGeo,
			muzzleGeo,
			this.paperMat,
			this.sparkCrimsonMat,
			this.sparkGoldMat,
			this.shellMat,
			this.smokeMat,
			this.muzzleMat,
			this.swingTrailMat,
		);
	}

	setShellBounceHandler(fn: (pos: THREE.Vector3) => void): void {
		this.onShellBounce = fn;
	}

	private mountViewModel(kind: WeaponKind, model: THREE.Group): void {
		const pose = VIEW_POSE[kind];
		model.position.set(...pose.pos);
		model.rotation.set(...pose.rot);
		model.scale.setScalar(pose.scale);
		model.visible = this.equipped === kind;
		model.traverse((obj) => {
			obj.castShadow = false;
			obj.frustumCulled = false;
		});
		this.models[kind] = model;
		this.viewRoot.add(model);
	}

	/** Swap in Blender weapon GLBs, articulated first-person executive arms, and HDR environment. */
	useAssets(assets: OfficeAssets): void {
		if (assets.envMap) {
			this.viewScene.environment = assets.envMap;
			this.viewScene.environmentIntensity = 0.95;
		}
		for (const k of WEAPON_KINDS) {
			const hasGlb = k === "bat" ? assets.models.weaponBat : k === "saw" ? assets.models.weaponSaw : assets.models.weaponGun;
			if (!hasGlb) continue;
			this.viewRoot.remove(this.models[k]);
			this.mountViewModel(k, createWeaponMesh(k, assets));
		}
		if (assets.models.fpArms) {
			while (this.armsGroup.children.length > 0) this.armsGroup.remove(this.armsGroup.children[0]!);
			const rig = assets.models.fpArms.scene.clone(true);
			rig.updateMatrixWorld(true);
			const batchArm = (armName: string): THREE.Group | null => {
				const src = rig.getObjectByName(armName);
				if (!src) return null;
				const invArm = src.matrixWorld.clone().invert();
				const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
				src.traverse((obj) => {
					const m = obj as THREE.Mesh;
					if (!m.isMesh || !m.geometry) return;
					const mat = Array.isArray(m.material) ? m.material[0] : m.material;
					if (!mat) return;
					const g = m.geometry.clone();
					const rel = invArm.clone().multiply(m.matrixWorld);
					g.applyMatrix4(rel);
					const normG = g.index ? g.toNonIndexed() : g;
					if (!normG.getAttribute("normal")) normG.computeVertexNormals();
					// Ensure matching attribute set across parts before merging
					for (const attr of Object.keys(normG.attributes)) {
						if (attr !== "position" && attr !== "normal" && attr !== "uv") {
							normG.deleteAttribute(attr);
						}
					}
					if (!normG.getAttribute("uv")) {
						const count = normG.getAttribute("position").count;
						normG.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
					}
					const list = byMat.get(mat) ?? [];
					list.push(normG);
					byMat.set(mat, list);
				});
				const out = new THREE.Group();
				out.name = `${armName}_Batched`;
				out.position.copy(src.position);
				out.quaternion.copy(src.quaternion);
				out.scale.copy(src.scale);
				for (const [mat, geos] of byMat) {
					const merged = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
					if (geos.length > 1) geos.forEach((g) => g.dispose());
					if (!merged) continue;
					this.disposables.push(merged);
					const mesh = new THREE.Mesh(merged, mat);
					mesh.castShadow = false;
					mesh.receiveShadow = false;
					mesh.frustumCulled = false;
					out.add(mesh);
				}
				return out;
			};
			this.leftArmPivot = batchArm("LeftArm");
			this.rightArmPivot = batchArm("RightArm");
			if (this.leftArmPivot) this.armsGroup.add(this.leftArmPivot);
			if (this.rightArmPivot) this.armsGroup.add(this.rightArmPivot);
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
		this.charging = false;
		this.chargeTime = 0;
		const fired = this.triggerAttack(heavy);
		return { fired, heavy };
	}

	getSpread(): number {
		return this.spread;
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
		this.charging = false;
		this.chargeTime = 0;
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
		out.copy(this.muzzleStar.position);
		out.applyQuaternion(this.camera.quaternion).add(this.camera.position);
		return out;
	}

	spawnShotTracer(fromWorld: THREE.Vector3, toWorld: THREE.Vector3): void {
		const geo = new THREE.BufferGeometry().setFromPoints([fromWorld.clone(), toWorld.clone()]);
		const mat = new THREE.LineBasicMaterial({ color: 0xffe49e, transparent: true, opacity: 0.9 });
		const line = new THREE.Line(geo, mat);
		this.fxGroup.add(line);
		this.tracers.push({ line, life: 0, maxLife: 0.085 });
	}

	spawnImpactSparks(worldPos: THREE.Vector3, heavy = false): void {
		const n = heavy ? 16 : 10;
		for (let i = 0; i < n; i++) {
			const mesh = new THREE.Mesh(this.sparkGeo, i % 2 === 0 ? this.sparkGoldMat : this.sparkCrimsonMat);
			mesh.position.copy(worldPos);
			mesh.scale.setScalar(heavy ? 0.85 : 0.6);
			const vel = new THREE.Vector3(
				(Math.random() - 0.5) * (heavy ? 6.2 : 4.2),
				0.9 + Math.random() * 2.8,
				(Math.random() - 0.5) * (heavy ? 6.2 : 4.2),
			);
			const rotVel = new THREE.Vector3(Math.random() * 12, Math.random() * 12, Math.random() * 12);
			this.fxGroup.add(mesh);
			this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 0.34 + Math.random() * 0.16, kind: "spark" });
		}
	}

	private spawnMuzzleSmoke(): void {
		const start = this.getMuzzleWorldPos();
		for (let i = 0; i < 3; i++) {
			const mesh = new THREE.Mesh(this.smokeGeo, this.smokeMat);
			mesh.position.copy(start);
			mesh.scale.setScalar(0.55 + Math.random() * 0.35);
			const vel = new THREE.Vector3(
				(Math.random() - 0.5) * 0.25,
				0.45 + Math.random() * 0.35,
				(Math.random() - 0.5) * 0.25,
			);
			this.fxGroup.add(mesh);
			this.particles.push({ mesh, vel, rotVel: new THREE.Vector3(0.4, 0.4, 0.4), life: 0, maxLife: 0.55 + i * 0.1, kind: "smoke" });
		}
	}

	private ejectBrassShell(): void {
		const start = new THREE.Vector3(0.18, -0.11, -0.34);
		start.applyQuaternion(this.camera.quaternion).add(this.camera.position);
		const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
		const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
		const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
		const mesh = new THREE.Mesh(this.shellGeo, this.shellMat);
		mesh.position.copy(start);
		const vel = right
			.multiplyScalar(1.8 + Math.random() * 0.6)
			.addScaledVector(up, 1.5 + Math.random() * 0.4)
			.addScaledVector(fwd, -0.35);
		const rotVel = new THREE.Vector3(22, 11, 24);
		this.fxGroup.add(mesh);
		this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 1.4, kind: "shell", bounced: false });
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

	triggerAttack(heavy = false): boolean {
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
			this.muzzleFlash = 0.08;
			this.spread = Math.min(1.0, this.spread + 0.45);
			this.ejectBrassShell();
			this.spawnMuzzleSmoke();
			if (this.ammo === 0) {
				this.reloading = true;
				this.reloadTimer = this.reloadDuration;
			}
			return true;
		}
		this.lastAttackHeavy = heavy;
		this.comboFlip = -this.comboFlip;
		this.attackDuration = this.equipped === "saw" ? 0.24 : heavy ? 0.46 : 0.34;
		this.attackTimer = this.attackDuration;
		this.cooldown = this.attackDuration + 0.02;
		this.spread = Math.min(1.0, this.spread + (heavy ? 0.7 : 0.35));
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
			this.particles.push({ mesh, vel, rotVel, life: 0, maxLife: 1.2 + Math.random() * 0.45, kind: "paper" });
		}
	}

	spawnSeveranceBurst(worldPos: THREE.Vector3): void {
		const count = 24;
		for (let i = 0; i < count; i++) {
			const isPaper = i < 10;
			const mat = isPaper ? this.paperMat : i % 2 === 0 ? this.sparkCrimsonMat : this.sparkGoldMat;
			const mesh = new THREE.Mesh(isPaper ? this.paperGeo : this.sparkGeo, mat);
			mesh.position.copy(worldPos);
			const angle = (i / count) * Math.PI * 2 + Math.random() * 0.4;
			const speed = isPaper ? 1.1 + Math.random() * 1.6 : 2.2 + Math.random() * 3.0;
			const vel = new THREE.Vector3(Math.cos(angle) * speed, (isPaper ? 2.0 : 1.2) + Math.random() * 2.2, Math.sin(angle) * speed);
			const rotVel = new THREE.Vector3((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
			this.fxGroup.add(mesh);
			this.particles.push({
				mesh,
				vel,
				rotVel,
				life: 0,
				maxLife: isPaper ? 1.4 + Math.random() * 0.4 : 0.72 + Math.random() * 0.35,
				kind: isPaper ? "paper" : "spark",
			});
		}
	}

	update(
		dt: number,
		elapsed: number,
		moveSpeed: number,
		bobPhase?: number,
		motion?: {
			yawDelta?: number;
			pitchDelta?: number;
			strafeInput?: number;
			verticalVel?: number;
			isSprinting?: boolean;
		},
	): void {
		if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
		if (this.charging) this.chargeTime = Math.min(1.0, this.chargeTime + dt);
		if (this.interactTimer > 0) this.interactTimer = Math.max(0, this.interactTimer - dt);
		this.spread = Math.max(0, this.spread - dt * 2.8);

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
		const easeOut = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);
		const drawDrop = (1 - easeOut(this.equipProgress)) * -0.24;
		const targetAds = this.aiming && this.equipped ? 1 : 0;
		this.adsBlend += (targetAds - this.adsBlend) * (1 - Math.exp(-dt * 15));

		// Critically-damped spring-damper hand lag driven by look turns, strafe tilt & jump/landing impulse
		const safeDt = Math.max(0.001, Math.min(0.05, dt));
		const yawVel = THREE.MathUtils.clamp((motion?.yawDelta ?? 0) / safeDt, -7.5, 7.5);
		const pitchVel = THREE.MathUtils.clamp((motion?.pitchDelta ?? 0) / safeDt, -6.0, 6.0);
		const dampScale = 1 - this.adsBlend * 0.72;
		const targetLagX = THREE.MathUtils.clamp(yawVel * 0.011, -0.055, 0.055) * dampScale;
		const targetLagY = THREE.MathUtils.clamp(-pitchVel * 0.009, -0.042, 0.042) * dampScale;
		const spring = (x: number, v: number, target: number, omega: number): [number, number] => {
			const acc = omega * omega * (target - x) - 2 * omega * v;
			const nv = v + acc * safeDt;
			return [x + nv * safeDt, nv];
		};
		[this.lagX, this.lagVx] = spring(this.lagX, this.lagVx, targetLagX, 16.5);
		[this.lagY, this.lagVy] = spring(this.lagY, this.lagVy, targetLagY, 16.5);

		const strafeTarget = -THREE.MathUtils.clamp(motion?.strafeInput ?? 0, -1, 1) * 0.055 * dampScale;
		[this.rollLag, this.rollLagV] = spring(this.rollLag, this.rollLagV, strafeTarget, 12.0);

		const vVel = motion?.verticalVel ?? 0;
		// Detect landing impact (negative vertical velocity snapping back to 0)
		if (this.prevVerticalVel < -1.2 && Math.abs(vVel) < 0.05) {
			this.vertLagV -= THREE.MathUtils.clamp(Math.abs(this.prevVerticalVel) * 0.095, 0.12, 0.42);
		}
		this.prevVerticalVel = vVel;
		const targetVert = THREE.MathUtils.clamp(-vVel * 0.0065, -0.026, 0.022) * dampScale;
		[this.vertLag, this.vertLagV] = spring(this.vertLag, this.vertLagV, targetVert, 13.5);

		const sprinting = Boolean(motion?.isSprinting) && moveSpeed > 3.8 && this.adsBlend < 0.3 && !this.reloading && this.attackTimer <= 0;
		const bobScale = 1 - this.adsBlend * 0.78;
		const bobAmt = Math.min(1, moveSpeed / 3.2) * bobScale;
		const walkT = bobPhase ?? elapsed * 8.2;
		const sprintLift = sprinting ? -0.022 : 0;
		const sprintTiltZ = sprinting ? 0.14 : 0;
		const breathY = Math.sin(elapsed * 1.95) * 0.0038 * bobScale;
		const breathX = Math.cos(elapsed * 0.98) * 0.0022 * bobScale;
		const swayX = (breathX + Math.cos(walkT * 0.5) * (sprinting ? 0.017 : 0.010) * bobAmt) * bobScale + this.lagX;
		const swayY = (breathY + Math.sin(walkT) * (sprinting ? 0.014 : 0.0085) * bobAmt) * bobScale + this.lagY + this.vertLag + sprintLift;

		let p = 0;
		if (this.attackTimer > 0) {
			this.attackTimer = Math.max(0, this.attackTimer - dt);
			p = 1 - this.attackTimer / this.attackDuration;
		}
		const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
		const charge = this.charging ? this.getChargeRatio() : 0;
		const chargeTremor = charge > 0.35 ? Math.sin(elapsed * 46) * (charge - 0.35) * 0.008 : 0;

		let wpOffX = 0, wpOffY = 0, wpOffZ = 0, wpRx = 0, wpRy = 0, wpRz = 0;
		const rProg = this.reloading && this.equipped === "gun" ? 1 - this.reloadTimer / this.reloadDuration : 0;

		if (this.equipped === "bat") {
			const base = VIEW_POSE.bat;
			const ads = ADS_POSE.bat;
			const hMult = this.lastAttackHeavy ? 1.32 : 1.0;
			if (p > 0 && p < 0.22) {
				const k = p / 0.22;
				wpOffX = k * 0.16 * hMult; wpOffY = k * 0.09 * hMult;
				wpRx = -k * 0.32 * hMult; wpRy = -k * 0.40 * hMult; wpRz = -k * 0.50 * hMult;
			} else if (p >= 0.22 && p < 0.52) {
				const k = (p - 0.22) / 0.30;
				const s = Math.sin(k * Math.PI * 0.5);
				wpOffX = lerp(0.16 * hMult, -0.38 * hMult, s);
				wpOffY = lerp(0.09 * hMult, -0.02, s);
				wpOffZ = -s * 0.18;
				wpRx = lerp(-0.32 * hMult, 0.78 * hMult, s);
				wpRy = lerp(-0.40 * hMult, 1.24 * hMult, s);
				wpRz = lerp(-0.50 * hMult, 1.36 * hMult, s);
			} else if (p >= 0.52) {
				const k = 1 - (p - 0.52) / 0.48;
				const ease = k * k;
				wpOffX = -0.38 * hMult * ease; wpOffY = -0.02 * ease; wpOffZ = -0.18 * ease;
				wpRx = 0.78 * hMult * ease; wpRy = 1.24 * hMult * ease; wpRz = 1.36 * hMult * ease;
			} else if (charge > 0) {
				wpOffX = charge * 0.16 + chargeTremor; wpOffY = charge * 0.08 + chargeTremor * 0.6;
				wpRx = -charge * 0.36; wpRy = -charge * 0.48; wpRz = -charge * 0.42;
			}
			this.models.bat.position.set(
				lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX + wpOffX,
				lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + wpOffY + drawDrop,
				lerp(base.pos[2], ads.pos[2], this.adsBlend) + wpOffZ,
			);
			this.models.bat.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) + wpRx,
				lerp(base.rot[1], ads.rot[1], this.adsBlend) + wpRy + this.lagX * 0.65,
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + wpRz + this.rollLag + sprintTiltZ,
			);
			const showTrail = p >= 0.22 && p <= 0.56;
			this.swingTrail.visible = showTrail;
			if (showTrail) {
				(this.swingTrailMat.uniforms.uColor!.value as THREE.Color).setHex(this.lastAttackHeavy ? 0xffd175 : 0xe4faf2);
				this.swingTrailMat.uniforms.uOpacity!.value =
					Math.sin(((p - 0.22) / 0.34) * Math.PI) * (this.lastAttackHeavy ? 0.34 : 0.20);
				this.swingTrail.rotation.set(0.18, -0.35, -0.45 + (p - 0.22) * 3.8);
			}
		} else if (this.equipped === "saw") {
			const base = VIEW_POSE.saw;
			const ads = ADS_POSE.saw;
			const swing = Math.sin(p * Math.PI);
			const buzz = this.attackTimer > 0 ? Math.sin(elapsed * 82) * 0.014 : 0;
			wpOffX = -swing * 0.14 * this.comboFlip;
			wpOffY = buzz + swing * 0.04;
			wpOffZ = -swing * 0.24;
			wpRx = -swing * 0.18;
			wpRy = swing * 0.28 * this.comboFlip;
			wpRz = buzz * 1.8 + swing * 0.32 * this.comboFlip;
			this.models.saw.position.set(
				lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX + wpOffX,
				lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + wpOffY + drawDrop,
				lerp(base.pos[2], ads.pos[2], this.adsBlend) + wpOffZ,
			);
			this.models.saw.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) + wpRx,
				lerp(base.rot[1], ads.rot[1], this.adsBlend) + wpRy + this.lagX * 0.55,
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + wpRz + this.rollLag + sprintTiltZ * 0.7,
			);
			const showTrail = p >= 0.18 && p <= 0.62;
			this.swingTrail.visible = showTrail;
			if (showTrail) {
				(this.swingTrailMat.uniforms.uColor!.value as THREE.Color).setHex(0xbdebe2);
				this.swingTrailMat.uniforms.uOpacity!.value = Math.sin(((p - 0.18) / 0.44) * Math.PI) * 0.18;
				this.swingTrail.rotation.set(0.05, 0.2, this.comboFlip * 0.65);
			}
		} else if (this.equipped === "gun") {
			this.swingTrail.visible = false;
			const base = VIEW_POSE.gun;
			const ads = ADS_POSE.gun;
			const kick = Math.sin(Math.min(1, p * 2.0) * Math.PI);
			// Staged reload motion: drop mag (0..0.4), insert (0.4..0.75), rack slide (0.75..1.0)
			const relDrop = this.reloading ? Math.sin(Math.min(1, rProg * 1.15) * Math.PI) : 0;
			const slideRack = rProg > 0.74 ? Math.sin(((rProg - 0.74) / 0.26) * Math.PI) : 0;
			wpOffY = kick * 0.026 - relDrop * 0.13;
			wpOffZ = kick * 0.085 + slideRack * 0.04;
			wpRx = kick * 0.34 - relDrop * 0.48;
			wpRy = relDrop * 0.38;
			wpRz = kick * 0.04 - relDrop * 0.52;
			const gx = lerp(base.pos[0], ads.pos[0], this.adsBlend) + swayX;
			const gy = lerp(base.pos[1], ads.pos[1], this.adsBlend) + swayY + wpOffY + drawDrop;
			const gz = lerp(base.pos[2], ads.pos[2], this.adsBlend) + wpOffZ;
			this.models.gun.position.set(gx, gy, gz);
			this.models.gun.rotation.set(
				lerp(base.rot[0], ads.rot[0], this.adsBlend) + wpRx,
				lerp(base.rot[1], ads.rot[1], this.adsBlend) + wpRy + this.lagX * 0.7,
				lerp(base.rot[2], ads.rot[2], this.adsBlend) + wpRz + this.rollLag + sprintTiltZ * 0.8,
			);
			this.muzzleStar.position.set(gx, gy + 0.048, gz - 0.25);
			this.muzzleLight.position.set(gx, gy + 0.048, gz - 0.29);
		} else {
			this.swingTrail.visible = false;
		}

		// Sync articulated first-person executive arms with exponential pose blending + animated left-hand reload
		if (this.leftArmPivot && this.rightArmPivot) {
			const pose =
				this.equipped === "bat"
					? ARM_POSE_BAT
					: this.equipped === "saw"
						? ARM_POSE_SAW
						: this.equipped === "gun"
							? this.adsBlend > 0.5 ? ARM_POSE_GUN_ADS : ARM_POSE_GUN
							: ARM_POSE_UNARMED;
			const reach = this.interactTimer > 0 ? Math.sin((1 - this.interactTimer / 0.48) * Math.PI) : 0;
			const rFollow = this.equipped ? 0.58 : 1.0;

			// 3-stage left-hand pistol reload (rise to mag well -> seat mag -> rack slide)
			let relLx = 0, relLy = 0, relLz = 0, relLRx = 0, relLRz = 0;
			if (this.reloading && this.equipped === "gun") {
				if (rProg < 0.35) {
					const k = Math.sin((rProg / 0.35) * Math.PI * 0.5);
					relLx = k * 0.44; relLy = k * 0.30; relLz = -k * 0.14;
					relLRx = k * 0.26; relLRz = -k * 0.32;
				} else if (rProg < 0.72) {
					const k = Math.sin(((rProg - 0.35) / 0.37) * Math.PI);
					relLx = 0.44; relLy = 0.30 + k * 0.08; relLz = -0.14 - k * 0.04;
					relLRx = 0.26 + k * 0.10; relLRz = -0.32;
				} else {
					const k = 1 - (rProg - 0.72) / 0.28;
					const rack = Math.sin((1 - k) * Math.PI);
					relLx = 0.44 * k + rack * 0.02;
					relLy = 0.36 * k + rack * 0.04;
					relLz = -0.14 * k + rack * 0.09;
					relLRx = 0.26 * k; relLRz = -0.32 * k;
				}
			}

			const lWalkSwing = !this.equipped ? Math.sin(walkT * 0.5) * (sprinting ? 0.055 : 0.022) * bobAmt : 0;
			const rWalkSwing = !this.equipped ? -lWalkSwing : 0;
			const poseBlend = 1 - Math.exp(-safeDt * 14);

			const tLx = pose.lPos[0] + swayX * 0.8 + (this.equipped === "bat" ? wpOffX * 0.45 : 0) + relLx;
			const tLy = pose.lPos[1] + swayY * 0.8 + drawDrop * 0.7 + (this.equipped === "bat" ? wpOffY * 0.35 : 0) + relLy + lWalkSwing * 0.35;
			const tLz = pose.lPos[2] + (this.equipped === "bat" ? wpOffZ * 0.35 : 0) + relLz - lWalkSwing;
			this.armLPos.lerp({ x: tLx, y: tLy, z: tLz }, poseBlend);
			this.armLRot.lerp(
				{
					x: pose.lRot[0] + wpRx * 0.28 + relLRx + lWalkSwing * 0.9,
					y: pose.lRot[1] + wpRy * 0.22 + this.lagX * 0.5,
					z: pose.lRot[2] + wpRz * 0.16 + this.rollLag * 0.8 + relLRz,
				},
				poseBlend,
			);
			this.leftArmPivot.position.copy(this.armLPos);
			this.leftArmPivot.rotation.set(this.armLRot.x, this.armLRot.y, this.armLRot.z);

			const tRx = pose.rPos[0] + swayX + wpOffX * rFollow;
			const tRy = pose.rPos[1] + swayY + drawDrop * 0.8 + wpOffY * rFollow + reach * 0.08 + rWalkSwing * 0.35;
			const tRz = pose.rPos[2] + wpOffZ * rFollow - reach * 0.18 - rWalkSwing;
			this.armRPos.lerp({ x: tRx, y: tRy, z: tRz }, poseBlend);
			this.armRRot.lerp(
				{
					x: pose.rRot[0] + wpRx * 0.42 + reach * 0.28 + rWalkSwing * 0.9,
					y: pose.rRot[1] + wpRy * 0.32 - reach * 0.18 + this.lagX * 0.65,
					z: pose.rRot[2] + wpRz * 0.22 + this.rollLag + sprintTiltZ * 0.5,
				},
				poseBlend,
			);
			this.rightArmPivot.position.copy(this.armRPos);
			this.rightArmPivot.rotation.set(this.armRRot.x, this.armRRot.y, this.armRRot.z);
		}

		if (this.muzzleFlash > 0) {
			this.muzzleFlash = Math.max(0, this.muzzleFlash - dt);
			const k = this.muzzleFlash / 0.08;
			this.muzzleLight.intensity = 10.5 * k;
			this.muzzleStar.visible = true;
			this.muzzleStar.rotation.z = elapsed * 29;
			this.muzzleStar.scale.set(1.0 + k * 0.8, 1.0 + k * 0.8, 1.8 + k * 1.4);
			this.muzzleMat.opacity = k;
		} else {
			this.muzzleLight.intensity = 0;
			this.muzzleStar.visible = false;
		}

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

		for (let i = this.particles.length - 1; i >= 0; i--) {
			const pt = this.particles[i]!;
			pt.life += dt;
			if (pt.life >= pt.maxLife) {
				this.fxGroup.remove(pt.mesh);
				this.particles.splice(i, 1);
				continue;
			}
			if (pt.kind === "smoke") {
				pt.mesh.position.addScaledVector(pt.vel, dt);
				pt.mesh.scale.addScalar(dt * 0.9);
				pt.mesh.quaternion.copy(this.camera.quaternion);
				continue;
			}
			const isPaper = pt.kind === "paper";
			pt.vel.y -= (isPaper ? 2.6 : 9.2) * dt;
			if (isPaper) pt.vel.multiplyScalar(1 - dt * 1.4);
			pt.mesh.position.addScaledVector(pt.vel, dt);
			// Floor bounce + delayed brass casing ring!
			if (pt.kind === "shell" && pt.mesh.position.y < 0.015) {
				pt.mesh.position.y = 0.015;
				if (!pt.bounced) {
					pt.bounced = true;
					this.onShellBounce?.(pt.mesh.position);
				}
				pt.vel.y = Math.abs(pt.vel.y) * 0.36;
				pt.vel.x *= 0.62;
				pt.vel.z *= 0.62;
				pt.rotVel.multiplyScalar(0.5);
			}
			pt.mesh.rotation.x += pt.rotVel.x * dt;
			pt.mesh.rotation.y += pt.rotVel.y * dt;
			pt.mesh.rotation.z += pt.rotVel.z * dt;
			const fade = 1 - pt.life / pt.maxLife;
			pt.mesh.scale.setScalar(pt.kind === "shell" ? Math.min(1, fade * 3) : Math.max(0.05, fade));
		}
	}

	/** Render depth-cleared first-person arms & weapon overlay on top of the post-processed scene. */
	renderOverlay(renderer: THREE.WebGLRenderer): void {
		this.viewCamera.fov = this.camera.fov;
		this.viewCamera.aspect = this.camera.aspect;
		this.viewCamera.updateProjectionMatrix();
		const prevAuto = renderer.autoClear;
		renderer.autoClear = false;
		renderer.clearDepth();
		renderer.render(this.viewScene, this.viewCamera);
		renderer.autoClear = prevAuto;
	}

	prewarm(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
		const prevVis = {
			bat: this.models.bat.visible,
			saw: this.models.saw.visible,
			gun: this.models.gun.visible,
			muzzle: this.muzzleStar.visible,
		};
		const tempPaper = new THREE.Mesh(this.paperGeo, this.paperMat);
		const tempShell = new THREE.Mesh(this.shellGeo, this.shellMat);
		tempPaper.position.set(0, -100, 0);
		tempShell.position.set(0, -100, 0);
		this.fxGroup.add(tempPaper, tempShell);
		this.models.bat.visible = true;
		this.models.saw.visible = true;
		this.models.gun.visible = true;
		this.muzzleStar.visible = true;
		renderer.compile(scene, camera);
		renderer.compile(this.viewScene, this.viewCamera);
		this.fxGroup.remove(tempPaper, tempShell);
		this.models.bat.visible = prevVis.bat;
		this.models.saw.visible = prevVis.saw;
		this.models.gun.visible = prevVis.gun;
		this.muzzleStar.visible = prevVis.muzzle;
	}

	dispose(): void {
		for (const tr of this.tracers) {
			this.fxGroup.remove(tr.line);
			tr.line.geometry.dispose();
			(tr.line.material as THREE.Material).dispose();
		}
		this.tracers.length = 0;
		for (const pt of this.particles) this.fxGroup.remove(pt.mesh);
		this.particles.length = 0;
		this.viewScene.remove(this.viewRoot);
		this.scene.remove(this.fxGroup);
		for (const d of this.disposables) d.dispose();
	}
}
