import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildHand, type Grip, type HandData, handleCentre } from "./HandMesh.ts";
import { handSkin } from "./surfaces.ts";

export type Side = "Left" | "Right";

const WRIST_Z = -0.305;
const KNUCKLE_Z = -0.084;
const FINGER = 0.075;
/** Grid of the generated skin. Fine in the worker; coarse when it has to run on the main thread. */
const CELL = 0.0027;
const CELL_MAIN = 0.0038;

/** Bend the modelled stand-in fingers about their knuckles as an arc. */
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
	private readonly hands = new Map<Grip, THREE.Object3D>();
	private standIn: THREE.Group | null = null;
	private readonly side: Side;
	private readonly x = new THREE.Vector3();
	private readonly y = new THREE.Vector3();
	private readonly z = new THREE.Vector3();
	private readonly wrist = new THREE.Vector3();
	private readonly m = new THREE.Matrix4();

	private constructor(side: Side) { this.side = side; }

	/** The sleeve, cuff and watch come from the arm model; its hand is the stand-in until the generated skin is there. */
	static fromRig(rig: THREE.Object3D, side: Side, disposables: Array<{ dispose(): void }>): HandRig | null {
		const arm = rig.getObjectByName(`${side}Arm`), hand = rig.getObjectByName(`${side}Hand`);
		if (!arm || !hand) return null;
		const out = new HandRig(side);
		const inv = arm.matrixWorld.clone().invert();
		const batch = (root: THREE.Object3D, skip: THREE.Object3D | null, into: THREE.Group) => {
			const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
			const visit = (o: THREE.Object3D, finger: boolean) => {
				if (o === skip) return;
				const isFinger = finger || /Index|Middle|Ring|Pinky/.test(o.name);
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
					if (isFinger) curl(src, 1.5);
					const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)!;
					byMat.set(mat, [...(byMat.get(mat) ?? []), src]);
				}
				for (const c of o.children) visit(c, isFinger);
			};
			visit(root, false);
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
		batch(arm, hand, out.forearm);
		out.standIn = new THREE.Group();
		batch(hand, null, out.standIn);
		out.group.add(out.forearm, out.standIn);
		return out;
	}

	setSkin(grip: Grip, geo: THREE.BufferGeometry, mat: THREE.Material): void {
		const mesh = new THREE.Mesh(geo, mat);
		mesh.frustumCulled = false;
		mesh.visible = false;
		const old = this.hands.get(grip);
		if (old) this.group.remove(old);
		this.hands.set(grip, mesh);
		this.group.add(mesh);
	}

	/** Show every generated hand once, so that its shader compiles before it is needed. */
	showAll(on: boolean): void { for (const h of this.hands.values()) h.visible = on; }

	/**
	 * Close the hand around `at`. `up` is the handle direction on the thumb side, `forward` is where the
	 * knuckles point, `elbow` is where the arm comes from. All in view space.
	 */
	hold(grip: Grip, at: THREE.Vector3, up: THREE.Vector3, forward: THREE.Vector3, elbow: THREE.Vector3): void {
		const skin = this.hands.get(grip), hand = skin ?? this.standIn;
		for (const h of this.hands.values()) h.visible = h === skin;
		if (this.standIn) this.standIn.visible = !skin;
		if (!hand) return;
		this.x.copy(up).multiplyScalar(this.side === "Right" ? -1 : 1).normalize();
		this.z.copy(forward).negate();
		this.z.addScaledVector(this.x, -this.z.dot(this.x)).normalize();
		this.y.crossVectors(this.z, this.x);
		hand.quaternion.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, this.z));
		this.wrist.set(...handleCentre(grip)).applyQuaternion(hand.quaternion).negate().add(at);
		hand.position.copy(this.wrist);
		// A wrist bends about 60 degrees at most; beyond that the elbow gives way.
		const back = elbow.clone().sub(this.wrist).normalize(), bend = back.angleTo(this.z);
		if (bend > 1.05) back.lerp(this.z, 1 - 1.05 / bend).normalize();
		// The forearm shares the hand's roll as far as its own direction permits.
		this.x.addScaledVector(back, -this.x.dot(back)).normalize();
		this.y.crossVectors(back, this.x);
		this.forearm.quaternion.setFromRotationMatrix(this.m.makeBasis(this.x, this.y, back));
		this.forearm.position.copy(this.wrist);
	}
}

const GRIPS: Record<Side, Grip[]> = {
	Right: ["gun", "bat", "saw", "relaxed"],
	Left: ["support", "bat", "magazine", "slide", "relaxed"],
};

function toGeometry(d: HandData, mirror: boolean): THREE.BufferGeometry {
	const flip = (a: Float32Array) => { const o = a.slice(); for (let i = 0; i < o.length; i += 3) o[i] = -o[i]!; return o; };
	const index = d.index.slice();
	if (mirror) for (let i = 0; i < index.length; i += 3) { const t = index[i]!; index[i] = index[i + 1]!; index[i + 1] = t; }
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.BufferAttribute(mirror ? flip(d.position) : d.position, 3));
	g.setAttribute("normal", new THREE.BufferAttribute(mirror ? flip(d.normal) : d.normal, 3));
	g.setAttribute("aSkin", new THREE.BufferAttribute(d.skin, 2));
	g.setAttribute("aNail", new THREE.BufferAttribute(d.nail, 3));
	g.setIndex(new THREE.BufferAttribute(index, 1));
	return g;
}

/** Grow the skins in a worker and fit each one when it is ready. Returns a function that stops the work. */
export function growHands(rigs: Record<Side, HandRig>, disposables: Array<{ dispose(): void }>): () => void {
	const mat = handSkin();
	disposables.push(mat);
	const all: Grip[] = ["gun", "support", "bat", "saw", "magazine", "slide", "relaxed"];
	const pending = new Set(all);
	let stopped = false, worker: Worker | null = null;
	const fit = (grip: Grip, d: HandData) => {
		if (stopped || !pending.delete(grip)) return;
		for (const side of ["Right", "Left"] as const) {
			if (!GRIPS[side].includes(grip)) continue;
			const geo = toGeometry(d, side === "Left");
			disposables.push(geo);
			rigs[side].setSkin(grip, geo, mat);
		}
		if (pending.size === 0) { worker?.terminate(); performance.mark("fp-hands-ready"); }
	};
	// One grip per idle slot when workers are not available.
	const onMain = () => {
		worker?.terminate();
		const next = () => {
			const grip = pending.values().next().value;
			if (stopped || !grip) return;
			fit(grip, buildHand(grip, CELL_MAIN));
			setTimeout(next, 60);
		};
		setTimeout(next, 60);
	};
	try {
		worker = new Worker(new URL("./hand.worker.ts", import.meta.url), { type: "module" });
		worker.onmessage = (e: MessageEvent<{ grip: Grip; data: HandData }>) => fit(e.data.grip, e.data.data);
		worker.onerror = onMain;
		worker.postMessage({ grips: all, cell: CELL });
	} catch {
		onMain();
	}
	return () => { stopped = true; worker?.terminate(); };
}
