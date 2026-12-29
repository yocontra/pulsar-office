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
	curve: THREE.CatmullRomCurve3;
	mesh: THREE.Group;
	progress: number;
	duration: number;
	toPos: Vec3;
	fromName: string;
	toLabel: string;
	body: string;
	urgent: boolean;
}

interface FloatingMemo {
	sprite: THREE.Sprite;
	tex: THREE.CanvasTexture;
	age: number;
	ttl: number;
	baseY: number;
}

export interface PneumaticTubeSystem {
	group: THREE.Group;
	launchMessage(opts: {
		fromPos: Vec3;
		toPos: Vec3;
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

export function buildPneumaticTubes(layout: FloorLayout, maxAniso = 8): PneumaticTubeSystem {
	const group = new THREE.Group();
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

	// Shared collar/rod geometry instanced across all pneumatic tube runs
	const collarGeo = new THREE.TorusGeometry(0.06, 0.009, 8, 18);
	const rodGeo = new THREE.CylinderGeometry(0.007, 0.007, 1, 8);
	disposables.push(collarGeo, rodGeo);
	const collarMatrices: THREE.Matrix4[] = [];
	const rodMatrices: THREE.Matrix4[] = [];
	const tmpDummy = new THREE.Object3D();
	const zAxis = new THREE.Vector3(0, 0, 1);

	const addTubeRun = (points: Vec3[], radius = 0.052, ceilingY?: number) => {
		const vecs = points.map((p) => new THREE.Vector3(p.x, p.y, p.z));
		const curve = new THREE.CatmullRomCurve3(vecs, false, "catmullrom", 0.14);
		const geo = new THREE.TubeGeometry(curve, Math.max(12, points.length * 8), radius, 14, false);
		const mesh = new THREE.Mesh(geo, glassMat);
		group.add(mesh);
		disposables.push(geo);

		// Brass clamp collars anchored straight up to ceiling via thin hanger rods (zero floating rings!)
		const collarScale = (radius + 0.008) / 0.06;
		const steps = Math.max(2, Math.floor(curve.getLength() / 2.6));
		for (let i = 1; i < steps; i++) {
			const t = i / steps;
			const pt = curve.getPoint(t);
			const tan = curve.getTangent(t);
			tmpDummy.position.copy(pt);
			tmpDummy.quaternion.setFromUnitVectors(zAxis, tan);
			tmpDummy.scale.set(collarScale, collarScale, 1);
			tmpDummy.updateMatrix();
			collarMatrices.push(tmpDummy.matrix.clone());
			if (ceilingY !== undefined && Math.abs(tan.y) < 0.4 && ceilingY > pt.y + 0.05) {
				const rodH = ceilingY - pt.y;
				tmpDummy.position.set(pt.x, pt.y + rodH * 0.5, pt.z);
				tmpDummy.quaternion.identity();
				tmpDummy.scale.set(1, rodH, 1);
				tmpDummy.updateMatrix();
				rodMatrices.push(tmpDummy.matrix.clone());
			}
		}
	};

	// Main corridor spine running overhead down the Severed Corridor (starts clear of lobby archSign)
	addTubeRun(
		[
			{ x: 0, y: TUBE_Y, z: layout.lobby.minZ - 0.15 },
			{ x: 0, y: TUBE_Y, z: layout.corridor.minZ + 1.4 },
		],
		0.052,
		layout.corridor.ceilingY,
	);

	// Branch overhead glass tubes into every project room & down to every diamond desk cluster
	for (const room of layout.rooms) {
		for (const cc of room.clusterCenters) {
			addTubeRun(
				[
					{ x: 0, y: TUBE_Y, z: room.door.pos.z },
					{ x: cc.x, y: TUBE_Y, z: room.door.pos.z },
					{ x: cc.x, y: TUBE_Y, z: cc.z },
					{ x: cc.x, y: DESK_HEIGHT + 0.56, z: cc.z },
				],
				0.052,
				room.ceilingY,
			);
		}
	}

	if (collarMatrices.length > 0) {
		const collarInst = new THREE.InstancedMesh(collarGeo, brassMat, collarMatrices.length);
		collarMatrices.forEach((m, i) => collarInst.setMatrixAt(i, m));
		collarInst.instanceMatrix.needsUpdate = true;
		group.add(collarInst);
	}
	if (rodMatrices.length > 0) {
		const rodInst = new THREE.InstancedMesh(rodGeo, brassMat, rodMatrices.length);
		rodMatrices.forEach((m, i) => rodInst.setMatrixAt(i, m));
		rodInst.instanceMatrix.needsUpdate = true;
		group.add(rodInst);
	}

	const capsuleBodyGeo = new THREE.CylinderGeometry(0.042, 0.042, 0.24, 14);
	capsuleBodyGeo.rotateX(Math.PI / 2);
	const capsuleCapGeo = new THREE.SphereGeometry(0.044, 12, 10);
	disposables.push(capsuleBodyGeo, capsuleCapGeo);

	const activeCapsules: ActiveCapsule[] = [];
	const memos: FloatingMemo[] = [];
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
			const curve = new THREE.CatmullRomCurve3(
				pts.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
				false,
				"catmullrom",
				0.14,
			);
			const geo = new THREE.TubeGeometry(curve, Math.max(12, pts.length * 8), 0.018, 8, false);
			handoffGroup.add(new THREE.Mesh(geo, handoffMat));
		}
	};

	const spawnMemo = (pos: Vec3, fromName: string, toLabel: string, body: string, urgent: boolean) => {
		const tex = makeMemoTexture(fromName, toLabel, body, urgent, maxAniso);
		const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
		const sprite = new THREE.Sprite(mat);
		const baseY = DESK_HEIGHT + 1.28;
		sprite.position.set(pos.x, baseY, pos.z);
		sprite.scale.set(0.95, 0.33, 1);
		sprite.renderOrder = 20;
		group.add(sprite);
		memos.push({ sprite, tex, age: 0, ttl: 6.5, baseY });
		if (memos.length > 10) {
			const old = memos.shift()!;
			group.remove(old.sprite);
			old.tex.dispose();
			old.sprite.material.dispose();
		}
	};

	const launchMessage: PneumaticTubeSystem["launchMessage"] = ({
		fromPos,
		toPos,
		fromName,
		toLabel,
		body,
		priority,
	}) => {
		const pts = buildMessageTubeSpline(layout, fromPos, toPos);
		const curve = new THREE.CatmullRomCurve3(
			pts.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
			false,
			"catmullrom",
			0.14,
		);
		const urgent = priority === "urgent";
		const color = urgent ? 0xff2f42 : priority === "fyi" ? 0x70f0c8 : 0xffbe5c;
		const glowMat = new THREE.MeshStandardMaterial({
			color,
			emissive: color,
			emissiveIntensity: 2.8,
			roughness: 0.15,
			metalness: 0.4,
		});
		const cap = new THREE.Group();
		const bodyMesh = new THREE.Mesh(capsuleBodyGeo, glowMat);
		bodyMesh.scale.set(1.18, 1.18, 1.35);
		cap.add(bodyMesh);
		for (const sz of [-0.14, 0.14]) {
			const end = new THREE.Mesh(capsuleCapGeo, brassMat);
			end.position.z = sz;
			cap.add(end);
		}
		// Add small dynamic glow point light
		const pLight = new THREE.PointLight(color, 5.2, 6.0, 1.8);
		cap.add(pLight);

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
			fromName,
			toLabel,
			body,
			urgent,
		});
	};

	const update = (dt: number) => {
		pulseElapsed += dt;
		handoffMat.emissiveIntensity = 1.2 + Math.sin(pulseElapsed * 4.2) * 0.75;
		handoffMat.opacity = 0.52 + Math.sin(pulseElapsed * 4.2) * 0.22;
		for (let i = activeCapsules.length - 1; i >= 0; i--) {
			const c = activeCapsules[i]!;
			c.progress += dt / c.duration;
			if (c.progress >= 1) {
				spawnMemo(c.toPos, c.fromName, c.toLabel, c.body, c.urgent);
				group.remove(c.mesh);
				c.mesh.traverse((o) => {
					if ((o as THREE.Mesh).isMesh) {
						const m = (o as THREE.Mesh).material;
						if (m !== brassMat && !Array.isArray(m)) m.dispose();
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

		for (let i = memos.length - 1; i >= 0; i--) {
			const m = memos[i]!;
			m.age += dt;
			if (m.age >= m.ttl) {
				group.remove(m.sprite);
				m.tex.dispose();
				m.sprite.material.dispose();
				memos.splice(i, 1);
				continue;
			}
			const frac = m.age / m.ttl;
			m.sprite.position.y = m.baseY + Math.sin(m.age * 2.2) * 0.03 + frac * 0.14;
			const alpha = frac < 0.12 ? frac / 0.12 : frac > 0.78 ? (1 - frac) / 0.22 : 1;
			m.sprite.material.opacity = Math.max(0, Math.min(1, alpha));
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
					if (m !== brassMat && !Array.isArray(m)) m.dispose();
				}
			});
		}
		activeCapsules.length = 0;
		for (const d of disposables) d.dispose();
		for (const m of memos) {
			m.tex.dispose();
			m.sprite.material.dispose();
		}
		memos.length = 0;
	};

	return { group, launchMessage, setHandoffLinks, update, dispose };
}
