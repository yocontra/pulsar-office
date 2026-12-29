import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeAgent, SpawnDeskRequest } from "../../../src/shared/types.ts";
import { isFiringPhrase, WEAPON_LABELS, type WeaponKind } from "../../../src/shared/firing.ts";
import { OfficeEngine, type EngineStats } from "../engine/OfficeEngine.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";
import { VoiceController } from "../engine/VoiceController.ts";
import { OfficeBridge } from "../net/pulsar-bridge.ts";
import { FloorplanMap } from "./FloorplanMap.tsx";
import { HireModal } from "./HireModal.tsx";
import { HudOverlay } from "./HudOverlay.tsx";
import { IntercomBar } from "./IntercomBar.tsx";
import { ManagerWebUiModal } from "./ManagerWebUiModal.tsx";
import { ScreenInspector } from "./ScreenInspector.tsx";

const EMPTY_FOCUS: FocusTarget = {
	kind: "none",
	deskKey: null,
	agentId: null,
	roomId: null,
	distance: Infinity,
};

declare global {
	interface Window {
		__PULSAR_OFFICE_DEBUG__?: {
			setCamera(pos: [number, number, number], lookAt: [number, number, number]): void;
			teleportLobby(): void;
			teleportBoss(): void;
			teleportWeaponsRoom(): void;
			teleportRoom(roomId: string): void;
			teleportAgent(agentId: string): void;
			getLayout(): ReturnType<OfficeEngine["getFloorLayout"]>;
			getStats(): EngineStats;
			getAgentPositions(): ReturnType<OfficeEngine["getAgentPositions"]>;
			equipWeapon(kind: WeaponKind | null): void;
			openMap(open: boolean): void;
			openInspector(agentId: string | null): void;
			openManagerWebUi(open: boolean): void;
			triggerMessage(): void;
			triggerAlert(): void;
			triggerDeliverFolder(agentId: string, snapMidway?: number): void;
			triggerSprintBack(agentId: string, snapMidway?: number): void;
		};
	}
}

