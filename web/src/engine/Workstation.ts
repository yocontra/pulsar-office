import * as THREE from "three";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { OfficeAssets } from "./AssetLoader.ts";
import { DESK_HEIGHT, type DeskSlot, type FloorLayout } from "./FloorLayout.ts";

export interface CrtDisplay {
	deskKey: string;
	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	mat: THREE.ShaderMaterial;
	lines: string[];
	lastDrawAt: number;
	bootAnim: number;
	alertFlash: number;
}

export interface DeskInstance {
	slot: DeskSlot;
	group: THREE.Group;
	chairGroup: THREE.Group;
	terminalGroup: THREE.Group;
	crt: CrtDisplay;
	highlightRing: THREE.Mesh;
	subagentOrbGroup: THREE.Group;
	subagentLabelCanvas: HTMLCanvasElement;
	subagentLabelTex: THREE.CanvasTexture;
	agentId: string | null;
}

export interface WorkstationSystem {
	group: THREE.Group;
	desks: Map<string, DeskInstance>;
	setTranscriptLines(agentId: string, lines: string[]): void;
	setHoveredDesk(deskKey: string | null): void;
	update(
		dt: number,
		elapsed: number,
		agentsById: Map<string, OfficeAgent>,
	): void;
	dispose(): void;
}

const CRT_VERTEX = /* glsl */ `
	varying vec2 vUv;
	void main() {
		vUv = uv;
		gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
	}
`;

const CRT_FRAGMENT = /* glsl */ `
	uniform sampler2D uMap;
	uniform float uTime;
	uniform float uAlert;
	uniform float uBoot;
	uniform float uEmpty;
	varying vec2 vUv;

	void main() {
		// Minimal CRT barrel warp (keeps full screen edges crisp and readable)
		vec2 cc = vUv - 0.5;
		float dist = dot(cc, cc);
		vec2 uv = vUv + cc * dist * 0.05;
		if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
			gl_FragColor = vec4(0.01, 0.02, 0.02, 1.0);
			return;
		}
		// Horizontal scanlines
		float scan = 0.90 + 0.10 * sin(uv.y * 260.0 + uTime * 2.0);
		// Fine rolling refresh bar
		float roll = 0.95 + 0.06 * smoothstep(0.0, 0.08, abs(fract(uv.y + uTime * 0.18) - 0.5));
		// Edge vignette
		float vig = smoothstep(0.85, 0.18, dist);

		vec3 texCol = texture2D(uMap, uv).rgb;
		// Boot horizontal collapse/expand animation
		float openY = smoothstep(0.0, 1.0, uBoot);
		float beamMask = smoothstep(openY * 0.55 + 0.01, openY * 0.55 - 0.02, abs(vUv.y - 0.5));
		float flashLine = (1.0 - openY) * smoothstep(0.04, 0.0, abs(vUv.y - 0.5)) * 1.8;

		// Subtle phosphor boost above 1.0 on bright text for gentle bloom
		float boost = mix(1.22, 1.48, uAlert) * mix(1.0, 0.82, uEmpty);
		vec3 col = texCol * scan * roll * vig * boost * beamMask;
		col += vec3(0.4, 1.0, 0.82) * flashLine;

		// Subtle crimson tint border when agent needs attention
		if (uAlert > 0.1) {
			float pulse = 0.5 + 0.5 * sin(uTime * 6.0);
			col += vec3(0.28, 0.02, 0.03) * uAlert * (1.0 - vig) * (0.6 + 0.4 * pulse);
		}
		gl_FragColor = vec4(col, 1.0);
	}
`;

