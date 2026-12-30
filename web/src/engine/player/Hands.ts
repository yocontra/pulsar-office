import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type Side = "Left" | "Right";
export type Grip = "relaxed" | "fist" | "trigger";
/** Extra finger bend in radians on top of the modelled, half-open hand. */
const CURL: Record<Grip, { index: number; rest: number }> = {
	relaxed: { index: 0.2, rest: 0.35 },
	fist: { index: 1.55, rest: 1.65 },
	trigger: { index: 0.75, rest: 1.65 },
};
const WRIST_Z = -0.305;
const KNUCKLE_Z = -0.084;
const FINGER = 0.075;
/** Centre of a held handle, from the wrist: under the finger roots, against the palm. */
const HANDLE = new THREE.Vector3(0, -0.037, -0.082);

/** Bend a finger about its knuckle as a constant-curvature arc. */
function curl(geo: THREE.BufferGeometry, angle: number): void {
	const pos = geo.getAttribute("position"), nor = geo.getAttribute("normal"), k = angle / FINGER;
	for (let i = 0; i < pos.count; i++) {
		const s = KNUCKLE_Z - pos.getZ(i);
		if (s <= 0) continue;
		const y = pos.getY(i), arc = Math.min(s, FINGER), a = k * arc, over = s - arc;
		const c = Math.cos(a), n = Math.sin(a);
		pos.setY(i, -(1 - c) / k + y * c - over * n);
		pos.setZ(i, KNUCKLE_Z - n / k - y * n - over * c);
		const ny = nor.getY(i), nz = nor.getZ(i);
		nor.setY(i, ny * c + nz * n);
		nor.setZ(i, nz * c - ny * n);
	}
}

/** One arm in two parts: a hand fixed to what it holds, and a forearm that points back to the elbow. */
export class HandRig {
	readonly group = new THREE.Group();
	private readonly forearm = new THREE.Group();
	private readonly hands = new Map<Grip, THREE.Group>();
	private readonly side: Side;
	private readonly x = new THREE.Vector3();
	private readonly y = new THREE.Vector3();
	private readonly z = new THREE.Vector3();
	private readonly wrist = new THREE.Vector3();
	private readonly m = new THREE.Matrix4();

	private constructor(side: Side) { this.side = side; }

	static fromRig(rig: THREE.Object3D, side: Side, grips: Grip[], disposables: Array<{ dispose(): void }>): HandRig | null {
		const arm = rig.getObjectByName(`${side}Arm`), hand = rig.getObjectByName(`${side}Hand`);
		if (!arm || !hand) return null;
		const out = new HandRig(side);
		const inv = arm.matrixWorld.clone().invert();
		const batch = (root: THREE.Object3D, skip: THREE.Object3D | null, grip: Grip | null, into: THREE.Group) => {
			const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
			const visit = (o: THREE.Object3D, name: string) => {
				if (o === skip) return;
				const label = /Index|Middle|Ring|Pinky/.exec(o.name)?.[0] ?? name;
				const mesh = o as THREE.Mesh;
				if (mesh.isMesh) {
					const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
					for (const a of Object.keys(src.attributes)) if (!["position", "normal", "uv"].includes(a)) src.deleteAttribute(a);
					// Quantised or interleaved attributes become plain floats, so that they can be bent and merged.
					for (const a of ["position", "normal", "uv"]) {
						const at = src.getAttribute(a), n = src.getAttribute("position").count, size = a === "uv" ? 2 : 3;
						const f = new Float32Array(n * size);
						if (at) for (let i = 0; i < n; i++) for (let c = 0; c < size; c++) f[i * size + c] = at.getComponent(i, c);
						src.setAttribute(a, new THREE.BufferAttribute(f, size));
					}
					src.applyMatrix4(inv.clone().multiply(mesh.matrixWorld)).translate(0, 0, -WRIST_Z);
					if (grip && label) curl(src, label === "Index" ? CURL[grip].index : CURL[grip].rest);
					const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)!;
					byMat.set(mat, [...(byMat.get(mat) ?? []), src]);
				}
				for (const c of o.children) visit(c, label);
			};
			visit(root, "");
			for (const [mat, geos] of byMat) {
				const merged = mergeGeometries(geos, false);
				geos.forEach((g) => g.dispose());
				if (!merged) continue;
				disposables.push(merged);
				const mesh = new THREE.Mesh(merged, mat);
				mesh.frustumCulled = false;
				into.add(mesh);
			}
		};
		batch(arm, hand, null, out.forearm);
		for (const g of grips) {
			const h = new THREE.Group();
			batch(hand, null, g, h);
			h.visible = false;
			out.hands.set(g, h);
			out.group.add(h);
		}
		out.group.add(out.forearm);
		return out;
	}

	/**
	 * Close the hand around `at`. `up` is the handle direction on the thumb side, `forward` is where the
	 * knuckles point, `elbow` is where the arm comes from. All in view space.
	 */
	hold(grip: Grip, at: THREE.Vector3, up: THREE.Vector3, forward: THREE.Vector3, elbow: THREE.Vector3): void {
		for (const [g, h] of this.hands) h.visible = g === grip;
		const hand = this.hands.get(grip) ?? this.hands.values().next().value;
		if (!hand) return;
		hand.visible = true;
		this.x.copy(up).multiplyScalar(this.side === "Right" ? -1 : 1).normalize();
		this.z.copy(forward).negate();
		this.z.addScaledVector(this.x, -this.z.dot(this.x)).normalize();
		this.y.crossVectors(this.z, this.x);
		hand.quaternion.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, this.z));
		this.wrist.copy(HANDLE).applyQuaternion(hand.quaternion).negate().add(at);
		hand.position.copy(this.wrist);
		// The forearm shares the hand's roll as far as its own direction permits.
		const back = this.z.copy(elbow).sub(this.wrist).normalize();
		this.x.addScaledVector(back, -this.x.dot(back)).normalize();
		this.y.crossVectors(back, this.x);
		this.forearm.quaternion.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, back));
		this.forearm.position.copy(this.wrist);
	}
}
