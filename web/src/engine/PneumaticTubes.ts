import * as THREE from "three";
import { chamferBox, mergeParts } from "./materials/geometry.ts";
import type { HandoffLink } from "../../../src/shared/types.ts";
import {
	buildMessageTubeSpline,
	DESK_HEIGHT,
	type DeskSlot,
	type FloorLayout,
	TUBE_Y,
	type Vec3,
} from "./FloorLayout.ts";

interface ActiveCapsule {
	curve: THREE.Curve<THREE.Vector3>;
	mesh: THREE.Group;
	progress: number;
	duration: number;
	toPos: Vec3;
	toDesk?: DeskSlot;
	fromName: string;
	toLabel: string;
	body: string;
	urgent: boolean;
	color: number;
}

/** A paper slip that came out of the tube. It falls onto the desk and stays there until newer slips push it out. */
interface PaperSlip {
	mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
	tex: THREE.CanvasTexture;
	from: THREE.Vector3;
	to: THREE.Vector3;
	yaw: number;
	age: number;
	deskKey: string;
}

const SLIP_FALL_S = 1.15;
const MAX_SLIPS = 24;
const MAX_SLIPS_PER_DESK = 4;

export interface PneumaticTubeSystem {
	group: THREE.Group;
	launchMessage(opts: {
		fromPos: Vec3;
		toPos: Vec3;
		/** The slip comes to rest here. */
		toDesk?: DeskSlot;
		fromName: string;
		toLabel: string;
		body: string;
		priority: "urgent" | "normal" | "fyi";
	}): void;
	setHandoffLinks(links: HandoffLink[], desksByAgent: Map<string, DeskSlot>): void;
	update(dt: number): void;
	dispose(): void;
}

function makeMemoTexture(
	fromName: string,
	toLabel: string,
	body: string,
	urgent: boolean,
	maxAniso = 8,
): THREE.CanvasTexture {
	const canvas = document.createElement("canvas");
	canvas.width = 512;
	canvas.height = 176;
	const ctx = canvas.getContext("2d")!;

	// Warm cream Lumon inter-office memo slip
	ctx.fillStyle = urgent ? "#fff1f2" : "#f5f4ec";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.strokeStyle = urgent ? "#d91c34" : "#245749";
	ctx.lineWidth = 6;
	ctx.strokeRect(3, 3, canvas.width - 6, canvas.height - 6);

	ctx.fillStyle = urgent ? "#a80d22" : "#0e3b30";
	ctx.fillRect(6, 6, canvas.width - 12, 40);
	ctx.fillStyle = "#ffffff";
	ctx.font = '700 18px "SF Mono", Menlo, monospace';
	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillText(`MEMO · ${fromName.toUpperCase()} → ${toLabel.toUpperCase()}`.slice(0, 42), 18, 26);

	ctx.fillStyle = "#18201e";
	ctx.font = '500 20px "Helvetica Neue", Helvetica, Arial, sans-serif';
	const words = body.slice(0, 96).split(/\s+/);
	let line = "";
	let y = 78;
	for (const w of words) {
		const test = line ? `${line} ${w}` : w;
		if (test.length > 36) {
			ctx.fillText(line, 18, y);
			line = w;
			y += 30;
			if (y > 152) break;
		} else {
			line = test;
		}
	}
	if (line && y <= 152) ctx.fillText(line, 18, y);

	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = maxAniso;
	return tex;
}

/** Radius of the glass bends, and of the hidden turn inside a diverter box. */
const BEND = 0.5;
const DIVERTER_TURN = 0.15;
const PIPE = 0.052;