function renderCrtCanvas(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	agent: OfficeAgent | null,
	lines: string[],
	elapsed: number,
	roomLabel: string,
) {
	if (!agent) {
		ctx.fillStyle = "#061411";
		ctx.fillRect(0, 0, w, h);
		ctx.strokeStyle = "rgba(88, 224, 180, 0.25)";
		ctx.lineWidth = 2;
		ctx.strokeRect(14, 14, w - 28, h - 28);

		ctx.fillStyle = "#5ee0b6";
		ctx.font = '700 22px "SF Mono", Menlo, monospace';
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText("LUMON TERMINAL · STANDBY", w * 0.5, h * 0.34);

		ctx.fillStyle = "#b9f5e0";
		ctx.font = '600 28px "Helvetica Neue", Helvetica, Arial, sans-serif';
		ctx.fillText("EMPTY WORKSTATION", w * 0.5, h * 0.49);

		const blink = Math.floor(elapsed * 1.8) % 2 === 0;
		ctx.fillStyle = blink ? "#67ffd0" : "#2e8b70";
		ctx.font = '600 20px "SF Mono", Menlo, monospace';
		ctx.fillText(`[E] HIRE REFINER · ${roomLabel.toUpperCase()}`, w * 0.5, h * 0.66);
		return;
	}

	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;
	const isBusy = agent.status === "busy";
	ctx.fillStyle = isAlert ? "#1d0609" : "#041612";
	ctx.fillRect(0, 0, w, h);

	// Top status header band
	ctx.fillStyle = isAlert ? "#6e0f1c" : "#0c352c";
	ctx.fillRect(0, 0, w, 46);
	ctx.strokeStyle = isAlert ? "#ff4e5f" : "#3bc49d";
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo(0, 46);
	ctx.lineTo(w, 46);
	ctx.stroke();

	ctx.textAlign = "left";
	ctx.textBaseline = "middle";
	ctx.fillStyle = isAlert ? "#ffe2e5" : "#c8ffee";
	ctx.font = '700 18px "SF Mono", Menlo, monospace';
	ctx.fillText(`${agent.name.toUpperCase()} · ${agent.harness.toUpperCase()}`, 14, 24);

	ctx.textAlign = "right";
	ctx.fillStyle = isAlert ? "#ff5c6a" : isBusy ? "#66ffd0" : "#9ec8ba";
	ctx.fillText(
		isAlert ? "! NEEDS YOU" : isBusy ? "● REFINING" : "○ IDLE",
		w - 14,
		24,
	);

	// Sub-header branch / activity line
	ctx.textAlign = "left";
	ctx.font = '500 13px "SF Mono", Menlo, monospace';
	ctx.fillStyle = isAlert ? "#ff9ca6" : "#61bfa2";
	const meta = `${roomLabel.toUpperCase()}${agent.branch ? `  git:${agent.branch}` : ""}${agent.subagentsRunning > 0 ? `  sub:${agent.subagentsRunning}` : ""}`;
	ctx.fillText(meta.slice(0, 56), 14, 66);

	// Raw scrolling context lines
	const contentLines =
		lines.length > 0
			? lines.slice(-14)
			: [
					`> session attached (${agent.id.slice(0, 8)})`,
					agent.activity ? `> ${agent.activity}` : "> awaiting next instruction...",
					isAlert && agent.needsYou?.detail ? `! ${agent.needsYou.detail}` : "",
				].filter(Boolean);

	ctx.font = '500 14px "SF Mono", Menlo, monospace';
	let y = 94;
	for (const raw of contentLines) {
		const line = raw.slice(0, 58);
		if (line.startsWith("+") || line.startsWith("✓")) {
			ctx.fillStyle = "#7bffb0";
		} else if (line.startsWith("-") || line.startsWith("!")) {
			ctx.fillStyle = "#ff7c87";
		} else if (line.startsWith("$") || line.startsWith(">")) {
			ctx.fillStyle = "#d9fff1";
		} else if (line.startsWith("[tool]") || line.startsWith("→")) {
			ctx.fillStyle = "#ffd980";
		} else {
			ctx.fillStyle = isAlert ? "#ffb8bf" : "#6ae0b9";
		}
		ctx.fillText(line, 14, y);
		y += 20;
		if (y > h - 38) break;
	}

	// Footer prompt + blinking phosphor block cursor
	const blink = Math.floor(elapsed * 2.5) % 2 === 0;
	ctx.fillStyle = isAlert ? "#ff5c6a" : "#44c29c";
	ctx.fillRect(0, h - 30, w, 2);
	ctx.font = '600 14px "SF Mono", Menlo, monospace';
	ctx.fillStyle = isAlert ? "#ffdfe2" : "#9effdf";
	const footer = isAlert
		? "[V] RESPOND  ·  [F] APPROVE / INSPECT"
		: `[V] TALK  ·  [F] INSPECT CONTEXT ${blink ? "█" : ""}`;
	ctx.fillText(footer, 14, h - 14);
}

