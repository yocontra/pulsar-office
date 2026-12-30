import * as THREE from "three";
import type { FloorLayout } from "./FloorLayout.ts";
import { chamferBox, mergeParts, turned } from "./materials/geometry.ts";

/** Shot lamps that the old wiring survives before the main breaker opens. */
export const TRIP_AFTER = 3;

/** On the corridor wall past the last room: the longest walk from the lobby. */
export function breakerPosition(layout: Pick<FloorLayout, "corridor">): { x: number; y: number; z: number } {
	return { x: layout.corridor.maxX, y: 1.42, z: layout.corridor.minZ + 1.8 };
}

export interface OutageRow {
	no: number;
	/** Seconds of darkness. */
	seconds: number;
	remark: string;
}

/** What the company writes about an outage of this length. */
export function outageRemark(seconds: number, batteriesLeft: number, record: boolean): string {
	if (batteriesLeft === 0) return "Every lamp was lost. Noted.";
	if (record) return "A record. Do not be proud.";
	if (seconds < 45) return "Prompt.";
	return "Adequate.";
}

const LOG_KEY = "pulsar-office:outages";
const LOG_ROWS = 7;

export function readOutages(): OutageRow[] {
	try {
		const rows: unknown = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
		return Array.isArray(rows)
			? rows.filter((r): r is OutageRow => typeof r?.no === "number" && typeof r?.seconds === "number" && typeof r?.remark === "string").slice(-LOG_ROWS)
			: [];
	} catch {
		return [];
	}
}

export function writeOutages(rows: readonly OutageRow[]): void {
	try {
		localStorage.setItem(LOG_KEY, JSON.stringify(rows.slice(-LOG_ROWS)));
	} catch {
		// Private browsing: the card lasts for this visit only.
	}
}

export const outageTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export interface MainBreaker {
	group: THREE.Group;
	update(dt: number, on: boolean): void;
	/** Writes the outages on the card beside the cabinet, newest last. */
	setLog(rows: readonly OutageRow[]): void;
	dispose(): void;
}