/** Build a smooth pipe centerline with swept quadratic-bezier elbows at every corner (no sharp kinks). */
function buildFilletedPipeCurve(rawPoints: Vec3[], radiusAt: (p: THREE.Vector3) => number = () => BEND): THREE.CurvePath<THREE.Vector3> {
	const pts: THREE.Vector3[] = [];
	for (const p of rawPoints) {
		const v = new THREE.Vector3(p.x, p.y, p.z);
		if (pts.length && pts[pts.length - 1]!.distanceTo(v) <= 0.05) continue;
		// A point in the middle of a straight run would shorten the bend beside it.
		const a = pts[pts.length - 2], b = pts[pts.length - 1];
		if (a && b && b.clone().sub(a).normalize().dot(v.clone().sub(b).normalize()) > 0.995) pts.pop();
		pts.push(v);
	}
	const path = new THREE.CurvePath<THREE.Vector3>();
	if (pts.length < 2) return path;
	if (pts.length === 2) {
		path.add(new THREE.LineCurve3(pts[0]!, pts[1]!));
		return path;
	}
	let cursor = pts[0]!.clone();
	for (let i = 1; i < pts.length - 1; i++) {
		const prev = pts[i - 1]!;
		const curr = pts[i]!;
		const next = pts[i + 1]!;
		const vIn = new THREE.Vector3().subVectors(curr, prev);
		const vOut = new THREE.Vector3().subVectors(next, curr);
		const lenIn = vIn.length();
		const lenOut = vOut.length();
		if (lenIn < 0.05 || lenOut < 0.05) continue;
		const dIn = vIn.divideScalar(lenIn);
		const dOut = vOut.divideScalar(lenOut);
		const dot = dIn.dot(dOut);
		if (dot > 0.995) {
			// Nearly straight — skip fillet
			continue;
		}
		const r = Math.min(radiusAt(curr), lenIn * 0.46, lenOut * 0.46);
		const pIn = curr.clone().addScaledVector(dIn, -r);
		const pOut = curr.clone().addScaledVector(dOut, r);
		if (cursor.distanceTo(pIn) > 0.02) {
			path.add(new THREE.LineCurve3(cursor, pIn));
		}
		path.add(new THREE.QuadraticBezierCurve3(pIn, curr.clone(), pOut));
		cursor = pOut;
	}
	const last = pts[pts.length - 1]!;
	if (cursor.distanceTo(last) > 0.02) {
		path.add(new THREE.LineCurve3(cursor, last));
	}
	return path;
}