export function buildWorkstations(
	layout: FloorLayout,
	assets: OfficeAssets,
): WorkstationSystem {
	const group = new THREE.Group();
	group.name = "LumonWorkstations";
	const desks = new Map<string, DeskInstance>();
	const transcriptMap = new Map<string, string[]>();
	let hoveredDeskKey: string | null = null;
	const disposables: Array<{ dispose: () => void }> = [];

	const ringGeo = new THREE.RingGeometry(0.62, 0.72, 36);
	ringGeo.rotateX(-Math.PI / 2);
	disposables.push(ringGeo);

	const orbGeo = new THREE.OctahedronGeometry(0.065, 1);
	const orbMat = new THREE.MeshStandardMaterial({
		color: 0x5ef2c2,
		emissive: 0x3cf0b8,
		emissiveIntensity: 1.6,
		roughness: 0.15,
		metalness: 0.3,
	});
	disposables.push(orbGeo, orbMat);

	// Shared Poly Haven scanned walnut material for diamond desk trims & pedestals
	const deskWalnutMat = new THREE.MeshStandardMaterial({
		map: assets.textures.walnut.albedo,
		normalMap: assets.textures.walnut.normal,
		roughnessMap: assets.textures.walnut.roughness,
		roughness: 0.46,
		metalness: 0.02,
	});
	disposables.push(deskWalnutMat);

	for (const room of layout.rooms) {
		// Instantiate 4-pod diamond desks
		for (const cc of room.clusterCenters) {
			if (assets.models.diamondDesk) {
				const deskMesh = assets.models.diamondDesk.scene.clone(true);
				deskMesh.traverse((obj) => {
					if ((obj as THREE.Mesh).isMesh) {
						const m = obj as THREE.Mesh;
						if (m.name.includes("EdgeWalnut") || m.name.includes("DrawerUnit")) {
							m.material = deskWalnutMat;
						}
					}
				});
				deskMesh.position.set(cc.x, 0, cc.z);
				group.add(deskMesh);
			}
		}

		// Instantiate chairs, Dasher terminals & live CRT displays per desk slot
		for (const slot of room.desks) {
			const deskGroup = new THREE.Group();
			deskGroup.name = `Desk_${slot.key}`;
			deskGroup.userData = { deskKey: slot.key, roomId: room.id };

			// Swivel chair placed at seatPos, facing terminal (facingYaw)
			const chairGroup = new THREE.Group();
			chairGroup.position.set(slot.seatPos.x, 0, slot.seatPos.z);
			chairGroup.rotation.y = slot.facingYaw;
			if (assets.models.officeChair) {
				const chairModel = assets.models.officeChair.scene.clone(true);
				// Blender office chair faces +Z in glTF, matching facingYaw (+Z forward)
				chairGroup.add(chairModel);
			}
			deskGroup.add(chairGroup);

			// Dasher D2 CRT Terminal placed on desk surface facing sitter (yaw + PI)
			const terminalGroup = new THREE.Group();
			terminalGroup.position.set(slot.terminalPos.x, DESK_HEIGHT, slot.terminalPos.z);
			terminalGroup.rotation.y = slot.facingYaw + Math.PI;
			terminalGroup.userData = { deskKey: slot.key, interactType: "terminal" };

			const canvas = document.createElement("canvas");
			canvas.width = 512;
			canvas.height = 384;
			const ctx = canvas.getContext("2d")!;
			const tex = new THREE.CanvasTexture(canvas);
			tex.colorSpace = THREE.SRGBColorSpace;
			tex.anisotropy = 4;

			const crtMat = new THREE.ShaderMaterial({
				vertexShader: CRT_VERTEX,
				fragmentShader: CRT_FRAGMENT,
				uniforms: {
					uMap: { value: tex },
					uTime: { value: 0 },
					uAlert: { value: 0 },
					uBoot: { value: 1 },
					uEmpty: { value: slot.agentId ? 0 : 1 },
				},
			});
			disposables.push(tex, crtMat);

			if (assets.models.dasherTerminal) {
				const termModel = assets.models.dasherTerminal.scene.clone(true);
				termModel.traverse((obj) => {
					if ((obj as THREE.Mesh).isMesh && obj.name === "CRT_Screen") {
						(obj as THREE.Mesh).material = crtMat;
						(obj as THREE.Mesh).castShadow = false;
						(obj as THREE.Mesh).receiveShadow = false;
						// Pull CRT glass cleanly in front of the MonitorBody plane so corners never clip!
						obj.position.z += 0.024;
					}
					obj.userData = { deskKey: slot.key, interactType: "terminal" };
				});
				terminalGroup.add(termModel);
			} else {
				const fallbackScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.22), crtMat);
				fallbackScreen.position.set(0, 0.24, 0.14);
				terminalGroup.add(fallbackScreen);
			}

			deskGroup.add(terminalGroup);

			// Subtle floor interaction highlight ring (visible when targeted or empty desk hover)
			const ringMat = new THREE.MeshBasicMaterial({
				color: 0x5ef2c2,
				transparent: true,
				opacity: 0.0,
				depthWrite: false,
			});
			const highlightRing = new THREE.Mesh(ringGeo, ringMat);
			highlightRing.position.set(slot.seatPos.x, 0.012, slot.seatPos.z);
			deskGroup.add(highlightRing);
			disposables.push(ringMat);

			// Subagent side-process indicator orb tucked neatly beside CRT (never blocks agent faces!)
			const subagentOrbGroup = new THREE.Group();
			const sideOffX = Math.cos(slot.facingYaw) * 0.34;
			const sideOffZ = -Math.sin(slot.facingYaw) * 0.34;
			subagentOrbGroup.position.set(slot.terminalPos.x + sideOffX, DESK_HEIGHT + 0.19, slot.terminalPos.z + sideOffZ);
			subagentOrbGroup.visible = false;
			const orb = new THREE.Mesh(orbGeo, orbMat);
			orb.scale.setScalar(0.68);
			subagentOrbGroup.add(orb);
			const subLabelCanvas = document.createElement("canvas");
			subLabelCanvas.width = 256;
			subLabelCanvas.height = 64;
			const subLabelTex = new THREE.CanvasTexture(subLabelCanvas);
			const subSprite = new THREE.Sprite(
				new THREE.SpriteMaterial({ map: subLabelTex, transparent: true, depthTest: true }),
			);
			subSprite.scale.set(0.26, 0.065, 1);
			subSprite.position.set(0, 0.10, 0);
			subagentOrbGroup.add(subSprite);
			deskGroup.add(subagentOrbGroup);
			disposables.push(subLabelTex);

			renderCrtCanvas(ctx, canvas.width, canvas.height, null, [], 0, room.displayName);
			tex.needsUpdate = true;

			group.add(deskGroup);
			desks.set(slot.key, {
				slot,
				group: deskGroup,
				chairGroup,
				terminalGroup,
				crt: {
					deskKey: slot.key,
					canvas,
					ctx,
					tex,
					mat: crtMat,
					lines: [],
					lastDrawAt: -10,
					bootAnim: 1,
					alertFlash: 0,
				},
				highlightRing,
				subagentOrbGroup,
				subagentLabelCanvas: subLabelCanvas,
				subagentLabelTex: subLabelTex,
				agentId: slot.agentId,
			});
		}
	}

	const setTranscriptLines = (agentId: string, lines: string[]) => {
		transcriptMap.set(agentId, lines);
	};

	const setHoveredDesk = (deskKey: string | null) => {
		hoveredDeskKey = deskKey;
	};

	const roomNames = new Map(layout.rooms.map((r) => [r.id, r.displayName]));

	const update = (
		dt: number,
		elapsed: number,
		agentsById: Map<string, OfficeAgent>,
	) => {
		for (const di of desks.values()) {
			const agent = di.slot.agentId ? agentsById.get(di.slot.agentId) ?? null : null;
			const isAlert = agent ? agent.status === "needs-you" || agent.needsYou !== null : false;
			di.crt.mat.uniforms.uTime!.value = elapsed;
			di.crt.mat.uniforms.uAlert!.value += ((isAlert ? 1 : 0) - di.crt.mat.uniforms.uAlert!.value) * Math.min(1, dt * 6);
			di.crt.mat.uniforms.uEmpty!.value = agent ? 0 : 1;

			if (di.agentId !== (agent?.id ?? null)) {
				di.agentId = agent?.id ?? null;
				di.crt.bootAnim = 0.08;
				di.crt.lastDrawAt = -10;
			}
			if (di.crt.bootAnim < 1) {
				di.crt.bootAnim = Math.min(1, di.crt.bootAnim + dt * 3.2);
			}
			di.crt.mat.uniforms.uBoot!.value = di.crt.bootAnim;

			// Throttle CPU CanvasTexture redraws to ~4 Hz per CRT for rock-solid 60 fps
			if (elapsed - di.crt.lastDrawAt > (isAlert ? 0.2 : 0.32)) {
				di.crt.lastDrawAt = elapsed;
				const lines = agent ? transcriptMap.get(agent.id) ?? [] : [];
				renderCrtCanvas(
					di.crt.ctx,
					di.crt.canvas.width,
					di.crt.canvas.height,
					agent,
					lines,
					elapsed,
					roomNames.get(di.slot.roomId) ?? "MDR",
				);
				di.crt.tex.needsUpdate = true;
			}

			// Highlight ring
			const ringMat = di.highlightRing.material as THREE.MeshBasicMaterial;
			const isHover = hoveredDeskKey === di.slot.key;
			ringMat.color.setHex(isAlert ? 0xff2b3e : agent ? 0x5ef2c2 : 0xffe08a);
			const targetOpacity = isHover ? 0.72 : isAlert ? 0.28 + 0.18 * Math.sin(elapsed * 5) : 0.0;
			ringMat.opacity += (targetOpacity - ringMat.opacity) * Math.min(1, dt * 9);

			// Subagent floating indicator orb
			const subCount = agent?.subagentsRunning ?? 0;
			di.subagentOrbGroup.visible = subCount > 0;
			if (subCount > 0) {
				di.subagentOrbGroup.position.y = DESK_HEIGHT + 0.19 + Math.sin(elapsed * 2.5 + di.slot.deskIndex) * 0.015;
				di.subagentOrbGroup.children[0]!.rotation.y = elapsed * 1.4;
				const sc = di.subagentLabelCanvas.getContext("2d")!;
				sc.clearRect(0, 0, 256, 64);
				sc.fillStyle = "rgba(8, 32, 26, 0.85)";
				sc.fillRect(20, 12, 216, 40);
				sc.strokeStyle = "#5ef2c2";
				sc.lineWidth = 2;
				sc.strokeRect(20, 12, 216, 40);
				sc.fillStyle = "#c8ffee";
				sc.font = '700 20px "SF Mono", Menlo, monospace';
				sc.textAlign = "center";
				sc.textBaseline = "middle";
				sc.fillText(`${subCount} SUBAGENT${subCount === 1 ? "" : "S"}`, 128, 32);
				di.subagentLabelTex.needsUpdate = true;
			}
		}
	};

	const dispose = () => {
		for (const d of disposables) d.dispose();
	};

	return { group, desks, setTranscriptLines, setHoveredDesk, update, dispose };
}
