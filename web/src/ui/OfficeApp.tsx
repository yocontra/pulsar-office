import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeAgent, SpawnDeskRequest } from "../../../src/shared/types.ts";
import { OfficeEngine, type EngineStats } from "../engine/OfficeEngine.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";
import { VoiceController } from "../engine/VoiceController.ts";
import { OfficeBridge } from "../net/pulsar-bridge.ts";
import { FloorplanMap } from "./FloorplanMap.tsx";
import { HireModal } from "./HireModal.tsx";
import { HudOverlay } from "./HudOverlay.tsx";
import { IntercomBar } from "./IntercomBar.tsx";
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
			teleportRoom(roomId: string): void;
			teleportAgent(agentId: string): void;
			getLayout(): ReturnType<OfficeEngine["getFloorLayout"]>;
			getStats(): EngineStats;
			openMap(open: boolean): void;
			openInspector(agentId: string | null): void;
			triggerMessage(): void;
			triggerAlert(): void;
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

	const [inspectAgentId, setInspectAgentId] = useState<string | null>(null);
	const [hireTarget, setHireTarget] = useState<{ deskKey: string; roomId: string } | null>(null);
	const [mapOpen, setMapOpen] = useState(false);
	const [intercomOpen, setIntercomOpen] = useState(false);
	const [, forceTranscriptTick] = useState(0);

	agentsRef.current = agents;
	focusRef.current = focus;

	const modalOpen = Boolean(inspectAgentId || hireTarget || mapOpen || intercomOpen);

	useEffect(() => {
		engineRef.current?.player.setEnabled(!modalOpen);
	}, [modalOpen]);

	const speakAgentText = useCallback((agentId: string, text: string, interrupt = true) => {
		const agent = agentsRef.current.find((a) => a.id === agentId);
		const pos = engineRef.current?.getAgentHeadPos(agentId);
		if (!agent || !pos || !voiceRef.current) return;
		void voiceRef.current.speakAsAgent(agentId, agent.voiceId, pos, text, { interrupt });
	}, []);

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
					inspectAgentId ||
					(focusRef.current.kind === "agent" ? focusRef.current.agentId : null) ||
					agentsRef.current.find((a) => a.status === "needs-you")?.id ||
					agentsRef.current[0]?.id;
				if (targetId && bridgeRef.current) {
					void bridgeRef.current.talk(targetId, text);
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
				engine.updateAgents(snap.agents);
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
			teleportRoom: (id) => engine.teleportToRoom(id),
			teleportAgent: (id) => engine.teleportToAgent(id),
			getLayout: () => engine.getFloorLayout(),
			getStats: () => engine.getStats(),
			openMap: (o) => setMapOpen(o),
			openInspector: (aid) => setInspectAgentId(aid),
			triggerMessage: () => {
				const m = bridge.triggerDemoMessage();
				if (m) engine.handleMessageEvent(m);
			},
			triggerAlert: () => {
				bridge.triggerDemoAlert();
			},
		};

		return () => {
			delete window.__PULSAR_OFFICE_DEBUG__;
			bridge.dispose();
			voice.dispose();
			engine.dispose();
		};
	}, []);

	// Keyboard shortcuts: V voice, F inspect CRT, E hire empty desk, X sever agent, C intercom, Tab map, Esc close
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement | null)?.tagName;
			const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
			if (e.code === "Escape") {
				setInspectAgentId(null);
				setHireTarget(null);
				setMapOpen(false);
				setIntercomOpen(false);
				engineRef.current?.player.exitLean();
				return;
			}
			if (typing) return;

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
			if (e.code === "KeyF" && focusRef.current.kind === "agent" && focusRef.current.agentId) {
				e.preventDefault();
				const slot = engineRef.current?.getFloorLayout()?.desksByAgent.get(focusRef.current.agentId);
				if (slot) {
					const termVec = engineRef.current!.camera.position.clone().set(
						slot.terminalPos.x,
						slot.terminalPos.y,
						slot.terminalPos.z,
					);
					engineRef.current?.player.leanToTerminal(termVec, slot.facingYaw);
				}
				setInspectAgentId(focusRef.current.agentId);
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
			if (e.code === "KeyX" && focusRef.current.kind === "agent" && focusRef.current.agentId) {
				e.preventDefault();
				const target = agentsRef.current.find((a) => a.id === focusRef.current.agentId);
				if (target) {
					void bridgeRef.current?.kill(target.id);
				}
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	const focusedAgent =
		focus.kind === "agent" && focus.agentId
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
					onToggleMute={handleToggleMute}
					onToggleVoice={handleToggleVoice}
					onOpenMap={() => setMapOpen(true)}
					onOpenIntercom={() => setIntercomOpen(true)}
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
					onSend={(text) => void bridgeRef.current?.talk(inspectedAgent.id, text)}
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
					playerPos={{
						x: engineRef.current?.player.pos.x ?? 0,
						z: engineRef.current?.player.pos.z ?? 0,
					}}
					onTeleportLobby={() => {
						engineRef.current?.teleportToLobby();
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
					onSend={(id, body) => void bridgeRef.current?.talk(id, body)}
					onClose={() => setIntercomOpen(false)}
				/>
			)}
		</div>
	);
}
