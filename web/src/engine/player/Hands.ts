import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { closeHand, type Grip, handleCentre } from "./grip.ts";
import { HAND_RIG } from "./handRig.generated.ts";
import { handSkin, sleeveCloth } from "./surfaces.ts";

export type Side = "Left" | "Right";

/** Place of the wrist in the older arm model, which is the stand-in and also has the watch. */
const WRIST_Z = -0.305;
const DIGITS = ["T", "I", "M", "R", "P"] as const;
/** Bones in the order of the model: Hand, Forearm, then three for each digit. */
const BONES = 17;

interface Pose { at: THREE.Vector3[]; turn: THREE.Quaternion[]; centre: THREE.Vector3 }

const frame = (dir: THREE.Vector3, back: THREE.Vector3): THREE.Quaternion => {
	const z = dir.clone().normalize(), y = back.clone().addScaledVector(z, -back.dot(z)).normalize();
	return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z));
};

/** Where every bone goes for a grip, in right hand space. */
function poseFor(grip: Grip): Pose {
	const at = [new THREE.Vector3(), new THREE.Vector3()], turn = [new THREE.Quaternion(), new THREE.Quaternion()];
	const centre = new THREE.Vector3(...handleCentre(grip));
	closeHand(grip).forEach((f, i) => {
		const rest = HAND_RIG.digits[DIGITS[i]!], thumb = i === 0;
		f.bones.forEach((b, k) => {
			const from = new THREE.Vector3(...rest.joints[k]!), dir = new THREE.Vector3(...rest.joints[k + 1]!).sub(from);
			const want = new THREE.Vector3(b.bx - b.ax, b.by - b.ay, b.bz - b.az);
			let q: THREE.Quaternion;
			if (thumb) {
				// The pad of the thumb turns to the handle. Its root turns half as far, so that the skin does not wring.
				const mid = new THREE.Vector3((b.ax + b.bx) / 2, (b.ay + b.by) / 2, (b.az + b.bz) / 2), away = mid.sub(centre).setX(0);
				const swing = new THREE.Quaternion().setFromUnitVectors(dir.clone().normalize(), want.clone().normalize());
				q = frame(want, away).multiply(frame(dir, new THREE.Vector3(...rest.back)).invert());
				q.slerp(swing, k === 0 ? 0.6 : k === 1 ? 0.25 : 0);
			} else {
				const a = f.angles[k]!;
				q = frame(want, new THREE.Vector3(0, Math.cos(a), -Math.sin(a))).multiply(frame(dir, new THREE.Vector3(0, 1, 0)).invert());
			}
			at.push(new THREE.Vector3(b.ax, b.ay, b.az));
			turn.push(q);
		});
	});
	return { at, turn, centre };
}
const poses = new Map<Grip, Pose>();
const pose = (grip: Grip): Pose => {
	let p = poses.get(grip);
	if (!p) poses.set(grip, (p = poseFor(grip)));
	return p;
};

/** One arm: a skinned hand that is fixed to what it holds, and a sleeve that points back to the elbow. */
export class HandRig {
	readonly group = new THREE.Group();
	private readonly forearm = new THREE.Group();
	private readonly standIn = new THREE.Group();
	private readonly side: Side;
	private skin: THREE.SkinnedMesh | null = null;
	private bones: THREE.Bone[] = [];
	private grip: Grip | null = null;
	private step = 1;
	private readonly centre = new THREE.Vector3();
	private readonly x = new THREE.Vector3();
	private readonly y = new THREE.Vector3();
	private readonly z = new THREE.Vector3();
	private readonly wrist = new THREE.Vector3();
	private readonly hand = new THREE.Quaternion();
	private readonly q = new THREE.Quaternion();
	private readonly v = new THREE.Vector3();
	private readonly m = new THREE.Matrix4();

	private constructor(side: Side) { this.side = side; }

	/** The older arm model stays as a stand-in until the detailed one is there, or for good if it does not load. */
	static fromRig(rig: THREE.Object3D, side: Side): HandRig | null {
		const arm = rig.getObjectByName(`${side}Arm`), hand = rig.getObjectByName(`${side}Hand`);
		if (!arm || !hand) return null;
		const out = new HandRig(side);
		arm.removeFromParent();
		hand.removeFromParent();
		arm.position.set(0, 0, -WRIST_Z);
		hand.position.set(0, 0, 0);
		arm.traverse((o) => { o.frustumCulled = false; });
		hand.traverse((o) => { o.frustumCulled = false; });
		out.forearm.add(arm);
		out.standIn.add(hand);
		out.group.add(out.forearm, out.standIn);
		return out;
	}

