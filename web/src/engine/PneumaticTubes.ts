import * as THREE from "three";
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

/** Build a smooth pipe centerline with swept quadratic-bezier elbows at every corner (no sharp kinks). */
function buildFilletedPipeCurve(rawPoints: Vec3[], bendRadius = 0.34): THREE.CurvePath<THREE.Vector3> {
	const pts: THREE.Vector3[] = [];
	for (const p of rawPoints) {
		const v = new THREE.Vector3(p.x, p.y, p.z);
		if (pts.length === 0 || pts[pts.length - 1]!.distanceTo(v) > 0.05) {
			pts.push(v);
		}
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
		const r = Math.min(bendRadius, lenIn * 0.42, lenOut * 0.42);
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
		color: 0x7fdcc0,
		roughness: 0.04,
		metalness: 0.24,
		transparent: true,
		opacity: 0.44,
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

	// Sleek continuous overhead glass pipes (no hanging ceiling rings or hanger rods)
	const teeGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.16, 14);
	teeGeo.rotateX(Math.PI / 2);
	disposables.push(teeGeo);

	const addTubeRun = (points: Vec3[], radius = 0.052) => {
		const curve = buildFilletedPipeCurve(points, 0.34);
		if (curve.curves.length === 0) return;
		const totalLen = curve.getLength();
		const segs = Math.max(48, Math.round(totalLen * 14));
		const geo = new THREE.TubeGeometry(curve, segs, radius, 14, false);
		const mesh = new THREE.Mesh(geo, glassMat);
		group.add(mesh);
		disposables.push(geo);
	};

	// Main corridor spine running overhead down the corridor (starts clear of lobby archSign)
	addTubeRun([
		{ x: 0, y: TUBE_Y, z: layout.lobby.minZ - 0.15 },
		{ x: 0, y: TUBE_Y, z: layout.corridor.minZ + 1.4 },
	]);

	// Branch clean orthogonal overhead glass manifold into every project room & down to each cluster
	for (const room of layout.rooms) {
		if (room.clusterCenters.length === 0) continue;
		const doorZ = room.door.pos.z;
		const tee = new THREE.Mesh(teeGeo, brassMat);
		tee.position.set(0, TUBE_Y, doorZ);
		group.add(tee);

		// Group clusters by column X so multi-row rooms share one room header and one sub-header per column
		const byCol = new Map<number, { x: number; clusters: Vec3[] }>();
		let farX = 0;
		for (const cc of room.clusterCenters) {
			if (Math.abs(cc.x) > Math.abs(farX)) farX = cc.x;
			const key = Math.round(cc.x * 10);
			let col = byCol.get(key);
			if (!col) {
				col = { x: cc.x, clusters: [] };
				byCol.set(key, col);
			}
			col.clusters.push(cc);
		}

		// Single horizontal header from corridor spine to farthest column X
		if (Math.abs(farX) > 0.1) {
			addTubeRun([
				{ x: 0, y: TUBE_Y, z: doorZ },
				{ x: farX, y: TUBE_Y, z: doorZ },
			]);
		}

		for (const col of byCol.values()) {
			let minZ = doorZ;
			let maxZ = doorZ;
			for (const cc of col.clusters) {
				if (cc.z < minZ) minZ = cc.z;
				if (cc.z > maxZ) maxZ = cc.z;
			}
			if (maxZ - minZ > 0.2) {
				const colTee = new THREE.Mesh(teeGeo, brassMat);
				colTee.rotation.y = Math.PI / 2;
				colTee.position.set(col.x, TUBE_Y, doorZ);
				group.add(colTee);
				addTubeRun([
					{ x: col.x, y: TUBE_Y, z: minZ },
					{ x: col.x, y: TUBE_Y, z: maxZ },
				]);
			}
			for (const cc of col.clusters) {
				addTubeRun([
					{ x: cc.x, y: TUBE_Y, z: cc.z },
					{ x: cc.x, y: DESK_HEIGHT + 0.56, z: cc.z },
				]);
			}
		}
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
			const curve = buildFilletedPipeCurve(pts, 0.34);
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
		const curve = buildFilletedPipeCurve(pts, 0.34);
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

		const startPt = curve.getPoint(0);
		cap.position.copy(startPt);
		group.add(cap);

		const len = curve.getLength();
		activeCapsules.push({
			curve,
			mesh: cap,
			progress: 0,
			duration: Math.max(2.6, Math.min(5.0, len / 4.2)),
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