export function buildPneumaticTubes(layout: FloorLayout, maxAniso = 8): PneumaticTubeSystem {
	const group = new THREE.Group();
	// These lights always exist: a new light would make the GPU recompile every lit shader (a 400 ms freeze at launch).
	const capsuleLights = [0, 1].map(() => new THREE.PointLight(0xffffff, 0, 3.2, 2));
	group.add(...capsuleLights);
	group.name = "PneumaticTubes";

	const glassMat = new THREE.MeshPhysicalMaterial({
		color: 0xa9d8c8,
		roughness: 0.04,
		metalness: 0.24,
		transparent: true,
		opacity: 0.3,
		clearcoat: 1.0,
		clearcoatRoughness: 0.04,
		depthWrite: false,
	});
	const brassMat = new THREE.MeshStandardMaterial({
		color: 0xb89448,
		roughness: 0.24,
		metalness: 0.94,
	});
	const disposables: Array<{ dispose: () => void }> = [glassMat, brassMat];

	// The network as a graph: straight edges between nodes. A corner of two pipes is a glass bend; where three or more
	// meet, the pipes end in a steel diverter box, as in a real pneumatic post.
	const nodes = new Map<string, { p: Vec3; to: Set<string> }>();
	const keyOf = (p: Vec3) => `${Math.round(p.x * 20)},${Math.round(p.y * 20)},${Math.round(p.z * 20)}`;
	const node = (p: Vec3) => {
		const k = keyOf(p);
		if (!nodes.has(k)) nodes.set(k, { p, to: new Set() });
		return k;
	};
	const chain = (points: Vec3[]) => {
		for (let i = 1; i < points.length; i++) {
			const a = node(points[i - 1]!), b = node(points[i]!);
			if (a === b) continue;
			nodes.get(a)!.to.add(b);
			nodes.get(b)!.to.add(a);
		}
	};
	const served = layout.rooms.filter((r) => r.clusterCenters.length > 0);
	const at = (x: number, z: number, y = TUBE_Y): Vec3 => ({ x, y, z });
	const doorZs = [...new Set(served.map((r) => r.door.pos.z))];
	chain([layout.lobby.minZ - 0.15, ...doorZs, layout.corridor.minZ + 1.4].sort((a, b) => b - a).map((z) => at(0, z)));
	for (const room of served) {
		const doorZ = room.door.pos.z, side = Math.sign(room.door.pos.x) || 1;
		const cols = new Map<number, Vec3[]>();
		for (const cc of room.clusterCenters) {
			const k = Math.round(cc.x * 10);
			cols.set(k, [...(cols.get(k) ?? []), cc]);
		}
		const xs = [...cols.values()].map((l) => l[0]!.x);
		chain([0, ...xs].sort((a, b) => (a - b) * side).map((x) => at(x, doorZ)));
		for (const list of cols.values()) {
			const x = list[0]!.x;
			chain([doorZ, ...list.map((c) => c.z)].sort((a, b) => a - b).map((z) => at(x, z)));
			for (const c of list) chain([at(x, c.z), at(x, c.z, DESK_HEIGHT + 0.56)]);
		}
	}
	const collinear = (k: string) => {
		const n = nodes.get(k)!, [a, b] = [...n.to].map((t) => nodes.get(t)!.p);
		if (!a || !b) return false;
		const u = new THREE.Vector3(a.x - n.p.x, a.y - n.p.y, a.z - n.p.z).normalize(), v = new THREE.Vector3(b.x - n.p.x, b.y - n.p.y, b.z - n.p.z).normalize();
		return u.dot(v) < -0.995;
	};
	const isDiverter = (k: string) => (nodes.get(k)?.to.size ?? 0) > 2;
	const turnAt = (p: THREE.Vector3) => (isDiverter(keyOf(p)) ? DIVERTER_TURN : BEND);

	const glassParts: THREE.BufferGeometry[] = [], steelParts: THREE.BufferGeometry[] = [], ringParts: THREE.BufferGeometry[] = [];
	const zAxis = new THREE.Vector3(0, 0, 1);
	const coupling = (p: THREE.Vector3, dir: THREE.Vector3, len = 0.05) => {
		// A ring with thickness and an open bore: the carrier passes through it.
		const r = PIPE + 0.009, h = len / 2, ring = [[PIPE, -h], [r - 0.002, -h], [r, -h + 0.002], [r, h - 0.002], [r - 0.002, h], [PIPE, h]].map(([x, y]) => new THREE.Vector2(x, y));
		const g = new THREE.LatheGeometry(ring, 28).rotateX(Math.PI / 2);
		g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(zAxis, dir));
		ringParts.push(g.translate(p.x, p.y, p.z));
	};
	const run = (keys: string[]) => {
		const curve = buildFilletedPipeCurve(keys.map((k) => nodes.get(k)!.p), turnAt);
		for (const c of curve.curves) {
			const bend = c instanceof THREE.QuadraticBezierCurve3;
			glassParts.push(new THREE.TubeGeometry(c, bend ? 22 : 1, PIPE, 26, false));
			// Glass comes in lengths: a coupling at both ends of each bend and every 2.4 m on a straight.
			if (bend) { coupling(c.getPoint(0), c.getTangent(0)); coupling(c.getPoint(1), c.getTangent(1)); }
			else for (let i = 1, n = Math.round(c.getLength() / 2.4); i < n; i++) coupling(c.getPoint(i / n), c.getTangent(0));
		}
	};
	const done = new Set<string>();
	const edge = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
	for (const [k, n] of nodes) {
		if (n.to.size === 2) continue; // a run starts at an end or at a diverter
		for (const first of n.to) {
			if (done.has(edge(k, first))) continue;
			const keys = [k];
			let prev = k, cur: string | undefined = first;
			while (cur) {
				done.add(edge(prev, cur));
				if (nodes.get(cur)!.to.size !== 2 || !collinear(cur)) keys.push(cur);
				if (nodes.get(cur)!.to.size !== 2) break;
				const next: string | undefined = [...nodes.get(cur)!.to].find((t) => t !== prev);
				prev = cur;
				cur = next;
			}
			run(keys);
		}
	}
	for (const [k, n] of nodes) {
		if (!isDiverter(k)) continue;
		const { x, y, z } = n.p;
		steelParts.push(chamferBox(0.34, 0.15, 0.34, 0.006).translate(x, y, z), chamferBox(0.3, 0.012, 0.3, 0.003).translate(x, y - 0.079, z));
		for (const t of n.to) {
			const q = nodes.get(t)!.p, d = new THREE.Vector3(q.x - x, q.y - y, q.z - z).normalize();
			coupling(new THREE.Vector3(x, y, z).addScaledVector(d, d.y ? 0.095 : 0.19), d, 0.06);
		}
	}
	const steelMat = new THREE.MeshStandardMaterial({ color: 0xc3c7c2, roughness: 0.42, metalness: 0.2 });
	disposables.push(steelMat);
	for (const [parts, mat] of [[glassParts, glassMat], [ringParts, brassMat], [steelParts, steelMat]] as const) {
		if (!parts.length) continue;
		const geo = mergeParts(parts.map((g) => g));
		const mesh = new THREE.Mesh(geo, mat);
		mesh.castShadow = false;
		group.add(mesh);
		disposables.push(geo);
	}

	// The carrier: a clear barrel with a rolled sheet inside, felt rings that seal against the pipe, and brass end caps.
	const along = (r0: number, r1: number, len: number, seg = 24, open = false) => new THREE.CylinderGeometry(r0, r1, len, seg, 1, open).rotateX(Math.PI / 2);
	const carrier = {
		barrel: along(0.05, 0.05, 0.27, 24, true),
		roll: along(0.034, 0.036, 0.22, 20),
		band: along(0.0368, 0.0368, 0.034, 20, true),
		felt: along(0.057, 0.057, 0.024),
		cap: along(0.052, 0.044, 0.022),
		knob: along(0.014, 0.018, 0.016, 14),
	};
	const barrelMat = new THREE.MeshStandardMaterial({ color: 0xe9e4d2, roughness: 0.08, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthWrite: false });
	const paperMat = new THREE.MeshStandardMaterial({ color: 0xe8e2cf, roughness: 0.9 });
	const feltMat = new THREE.MeshStandardMaterial({ color: 0x15231c, roughness: 1 });
	const sharedMats: THREE.Material[] = [brassMat, barrelMat, paperMat, feltMat];
	disposables.push(...Object.values(carrier), barrelMat, paperMat, feltMat);

	const activeCapsules: ActiveCapsule[] = [];
	const slips: PaperSlip[] = [];
	// 24 cm teleprinter slip with a slight curl, lying in the xz plane.
	const slipGeo = new THREE.PlaneGeometry(0.24, 0.083, 6, 1).rotateX(-Math.PI / 2);
	for (let i = 0; i < slipGeo.attributes.position!.count; i++) {
		const x = slipGeo.attributes.position!.getX(i) / 0.12;
		slipGeo.attributes.position!.setY(i, 0.004 * x * x * (x > 0 ? 1.6 : 0.7));
	}
	slipGeo.computeVertexNormals();
	disposables.push(slipGeo);
	const dropSlip = (slip: PaperSlip) => {
		group.remove(slip.mesh);
		slip.tex.dispose();
		slip.mesh.material.dispose();
		slips.splice(slips.indexOf(slip), 1);
	};
	const handoffGroup = new THREE.Group();
	handoffGroup.name = "HandoffBeams";
	group.add(handoffGroup);
	const handoffMat = new THREE.MeshStandardMaterial({
		color: 0xffbe5c,
		emissive: 0xffaa33,
		emissiveIntensity: 1.8,
		transparent: true,
		opacity: 0.72,
		roughness: 0.2,
	});
	disposables.push(handoffMat);
	let handoffKey = "";
	let pulseElapsed = 0;

	const setHandoffLinks: PneumaticTubeSystem["setHandoffLinks"] = (links, desksByAgent) => {
		const nextKey = links.map((l) => `${l.fromId}->${l.toId}`).sort().join("|");
		if (nextKey === handoffKey) return;
		handoffKey = nextKey;
		while (handoffGroup.children.length > 0) {
			const c = handoffGroup.children[0] as THREE.Mesh;
			handoffGroup.remove(c);
			c.geometry?.dispose();
		}
		for (const link of links.slice(0, 8)) {
			const a = desksByAgent.get(link.fromId);
			const b = desksByAgent.get(link.toId);
			if (!a || !b) continue;
			const pts = buildMessageTubeSpline(layout, a.tubeDropTop, b.tubeDropTop);
			const curve = buildFilletedPipeCurve(pts, turnAt);
			if (curve.curves.length === 0) continue;
			const geo = new THREE.TubeGeometry(curve, Math.max(48, Math.round(curve.getLength() * 14)), 0.018, 8, false);
			handoffGroup.add(new THREE.Mesh(geo, handoffMat));
		}
	};

	const spawnSlip = (desk: DeskSlot, fromName: string, toLabel: string, body: string, urgent: boolean) => {
		const tex = makeMemoTexture(fromName, toLabel, body, urgent, maxAniso);
		const mesh = new THREE.Mesh(slipGeo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.86, side: THREE.DoubleSide }));
		const same = slips.filter((s) => s.deskKey === desk.key);
		if (same.length >= MAX_SLIPS_PER_DESK) dropSlip(same[0]!);
		else if (slips.length >= MAX_SLIPS) dropSlip(slips[0]!);
		// Next to the terminal on the free side, a hand's width towards the seat. Each slip lies a little differently.
		const { terminalPos: t, seatPos: s } = desk;
		const len = Math.hypot(s.x - t.x, s.z - t.z) || 1;
		const fx = (s.x - t.x) / len;
		const fz = (s.z - t.z) / len;
		const side = 0.36 + (Math.random() - 0.5) * 0.07;
		const near = 0.14 + (Math.random() - 0.5) * 0.08;
		const to = new THREE.Vector3(t.x + fx * near + fz * side, DESK_HEIGHT + 0.005 + same.length * 0.0012, t.z + fz * near - fx * side);
		const from = new THREE.Vector3(desk.tubeDropTop.x, DESK_HEIGHT + 0.52, desk.tubeDropTop.z).lerp(to, 0.25);
		from.y = DESK_HEIGHT + 0.52;
		mesh.position.copy(from);
		group.add(mesh);
		// The text faces the person who sits there.
		slips.push({ mesh, tex, from, to, yaw: Math.atan2(fx, fz) + (Math.random() - 0.5) * 0.5, age: 0, deskKey: desk.key });
	};

	const launchMessage: PneumaticTubeSystem["launchMessage"] = ({
		fromPos,
		toPos,
		toDesk,
		fromName,
		toLabel,
		body,
		priority,
	}) => {
		const pts = buildMessageTubeSpline(layout, fromPos, toPos);
		const curve = buildFilletedPipeCurve(pts, turnAt);
		if (curve.curves.length === 0) return;
		const urgent = priority === "urgent";
		const color = urgent ? 0xff2f42 : priority === "fyi" ? 0x70f0c8 : 0xffbe5c;
		// Only the paper band shows the priority. It glows a little, so that it reads through the pipe.
		const bandMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.45, roughness: 0.6 });
		const cap = new THREE.Group();
		const add = (geo: THREE.BufferGeometry, mat: THREE.Material, z = 0, flip = false) => {
			const m = new THREE.Mesh(geo, mat);
			m.position.z = z;
			if (flip) m.rotation.y = Math.PI;
			cap.add(m);
		};
		add(carrier.roll, paperMat);
		add(carrier.band, bandMat);
		add(carrier.barrel, barrelMat);
		for (const side of [-1, 1]) {
			add(carrier.felt, feltMat, side * 0.128);
			add(carrier.cap, brassMat, side * 0.15, side > 0);
			add(carrier.knob, brassMat, side * 0.168, side > 0);
		}

		cap.scale.setScalar(0.72); // short and slim enough for the bends
		const startPt = curve.getPoint(0);
		cap.position.copy(startPt);
		group.add(cap);

		const len = curve.getLength();
		activeCapsules.push({
			curve,
			mesh: cap,
			progress: 0,
			duration: Math.max(2.6, Math.min(9, len / 5.2)),
			toPos,
			toDesk,
			fromName,
			toLabel,
			body,
			urgent,
			color,
		});
	};

	const update = (dt: number) => {
		pulseElapsed += dt;
		capsuleLights.forEach((l, k) => {
			const c = activeCapsules[activeCapsules.length - 1 - k];
			l.intensity = c ? 0.2 : 0;
			if (!c) return;
			l.position.copy(c.mesh.position);
			l.color.setHex(c.color);
		});
		handoffMat.emissiveIntensity = 0.5 + Math.sin(pulseElapsed * 4.2) * 0.2;
		handoffMat.opacity = 0.3 + Math.sin(pulseElapsed * 4.2) * 0.1;
		for (let i = activeCapsules.length - 1; i >= 0; i--) {
			const c = activeCapsules[i]!;
			c.progress += dt / c.duration;
			if (c.progress >= 1) {
				if (c.toDesk) spawnSlip(c.toDesk, c.fromName, c.toLabel, c.body, c.urgent);
				group.remove(c.mesh);
				c.mesh.traverse((o) => {
					if ((o as THREE.Mesh).isMesh) {
						const m = (o as THREE.Mesh).material;
						if (!Array.isArray(m) && !sharedMats.includes(m)) m.dispose();
					}
				});
				activeCapsules.splice(i, 1);
				continue;
			}
			const t = c.progress;
			// Smooth ease in/out travel
			const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
			const pt = c.curve.getPoint(eased);
			const tan = c.curve.getTangent(eased);
			c.mesh.position.copy(pt);
			c.mesh.lookAt(pt.clone().add(tan));
		}

		for (const m of slips) {
			if (m.age >= SLIP_FALL_S) continue;
			m.age = Math.min(SLIP_FALL_S, m.age + dt);
			// Paper glides: it swings from side to side, tips into each swing, and settles flat.
			const t = m.age / SLIP_FALL_S;
			const free = 1 - t * t;
			const swing = Math.sin(t * 9.5) * free;
			m.mesh.position.lerpVectors(m.from, m.to, 1 - (1 - t) ** 1.7);
			m.mesh.position.x += Math.cos(m.yaw) * swing * 0.06;
			m.mesh.position.z -= Math.sin(m.yaw) * swing * 0.06;
			m.mesh.position.y = m.to.y + (m.from.y - m.to.y) * (1 - t ** 1.35);
			m.mesh.rotation.set(Math.cos(t * 7) * free * 0.35, m.yaw + free * 0.9, -Math.cos(t * 9.5) * free * 0.55, "YXZ");
		}
	};

	const dispose = () => {
		while (handoffGroup.children.length > 0) {
			const c = handoffGroup.children[0] as THREE.Mesh;
			handoffGroup.remove(c);
			c.geometry?.dispose();
		}
		for (const c of activeCapsules) {
			group.remove(c.mesh);
			c.mesh.traverse((o) => {
				if ((o as THREE.Mesh).isMesh) {
					const m = (o as THREE.Mesh).material;
					if (!Array.isArray(m) && !sharedMats.includes(m)) m.dispose();
				}
			});
		}
		activeCapsules.length = 0;
		for (const d of disposables) d.dispose();
		while (slips[0]) dropSlip(slips[0]);
	};

	return { group, launchMessage, setHandoffLinks, update, dispose };
}