/** A steel switch cabinet with a hand lever, a pilot lamp for each state, and its conduit. Built in metres, front to +Z. */
export function buildMainBreaker(layout: FloorLayout, maxAniso: number): MainBreaker {
	const group = new THREE.Group();
	group.name = "MainBreaker";
	const at = breakerPosition(layout);
	group.position.set(at.x, at.y, at.z);
	group.rotation.y = -Math.PI / 2;

	const steel = new THREE.MeshStandardMaterial({ color: 0x7d8580, roughness: 0.46, metalness: 0.15 });
	const bare = new THREE.MeshStandardMaterial({ color: 0xb4b7b4, roughness: 0.34, metalness: 0.95 });
	const dark = new THREE.MeshStandardMaterial({ color: 0x191b1b, roughness: 0.6 });
	const grip = new THREE.MeshStandardMaterial({ color: 0x9a1a14, roughness: 0.38 });
	const green = new THREE.MeshStandardMaterial({ color: 0x0d3a22, emissive: 0x3dff9a, emissiveIntensity: 0, roughness: 0.2 });
	const red = new THREE.MeshStandardMaterial({ color: 0x3f0b08, emissive: 0xff3a22, emissiveIntensity: 0, roughness: 0.2 });
	const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = group) => {
		const m = new THREE.Mesh(geo, mat);
		m.position.set(x, y, z);
		m.castShadow = m.receiveShadow = true;
		parent.add(m);
		return m;
	};
	const moved = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); return g; };
	const round = (g: THREE.BufferGeometry) => { g.rotateX(Math.PI / 2); return g; };

	add(chamferBox(0.42, 0.62, 0.15, 0.006), steel, 0, 0, 0.075);
	// The door stands 4 mm proud and leaves a dark gap on each side.
	add(chamferBox(0.392, 0.592, 0.004, 0.001), dark, 0, 0, 0.151);
	add(chamferBox(0.38, 0.58, 0.012, 0.003), steel, 0, 0, 0.158);
	add(mergeParts([-0.2, 0, 0.2].map((y) => moved(new THREE.CylinderGeometry(0.007, 0.007, 0.07, 12), -0.2, y, 0.158))), bare);
	// Conduit up into the ceiling, with a locknut on the box and two clamps.
	const top = layout.corridor.ceilingY - at.y;
	add(mergeParts([
		moved(new THREE.CylinderGeometry(0.0165, 0.0165, top - 0.31, 20), 0, 0.31 + (top - 0.31) / 2, 0.06),
		moved(new THREE.CylinderGeometry(0.026, 0.026, 0.014, 6), 0, 0.317, 0.06),
		moved(chamferBox(0.085, 0.018, 0.045, 0.002), 0, 0.72, 0.028),
		moved(chamferBox(0.085, 0.018, 0.045, 0.002), 0, 1.25, 0.028),
	]), bare);

	const canvas = document.createElement("canvas");
	canvas.width = 1024;
	canvas.height = 384;
	const c = canvas.getContext("2d")!;
	c.fillStyle = "#e9e6da";
	c.fillRect(0, 0, 1024, 384);
	c.strokeStyle = "#1c1f1e";
	c.lineWidth = 8;
	c.strokeRect(20, 20, 984, 344);
	c.fillStyle = "#1c1f1e";
	c.textAlign = "center";
	c.font = '700 112px "Helvetica Neue", Arial, sans-serif';
	c.fillText("MAIN SUPPLY", 512, 160);
	c.font = '500 50px "Helvetica Neue", Arial, sans-serif';
	c.fillText("If it is dark, raise the lever.", 512, 246);
	c.fillText("Do not ask why it was lowered.", 512, 312);
	const plateMap = new THREE.CanvasTexture(canvas);
	plateMap.colorSpace = THREE.SRGBColorSpace;
	plateMap.anisotropy = maxAniso;
	const plateMat = new THREE.MeshStandardMaterial({ map: plateMap, roughness: 0.42 });
	add(new THREE.PlaneGeometry(0.27, 0.101), plateMat, 0, 0.2, 0.1648);
	add(mergeParts([-0.128, 0.128].flatMap((x) => [0.2 - 0.043, 0.2 + 0.043].map((y) => moved(round(new THREE.CylinderGeometry(0.0035, 0.0035, 0.003, 10)), x, y, 0.1655)))), bare);

	for (const [x, mat] of [[-0.06, green], [0.06, red]] as const) {
		add(round(new THREE.CylinderGeometry(0.017, 0.019, 0.012, 24)), bare, x, 0.09, 0.17);
		const lens = turned([[0.0125, 0], [0.011, 0.006], [0.007, 0.0105], [0, 0.012]], 24);
		add(round(lens), mat, x, 0.09, 0.176);
	}

	// The lever turns in a slotted guard on the door.
	add(chamferBox(0.074, 0.21, 0.012, 0.004), dark, 0, -0.12, 0.17);
	const lever = new THREE.Group();
	lever.position.set(0, -0.12, 0.172);
	group.add(lever);
	add(mergeParts([
		moved((() => { const g = new THREE.CylinderGeometry(0.02, 0.02, 0.086, 24); g.rotateZ(Math.PI / 2); return g; })(), 0, 0, 0),
		moved(chamferBox(0.012, 0.018, 0.12, 0.003), -0.026, 0, 0.06),
		moved(chamferBox(0.012, 0.018, 0.12, 0.003), 0.026, 0, 0.06),
	]), bare, 0, 0, 0, lever);
	const bar = turned([[0, -0.062], [0.011, -0.06], [0.0145, -0.05], [0.0135, 0], [0.0145, 0.05], [0.011, 0.06], [0, 0.062]], 24);
	bar.rotateZ(Math.PI / 2);
	add(bar, grip, 0, 0, 0.122, lever);

	// The outage log: a card in a steel holder. It keeps what the player did.
	const logCanvas = document.createElement("canvas");
	logCanvas.width = 768;
	logCanvas.height = 1024;
	const logMap = new THREE.CanvasTexture(logCanvas);
	logMap.colorSpace = THREE.SRGBColorSpace;
	logMap.anisotropy = maxAniso;
	const logMat = new THREE.MeshStandardMaterial({ map: logMap, roughness: 0.82 });
	add(chamferBox(0.228, 0.3, 0.006, 0.002), bare, 0.42, 0.06, 0.003);
	add(new THREE.PlaneGeometry(0.21, 0.28), logMat, 0.42, 0.057, 0.0068);
	add(chamferBox(0.1, 0.022, 0.012, 0.003), bare, 0.42, 0.2, 0.01);
	const setLog = (rows: readonly OutageRow[]) => {
		const g = logCanvas.getContext("2d")!;
		g.fillStyle = "#efe9d6";
		g.fillRect(0, 0, 768, 1024);
		g.fillStyle = "#23302b";
		g.textAlign = "left";
		g.font = '700 58px "Helvetica Neue", Arial, sans-serif';
		g.fillText("OUTAGE LOG", 48, 128);
		g.font = '500 27px "Helvetica Neue", Arial, sans-serif';
		g.fillText("No.", 48, 208);
		g.fillText("Dark for", 140, 208);
		g.fillText("Remark", 290, 208);
		g.strokeStyle = "#7f8f86";
		g.lineWidth = 2;
		for (let i = 0; i <= LOG_ROWS; i++) {
			g.beginPath();
			g.moveTo(40, 226 + i * 96);
			g.lineTo(728, 226 + i * 96);
			g.stroke();
		}
		g.fillText("Outages are not to be enjoyed.", 48, 966);
		g.fillStyle = "#1d2f63";
		g.font = '500 34px "Bradley Hand", "Segoe Print", "Comic Sans MS", cursive';
		rows.slice(-LOG_ROWS).forEach((r, i) => {
			const y = 290 + i * 96;
			g.fillText(String(r.no), 52, y);
			g.fillText(outageTime(r.seconds), 146, y - 3);
			g.fillText(r.remark, 290, y + 2, 436);
		});
		logMap.needsUpdate = true;
	};
	setLog(readOutages());

	const UP = -0.95, DOWN = 0.95;
	let angle = UP, speed = 0;
	lever.rotation.x = angle;
	return {
		group,
		setLog,
		update(dt, on) {
			// A spring toggles the contacts: slow to leave, fast through the middle, a hard stop.
			const goal = on ? UP : DOWN;
			if (angle !== goal || speed !== 0) {
				const steps = Math.max(1, Math.ceil(dt / 0.004)), h = Math.min(dt, 0.1) / steps;
				for (let i = 0; i < steps; i++) {
					speed += Math.sign(goal - angle) * 95 * h;
					angle += speed * h;
					if ((goal - UP) * (goal - angle) < 0 || (goal === UP && angle < UP)) {
						angle = goal;
						speed = Math.abs(speed) > 1.5 ? -speed * 0.18 : 0;
						if (speed === 0) break;
					}
				}
				lever.rotation.x = angle;
			}
			green.emissiveIntensity = on ? 1.6 : 0;
			red.emissiveIntensity = on ? 0 : 0.28; // the eye is wide open in the dark
		},
		dispose() {
			group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
			for (const m of [steel, bare, dark, grip, green, red, plateMat, plateMap, logMat, logMap]) m.dispose();
			group.removeFromParent();
		},
	};
}