export function OfficeApp() {
	const mountRef = useRef<HTMLDivElement | null>(null);
	const engineRef = useRef<OfficeEngine | null>(null);
	const bridgeRef = useRef<OfficeBridge | null>(null);
	const voiceRef = useRef<VoiceController | null>(null);
	const transcriptsRef = useRef(new Map<string, string[]>());
	const agentsRef = useRef<OfficeAgent[]>([]);
	const focusRef = useRef<FocusTarget>(EMPTY_FOCUS);
	const inspectAgentIdRef = useRef<string | null>(null);
	const seenAlertsRef = useRef(new Set<string>());

	const [loading, setLoading] = useState(true);
	const [loadPct, setLoadPct] = useState(0);
	const [loadLabel, setLoadLabel] = useState("Initializing severed floor...");
	const [mode, setMode] = useState<"live" | "demo">("live");
	const [agents, setAgents] = useState<OfficeAgent[]>([]);
	const [focus, setFocus] = useState<FocusTarget>(EMPTY_FOCUS);
	const [roomLabel, setRoomLabel] = useState("RECEPTION LOBBY");
	const [roomHasAlert, setRoomHasAlert] = useState(false);
	const [muted, setMuted] = useState(false);
	const [listening, setListening] = useState(false);
	const [interimTranscript, setInterimTranscript] = useState("");
	const [speakingAgentId, setSpeakingAgentId] = useState<string | null>(null);
	const [speakingSubtitle, setSpeakingSubtitle] = useState("");
	const [pointerLocked, setPointerLocked] = useState(false);
	const [equippedWeapon, setEquippedWeapon] = useState<WeaponKind | null>(null);
	const [weaponInventory, setWeaponInventory] = useState<WeaponKind[]>([]);
	const [statusToast, setStatusToast] = useState<string | null>(null);

	const [inspectAgentId, setInspectAgentId] = useState<string | null>(null);
	const [hireTarget, setHireTarget] = useState<{ deskKey: string; roomId: string } | null>(null);
	const [mapOpen, setMapOpen] = useState(false);
	const [intercomOpen, setIntercomOpen] = useState(false);
	const [managerWebUiOpen, setManagerWebUiOpen] = useState(false);
	const [, forceTranscriptTick] = useState(0);

	agentsRef.current = agents;
	focusRef.current = focus;
	inspectAgentIdRef.current = inspectAgentId;

	const modalOpen = Boolean(inspectAgentId || hireTarget || mapOpen || intercomOpen || managerWebUiOpen);

	const flashToast = useCallback((msg: string) => {
		setStatusToast(msg);
		window.setTimeout(() => {
			setStatusToast((cur) => (cur === msg ? null : cur));
		}, 2400);
	}, []);

	const speakAgentText = useCallback((agentId: string, text: string, interrupt = true) => {
		const agent = agentsRef.current.find((a) => a.id === agentId);
		const pos = engineRef.current?.getAgentHeadPos(agentId);
		if (!agent || !pos || !voiceRef.current) return;
		void voiceRef.current.speakAsAgent(agentId, agent.voiceId, pos, text, { interrupt });
	}, []);

	const syncWeapons = useCallback(() => {
		const st = engineRef.current?.getWeaponState();
		if (st) {
			setEquippedWeapon(st.equipped);
			setWeaponInventory(st.inventory);
		}
	}, []);

	const handleTalkOrFire = useCallback(
		(targetId: string, text: string) => {
			const bridge = bridgeRef.current;
			if (!bridge) return;
			if (isFiringPhrase(text)) {
				const target = agentsRef.current.find((a) => a.id === targetId);
				if (target) {
					speakAgentText(targetId, "Understood, manager. Packing up my desk now.", true);
					engineRef.current?.playSeveranceEffect(targetId);
					if (inspectAgentIdRef.current === targetId) setInspectAgentId(null);
					flashToast(`FIRED ${target.name.toUpperCase()} · SEVERANCE INITIATED`);
					window.setTimeout(() => void bridge.kill(targetId), 550);
					return;
				}
			}
			void bridge.talk(targetId, text);
		},
		[flashToast, speakAgentText],
	);

	useEffect(() => {
		engineRef.current?.player.setEnabled(!modalOpen);
	}, [modalOpen]);

	useEffect(() => {
		const container = mountRef.current;
		if (!container) return;

		const engine = new OfficeEngine(container, {
			onLoadProgress: (pct, label) => {
				setLoadPct(pct);
				setLoadLabel(label);
			},
			onReady: () => setLoading(false),
			onFocusChange: (t) => setFocus(t),
			onRoomChange: (label, hasAlert) => {
				setRoomLabel(label);
				setRoomHasAlert(hasAlert);
			},
			onPointerLockChange: (locked) => setPointerLocked(locked),
		});
		engineRef.current = engine;

		const voice = new VoiceController(engine.audio, {
			onListeningChange: (l) => setListening(l),
			onInterimTranscript: (t) => setInterimTranscript(t),
			onFinalTranscript: (text) => {
				const targetId =
					inspectAgentIdRef.current ||
					(focusRef.current.kind === "agent" || focusRef.current.kind === "folder"
						? focusRef.current.agentId
						: null) ||
					agentsRef.current.find((a) => a.status === "needs-you")?.id ||
					agentsRef.current[0]?.id;
				if (targetId) {
					handleTalkOrFire(targetId, text);
				}
			},
			onSpeakingChange: (aid, sub) => {
				setSpeakingAgentId(aid);
				setSpeakingSubtitle(sub);
			},
		});
		voiceRef.current = voice;

		const bridge = new OfficeBridge({
			onModeChange: (m) => {
				setMode(m);
				voice.setServerTtsEnabled(m === "live");
			},
			onSnapshot: (snap) => {
				setAgents(snap.agents);
				engine.updateAgents(snap.agents, snap.bossFolders);
				// Trigger spatial chime + brief callout for newly raised alerts
				for (const a of snap.agents) {
					const isAlert = a.status === "needs-you" || a.needsYou !== null;
					if (isAlert && !seenAlertsRef.current.has(a.id)) {
						seenAlertsRef.current.add(a.id);
						const pos = engine.getAgentHeadPos(a.id);
						if (pos) {
							engine.audio.playAlertChime(pos, true);
							const callout = a.needsYou?.reason === "approval"
								? `${a.name} here — I need your approval in ${a.project}.`
								: `${a.name} here — quick question for you.`;
							if (!engine.audio.isMuted && engine.audio.isReady) {
								void voice.speakAsAgent(a.id, a.voiceId, pos, callout, { interrupt: false });
							}
						}
					} else if (!isAlert && seenAlertsRef.current.has(a.id)) {
						seenAlertsRef.current.delete(a.id);
					}
				}
			},
			onMessage: (msg) => {
				engine.handleMessageEvent(msg);
			},
			onTranscript: (agentId, lines) => {
				transcriptsRef.current.set(agentId, lines);
				engine.setTranscriptLines(agentId, lines);
				forceTranscriptTick((n) => (n + 1) % 10000);
			},
			onAgentReply: (agentId, text) => {
				speakAgentText(agentId, text, true);
			},
		});
		bridgeRef.current = bridge;

		void engine.loadAssets().then(() => bridge.start());

		// Expose deterministic camera & debug hooks for Playwright visual QA
		window.__PULSAR_OFFICE_DEBUG__ = {
			setCamera: (pos, lookAt) => {
				const THREE_POS = engine.camera.position.clone().set(pos[0], pos[1], pos[2]);
				const THREE_LOOK = engine.camera.position.clone().set(lookAt[0], lookAt[1], lookAt[2]);
				engine.player.setExactCamera(THREE_POS, THREE_LOOK);
			},
			teleportLobby: () => engine.teleportToLobby(),
			teleportBoss: () => engine.teleportToBossOffice(),
			teleportWeaponsRoom: () => engine.teleportToWeaponsRoom(),
			teleportRoom: (id) => engine.teleportToRoom(id),
			teleportAgent: (id) => engine.teleportToAgent(id),
			getLayout: () => engine.getFloorLayout(),
			getStats: () => engine.getStats(),
			getAgentPositions: () => engine.getAgentPositions(),
			equipWeapon: (kind) => {
				engine.equipWeapon(kind);
				syncWeapons();
			},
			openMap: (o) => setMapOpen(o),
			openInspector: (aid) => setInspectAgentId(aid),
			openManagerWebUi: (o) => setManagerWebUiOpen(o),
			triggerMessage: () => {
				const m = bridge.triggerDemoMessage();
				if (m) engine.handleMessageEvent(m);
			},
			triggerAlert: () => {
				bridge.triggerDemoAlert();
			},
			triggerDeliverFolder: (id, snap) => engine.triggerDeliverFolder(id, snap),
			triggerSprintBack: (id, snap) => engine.triggerSprintBack(id, snap),
		};

		return () => {
			delete window.__PULSAR_OFFICE_DEBUG__;
			bridge.dispose();
			voice.dispose();
			engine.dispose();
		};
	}, []);

	// Keyboard shortcuts: V voice, F inspect/manager-pc, E hire/pickup, X use weapon/sever, 1-3 equip, Q holster, C intercom, Tab map, Esc close
	useEffect(() => {
		const triggerWeaponAttack = () => {
			engineRef.current?.useWeapon((hitAgentId, weapon) => {
				const target = agentsRef.current.find((a) => a.id === hitAgentId);
				if (inspectAgentIdRef.current === hitAgentId) setInspectAgentId(null);
				if (target) {
					flashToast(`${WEAPON_LABELS[weapon]} · SEVERED ${target.name.toUpperCase()}`);
				}
				void bridgeRef.current?.kill(hitAgentId);
			});
		};

		const onMouseDown = (e: MouseEvent) => {
			if (e.button !== 0 || modalOpen) return;
			if (document.pointerLockElement && engineRef.current?.getWeaponState().equipped) {
				triggerWeaponAttack();
			}
		};

		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement | null)?.tagName;
			const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
			if (e.code === "Escape") {
				setInspectAgentId(null);
				setHireTarget(null);
				setMapOpen(false);
				setIntercomOpen(false);
				setManagerWebUiOpen(false);
				engineRef.current?.player.exitLean();
				return;
			}
			if (typing) return;

			if (e.code === "Digit1" || e.code === "Digit2" || e.code === "Digit3") {
				const map: Record<string, WeaponKind> = { Digit1: "bat", Digit2: "saw", Digit3: "gun" };
				const kind = map[e.code]!;
				if (engineRef.current?.getWeaponState().inventory.includes(kind)) {
					engineRef.current.equipWeapon(kind);
					syncWeapons();
				}
				return;
			}
			if (e.code === "KeyQ" || e.code === "Digit0") {
				if (engineRef.current?.getWeaponState().equipped) {
					engineRef.current.equipWeapon(null);
					syncWeapons();
				}
				return;
			}
			if (e.code === "Tab") {
				e.preventDefault();
				setMapOpen((v) => !v);
				return;
			}
			if (e.code === "KeyC") {
				e.preventDefault();
				setIntercomOpen((v) => !v);
				return;
			}
			if (e.code === "KeyV") {
				e.preventDefault();
				if (voiceRef.current?.isListening) voiceRef.current.stopListening();
				else voiceRef.current?.startListening();
				return;
			}
			if (e.code === "KeyF" && focusRef.current.kind === "manager-pc") {
				e.preventDefault();
				if (document.pointerLockElement) document.exitPointerLock?.();
				setManagerWebUiOpen(true);
				return;
			}
			if (e.code === "KeyF" && (focusRef.current.kind === "agent" || focusRef.current.kind === "folder") && focusRef.current.agentId) {
				e.preventDefault();
				if (focusRef.current.kind === "agent") {
					const slot = engineRef.current?.getFloorLayout()?.desksByAgent.get(focusRef.current.agentId);
					if (slot) {
						const termVec = engineRef.current!.camera.position.clone().set(
							slot.terminalPos.x,
							slot.terminalPos.y,
							slot.terminalPos.z,
						);
						engineRef.current?.player.leanToTerminal(termVec, slot.facingYaw);
					}
				}
				setInspectAgentId(focusRef.current.agentId);
				return;
			}
			if (e.code === "KeyE" && focusRef.current.kind === "weapon-pickup" && focusRef.current.weaponKind) {
				e.preventDefault();
				engineRef.current?.pickupWeapon(focusRef.current.weaponKind);
				syncWeapons();
				flashToast(`EQUIPPED ${WEAPON_LABELS[focusRef.current.weaponKind]}`);
				return;
			}
			if (e.code === "KeyE" && focusRef.current.kind === "empty-desk" && focusRef.current.deskKey) {
				e.preventDefault();
				setHireTarget({
					deskKey: focusRef.current.deskKey,
					roomId: focusRef.current.roomId ?? "",
				});
				return;
			}
			if (e.code === "KeyX") {
				e.preventDefault();
				if (engineRef.current?.getWeaponState().equipped) {
					triggerWeaponAttack();
					return;
				}
				if (focusRef.current.kind === "agent" && focusRef.current.agentId) {
					const target = agentsRef.current.find((a) => a.id === focusRef.current.agentId);
					if (target) {
						engineRef.current?.playSeveranceEffect(target.id);
						void bridgeRef.current?.kill(target.id);
					}
				}
			}
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("mousedown", onMouseDown);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("mousedown", onMouseDown);
		};
	}, [flashToast, modalOpen, syncWeapons]);

	const focusedAgent =
		(focus.kind === "agent" || focus.kind === "folder") && focus.agentId
			? agents.find((a) => a.id === focus.agentId) ?? null
			: null;
	const inspectedAgent = inspectAgentId
		? agents.find((a) => a.id === inspectAgentId) ?? null
		: null;
	const alertAgents = agents.filter((a) => a.status === "needs-you" || a.needsYou !== null);
	const speakingAgent = speakingAgentId
		? agents.find((a) => a.id === speakingAgentId) ?? null
		: null;
	const layout = engineRef.current?.getFloorLayout() ?? null;

	const handleToggleMute = () => {
		const next = !muted;
		setMuted(next);
		engineRef.current?.audio.setMuted(next);
		if (next) voiceRef.current?.stopSpeaking();
	};

	const handleToggleVoice = () => {
		engineRef.current?.audio.unlock();
		if (voiceRef.current?.isListening) voiceRef.current.stopListening();
		else voiceRef.current?.startListening();
	};

	const handleHire = (req: SpawnDeskRequest) => {
		void bridgeRef.current?.spawn(req);
	};

	const handleKill = (agent: OfficeAgent) => {
		if (inspectAgentId === agent.id) setInspectAgentId(null);
		engineRef.current?.playSeveranceEffect(agent.id);
		void bridgeRef.current?.kill(agent.id);
	};

	const hireRoom = hireTarget && layout
		? layout.rooms.find((r) => r.id === hireTarget.roomId) ?? null
		: null;

	return (
		<div className="office-root">
			<div ref={mountRef} style={{ width: "100%", height: "100%" }} />

			{loading && (
				<div className="office-loading">
					<div className="lumon-mark" />
					<h1>PULSAR OFFICE</h1>
					<div className="office-loading-bar">
						<div className="office-loading-fill" style={{ width: `${loadPct}%` }} />
					</div>
					<div className="office-loading-sub">{loadLabel}</div>
				</div>
			)}

			{!loading && (
				<HudOverlay
					mode={mode}
					currentRoomLabel={roomLabel}
					currentRoomHasAlert={roomHasAlert}
					focusTarget={focus}
					focusedAgent={focusedAgent}
					alertAgents={alertAgents}
					muted={muted}
					listening={listening}
					interimTranscript={interimTranscript}
					speakingAgentName={speakingAgent?.name ?? null}
					speakingSubtitle={speakingSubtitle}
					pointerLocked={pointerLocked}
					equippedWeapon={equippedWeapon}
					weaponInventory={weaponInventory}
					statusToast={statusToast}
					onToggleMute={handleToggleMute}
					onToggleVoice={handleToggleVoice}
					onOpenMap={() => setMapOpen(true)}
					onOpenIntercom={() => setIntercomOpen(true)}
					onOpenManagerWebUi={() => setManagerWebUiOpen(true)}
					onPickupWeapon={(kind) => {
						engineRef.current?.pickupWeapon(kind);
						syncWeapons();
						flashToast(`EQUIPPED ${WEAPON_LABELS[kind]}`);
					}}
					onEquipWeapon={(kind) => {
						engineRef.current?.equipWeapon(kind);
						syncWeapons();
					}}
					onInspectAgent={(a) => setInspectAgentId(a.id)}
					onHireAtDesk={(deskKey, roomId) => setHireTarget({ deskKey, roomId })}
					onKillAgent={handleKill}
					onTeleportToAgent={(id) => engineRef.current?.teleportToAgent(id)}
					onTouchMove={(x, y) => engineRef.current?.player.setTouchMove(x, y)}
					rooms={layout?.rooms ?? []}
				/>
			)}

			{inspectedAgent && (
				<ScreenInspector
					agent={inspectedAgent}
					lines={transcriptsRef.current.get(inspectedAgent.id) ?? []}
					onClose={() => {
						setInspectAgentId(null);
						engineRef.current?.player.exitLean();
					}}
					onSend={(text) => handleTalkOrFire(inspectedAgent.id, text)}
					onApprove={(ok) => void bridgeRef.current?.approve(inspectedAgent.id, ok)}
					onKill={() => handleKill(inspectedAgent)}
					onVoiceTalk={handleToggleVoice}
				/>
			)}

			{hireTarget && (
				<HireModal
					deskKey={hireTarget.deskKey}
					defaultCwd={hireRoom?.cwd ?? ""}
					roomName={hireRoom?.displayName ?? "PULSAR"}
					onClose={() => setHireTarget(null)}
					onHire={handleHire}
				/>
			)}

			{mapOpen && layout && (
				<FloorplanMap
					layout={layout}
					agents={agents}
					agentPositions={engineRef.current?.getAgentPositions() ?? []}
					playerPos={{
						x: engineRef.current?.player.pos.x ?? 0,
						z: engineRef.current?.player.pos.z ?? 0,
					}}
					onTeleportLobby={() => {
						engineRef.current?.teleportToLobby();
						setMapOpen(false);
					}}
					onTeleportBoss={() => {
						engineRef.current?.teleportToBossOffice();
						setMapOpen(false);
					}}
					onTeleportWeaponsRoom={() => {
						engineRef.current?.teleportToWeaponsRoom();
						setMapOpen(false);
					}}
					onTeleportRoom={(rid) => {
						engineRef.current?.teleportToRoom(rid);
						setMapOpen(false);
					}}
					onClose={() => setMapOpen(false)}
				/>
			)}

			{intercomOpen && (
				<IntercomBar
					agents={agents}
					onSend={(id, body) => handleTalkOrFire(id, body)}
					onClose={() => setIntercomOpen(false)}
				/>
			)}

			{managerWebUiOpen && (
				<ManagerWebUiModal
					mode={mode}
					agents={agents}
					onInspectAgent={(id) => setInspectAgentId(id)}
					onKillAgent={handleKill}
					onClose={() => setManagerWebUiOpen(false)}
				/>
			)}
		</div>
	);
}