	/** Change over to the detailed hand, cuff and sleeve. */
	wear(model: THREE.Object3D, own: (g: THREE.BufferGeometry) => THREE.BufferGeometry): void {
		const src = model.getObjectByName("HandSkin") as THREE.SkinnedMesh, left = this.side === "Left";
		const side = (o: THREE.Object3D | undefined) => {
			const m = o as THREE.Mesh, geo = left ? own(mirrored(m.geometry)) : m.geometry;
			return { geo, mat: m.material as THREE.Material };
		};
		const s = side(src), root = new THREE.Bone();
		this.bones = src.skeleton.bones.map((b) => {
			const c = new THREE.Bone();
			c.position.copy(b.position);
			if (left) c.position.x *= -1;
			root.add(c);
			return c;
		});
		if (this.bones.length !== BONES) throw new Error("unexpected hand rig");
		const skin = new THREE.SkinnedMesh(s.geo, s.mat);
		skin.add(root);
		skin.bind(new THREE.Skeleton(this.bones, this.bones.map((b) => new THREE.Matrix4().makeTranslation(-b.position.x, -b.position.y, -b.position.z))), new THREE.Matrix4());
		skin.frustumCulled = false;
		// Of the old arm only the watch stays, fitted over the new cuff.
		const old = this.forearm.children[0];
		old?.traverse((o) => { if ((o as THREE.Mesh).isMesh && !/Watch/.test(o.name)) o.visible = false; });
		for (const name of ["Cuff", "Sleeve"]) {
			const c = side(model.getObjectByName(name)), mesh = new THREE.Mesh(c.geo, c.mat);
			mesh.frustumCulled = false;
			this.forearm.add(mesh);
		}
		this.standIn.visible = false;
		this.skin = skin;
		this.grip = null;
		this.group.add(skin);
	}

	/** Set how far the fingers move to their grip in this frame. */
	blend(dt: number): void { this.step = 1 - Math.exp(-24 * dt); }

	/**
	 * Close the hand around `at`. `up` is the handle direction on the thumb side, `forward` is where the
	 * knuckles point, `elbow` is where the arm comes from. All in view space.
	 */
	hold(grip: Grip, at: THREE.Vector3, up: THREE.Vector3, forward: THREE.Vector3, elbow: THREE.Vector3, open = false): void {
		const p = pose(open ? "relaxed" : grip), centre = pose(grip).centre, t = this.grip === null ? 1 : this.step, flip = this.side === "Left" ? -1 : 1;
		this.grip = grip;
		this.centre.lerp(this.v.copy(centre).setX(centre.x * flip), t);
		this.x.copy(up).multiplyScalar(-flip).normalize();
		this.z.copy(forward).negate();
		this.z.addScaledVector(this.x, -this.z.dot(this.x)).normalize();
		this.y.crossVectors(this.z, this.x);
		this.hand.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, this.z));
		this.wrist.copy(this.centre).applyQuaternion(this.hand).negate().add(at);
		// A wrist bends about 60 degrees at most; beyond that the elbow gives way.
		const back = this.v.copy(elbow).sub(this.wrist).normalize(), bend = back.angleTo(this.z);
		if (bend > 1.0) back.lerp(this.z, 1 - 1.0 / bend).normalize();
		// The forearm shares the hand's roll as far as its own direction permits.
		this.x.addScaledVector(back, -this.x.dot(back)).normalize();
		this.y.crossVectors(back, this.x);
		this.forearm.quaternion.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, back));
		this.forearm.position.copy(this.wrist);
		// The sleeve covers the whole arm when the hand reaches far out.
		this.forearm.scale.z = Math.max(1, this.wrist.distanceTo(elbow) / 0.46);
		const body = this.skin ?? this.standIn;
		body.position.copy(this.wrist);
		body.quaternion.copy(this.hand);
		if (!this.skin) return;
		this.bones[1]!.quaternion.copy(this.hand).invert().multiply(this.forearm.quaternion);
		for (let i = 2; i < BONES; i++) {
			const b = this.bones[i]!;
			b.position.lerp(this.v.copy(p.at[i]!).setX(p.at[i]!.x * flip), t);
			this.q.copy(p.turn[i]!);
			// Mirror in the YZ plane.
			if (flip < 0) { this.q.y *= -1; this.q.z *= -1; }
			b.quaternion.slerp(this.q, t);
		}
	}
}

function mirrored(src: THREE.BufferGeometry): THREE.BufferGeometry {
	const g = src.clone();
	for (const name of ["position", "normal"]) {
		const a = g.getAttribute(name);
		for (let i = 0; i < a.count; i++) a.setX(i, -a.getX(i));
	}
	const ix = g.index!;
	for (let i = 0; i < ix.count; i += 3) { const t = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, t); }
	return g;
}

/** Load the detailed hands. A failure leaves the stand-in in place. Returns a function that cancels. */
export function loadHands(rigs: Record<Side, HandRig>, disposables: Array<{ dispose(): void }>): () => void {
	let stopped = false;
	new GLTFLoader().loadAsync("models/fp-hands.glb").then(({ scene }) => {
		if (stopped) return;
		const own = <T extends { dispose(): void }>(d: T): T => { disposables.push(d); return d; };
		scene.traverse((o) => {
			const m = o as THREE.Mesh;
			if (!m.isMesh) return;
			own(m.geometry);
			const mat = own(m.material as THREE.MeshStandardMaterial);
			for (const t of [mat.map, mat.normalMap, mat.roughnessMap]) if (t) { t.anisotropy = 8; own(t); }
			if (m.name === "HandSkin") handSkin(mat);
			else sleeveCloth(mat, m.name === "Cuff" ? "shirt" : "suit");
		});
		for (const s of ["Left", "Right"] as const) rigs[s].wear(scene, own);
		performance.mark("fp-hands-ready");
	}).catch((e) => console.warn("detailed hands not available, using the simple ones", e));
	return () => { stopped = true; };
}
