import { useCallback, useEffect, useRef, useState } from "react";
import type {
	BossFolderItem,
	HandoffLink,
	MeetingState,
	OfficeAgent,
	OfficeMessageEvent,
	SpawnDeskRequest,
} from "../../../src/shared/types.ts";
import { isFiringPhrase, parseVoiceCommand, WEAPON_LABELS, type WeaponKind } from "../../../src/shared/firing.ts";
import { OfficeEngine, type EngineStats } from "../engine/OfficeEngine.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";
import { VoiceController, type NeuralTtsStatus } from "../engine/VoiceController.ts";
import { OfficeBridge } from "../net/pulsar-bridge.ts";
import { ConferenceOverlay } from "./ConferenceOverlay.tsx";
import { FloorplanMap } from "./FloorplanMap.tsx";
import { HireModal } from "./HireModal.tsx";
import { HudOverlay } from "./HudOverlay.tsx";
import { IntercomBar } from "./IntercomBar.tsx";
import { ManagerWebUiModal } from "./ManagerWebUiModal.tsx";
import { QuickJumpModal } from "./QuickJumpModal.tsx";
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
			teleportConference(): void;
			teleportCoffee(): void;
			teleportRoom(roomId: string): void;
			teleportAgent(agentId: string): void;
			getLayout(): ReturnType<OfficeEngine["getFloorLayout"]>;
			getStats(): EngineStats;
			getAgentPositions(): ReturnType<OfficeEngine["getAgentPositions"]>;
			equipWeapon(kind: WeaponKind | null): void;
			openMap(open: boolean): void;
			openInspector(agentId: string | null): void;
			openManagerWebUi(open: boolean): void;
			openQuickJump(open: boolean): void;
			toggleOverview(on: boolean): void;
			startMeeting(roomId: string): void;
			interruptMeeting(text: string): void;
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
	const meetingRef = useRef<MeetingState | null>(null);
	const prevMeetingParticipantsRef = useRef<string[]>([]);
	const autoSpeakRef = useRef(true);
	const activeConversationRef = useRef<{ agentId: string; until: number } | null>(null);
	const alertCycleIdxRef = useRef(0);
	const seenAlertsRef = useRef(new Set<string>());
	const severTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const roomIdRef = useRef<string | null>(null);

	const [loading, setLoading] = useState(true);
	const [loadPct, setLoadPct] = useState(0);
	const [loadLabel, setLoadLabel] = useState("Initializing operations floor...");
	const [mode, setMode] = useState<"live" | "demo">("live");
	const [agents, setAgents] = useState<OfficeAgent[]>([]);
	const [messages, setMessages] = useState<OfficeMessageEvent[]>([]);
	const [bossFolders, setBossFolders] = useState<BossFolderItem[]>([]);
	const [handoffs, setHandoffs] = useState<HandoffLink[]>([]);
	const [meeting, setMeeting] = useState<MeetingState | null>(null);
	const [bargeInActive, setBargeInActive] = useState(false);
	const [focus, setFocus] = useState<FocusTarget>(EMPTY_FOCUS);
	const [roomLabel, setRoomLabel] = useState("RECEPTION LOBBY");
	const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
	const [roomHasAlert, setRoomHasAlert] = useState(false);
	const [overviewActive, setOverviewActive] = useState(false);
	const [muted, setMuted] = useState(false);
	const [autoSpeakReplies, setAutoSpeakReplies] = useState(true);
	const [neuralTts, setNeuralTts] = useState<NeuralTtsStatus>({ state: "idle" });
	const [listening, setListening] = useState(false);
	const [interimTranscript, setInterimTranscript] = useState("");
	const [speakingAgentId, setSpeakingAgentId] = useState<string | null>(null);
	const [speakingSubtitle, setSpeakingSubtitle] = useState("");
	const [pointerLocked, setPointerLocked] = useState(false);
	const [equippedWeapon, setEquippedWeapon] = useState<WeaponKind | null>(null);
	const [weaponInventory, setWeaponInventory] = useState<WeaponKind[]>([]);
	const [statusToast, setStatusToast] = useState<string | null>(null);
	const [pendingSever, setPendingSever] = useState<{ agent: OfficeAgent; secondsLeft: number } | null>(null);

	const [inspectAgentId, setInspectAgentId] = useState<string | null>(null);
	const [hireTarget, setHireTarget] = useState<{ deskKey: string; roomId: string } | null>(null);
	const [mapOpen, setMapOpen] = useState(false);
	const [intercomOpen, setIntercomOpen] = useState(false);
	const [managerWebUiOpen, setManagerWebUiOpen] = useState(false);
	const [quickJumpOpen, setQuickJumpOpen] = useState(false);
	const [, forceTranscriptTick] = useState(0);

	agentsRef.current = agents;
	focusRef.current = focus;
	inspectAgentIdRef.current = inspectAgentId;
	meetingRef.current = meeting;
	autoSpeakRef.current = autoSpeakReplies;
	roomIdRef.current = currentRoomId;

	const modalOpen = Boolean(inspectAgentId || hireTarget || mapOpen || intercomOpen || managerWebUiOpen || quickJumpOpen);

	const flashToast = useCallback((msg: string) => {
		setStatusToast(msg);
		window.setTimeout(() => {
			setStatusToast((cur) => (cur === msg ? null : cur));
		}, 2600);
	}, []);

	const speakAgentText = useCallback(
		(
			agentId: string,
			text: string,
			interrupt = true,
			kind: "direct" | "reply" | "chatter" | "alert" | "meeting" = "direct",
		) => {
			const engine = engineRef.current;
			const agent = agentsRef.current.find((a) => a.id === agentId);
			const voice = voiceRef.current;
			if (!engine || !agent || !voice) return;
			const ear = engine.getAgentEarshot(agentId);
			if (!ear.pos) return;

			if (kind === "direct") {
				if (inspectAgentIdRef.current !== agentId && ear.dist > 9.5) return;
			} else if (kind === "meeting") {
				const cf = engine.getFloorLayout()?.conferenceRoom;
				const nearConf = cf
					? Math.hypot(engine.player.pos.x - cf.center.x, engine.player.pos.z - cf.center.z) <= 10.5
					: false;
				if (!nearConf && ear.dist > 10.5) return;
			} else if (kind === "reply") {
				const active = activeConversationRef.current;
				const inActiveConvo = active && active.agentId === agentId && Date.now() < active.until;
				if (!(inActiveConvo && ear.dist <= 10) && !(ear.dist <= 6.0 && !ear.occluded)) return;
			} else if (kind === "chatter") {
				if (ear.dist > 6.5 || ear.occluded) return;
			} else if (kind === "alert") {
				if (ear.dist > 9.0 || ear.occluded) return;
			}

			if (kind === "chatter") engine.setCoffeeSpeaker(agentId);
			void voice.speakAsAgent(agentId, agent.voiceId, ear.pos, text, {
				interrupt,
				rate: agent.voiceRate,
				pitch: agent.voicePitch,
			});
		},
		[],
	);

	const syncWeapons = useCallback(() => {
		const st = engineRef.current?.getWeaponState();
		if (st) {
			setEquippedWeapon(st.equipped);
			setWeaponInventory(st.inventory);
		}
	}, []);

	const clearPendingSever = useCallback(() => {
		if (severTimerRef.current) {
			clearInterval(severTimerRef.current);
			severTimerRef.current = null;
		}
		setPendingSever(null);
	}, []);

	const executeKillNow = useCallback((agent: OfficeAgent) => {
		clearPendingSever();
		if (inspectAgentIdRef.current === agent.id) setInspectAgentId(null);
		engineRef.current?.playSeveranceEffect(agent.id);
		flashToast(`TERMINATED ${agent.name.toUpperCase()}`);
		void bridgeRef.current?.kill(agent.id);
	}, [clearPendingSever, flashToast]);

	const scheduleUndoableSever = useCallback((agent: OfficeAgent, reason?: string) => {
		clearPendingSever();
		let remaining = 5;
		setPendingSever({ agent, secondsLeft: remaining });
		if (reason) flashToast(reason);
		severTimerRef.current = setInterval(() => {
			remaining -= 1;
			if (remaining <= 0) {
				executeKillNow(agent);
			} else {
				setPendingSever({ agent, secondsLeft: remaining });
			}
		}, 1000);
	}, [clearPendingSever, executeKillNow, flashToast]);

	const callRoomMeeting = useCallback((roomId: string) => {
		const layout = engineRef.current?.getFloorLayout();
		const room = layout?.rooms.find((r) => r.id === roomId);
		if (!room) return;
		const participantIds = room.desks.map((d) => d.agentId).filter((id): id is string => Boolean(id));
		if (participantIds.length === 0) {
			flashToast(`NO AGENTS IN ${room.displayName} TO MEET`);
			return;
		}
		engineRef.current?.teleportToConferenceRoom();
		setOverviewActive(false);
		void bridgeRef.current?.startMeeting(
			room.id,
			room.project,
			`Project sync & blockers in ${room.displayName}`,
			participantIds,
		);
		void voiceRef.current?.startBargeInMonitor().then((ok) => setBargeInActive(ok));
		flashToast(`MEETING STARTED · ${room.displayName} (BARGE-IN ACTIVE)`);
	}, [flashToast]);

	const adjournMeeting = useCallback(() => {
		voiceRef.current?.stopBargeInMonitor();
		voiceRef.current?.stopSpeaking();
		setBargeInActive(false);
		void bridgeRef.current?.endMeeting();
	}, []);

	const jumpTo = useCallback((fn: (engine: OfficeEngine) => void) => {
		engineRef.current?.setOverviewMode(false);
		setOverviewActive(false);
		if (engineRef.current) fn(engineRef.current);
	}, []);

	const jumpToNextAlert = useCallback(() => {
		const alerts = agentsRef.current.filter((a) => a.status === "needs-you" || a.needsYou !== null);
		if (alerts.length === 0) {
			flashToast("NO ACTIVE BLOCKERS");
			return;
		}
		const target = alerts[alertCycleIdxRef.current % alerts.length]!;
		alertCycleIdxRef.current += 1;
		jumpTo((e) => e.teleportToAgent(target.id));
		flashToast(`JUMPED TO BLOCKER: ${target.name.toUpperCase()}`);
	}, [flashToast, jumpTo]);

	const toggleOverview = useCallback(() => {
		const next = !engineRef.current?.isOverviewMode();
		engineRef.current?.setOverviewMode(next);
		setOverviewActive(next);
	}, []);

	const resolveVoiceTarget = useCallback((): { id: string; label: string; dist: number | null } | null => {
		const engine = engineRef.current;
		if (inspectAgentIdRef.current) {
			const a = agentsRef.current.find((it) => it.id === inspectAgentIdRef.current);
			if (a) {
				const d = engine?.getAgentEarshot(a.id).dist ?? null;
				return { id: a.id, label: a.name.toUpperCase(), dist: Number.isFinite(d) ? d : null };
			}
		}
		if ((focusRef.current.kind === "agent" || focusRef.current.kind === "folder") && focusRef.current.agentId) {
			const a = agentsRef.current.find((it) => it.id === focusRef.current.agentId);
			if (a) {
				const ear = engine?.getAgentEarshot(a.id);
				if (!ear || ear.dist <= 4.0) {
					return { id: a.id, label: a.name.toUpperCase(), dist: ear && Number.isFinite(ear.dist) ? ear.dist : null };
				}
			}
		}
		if (engine) {
			let best: { id: string; label: string; dist: number } | null = null;
			for (const a of agentsRef.current) {
				const ear = engine.getAgentEarshot(a.id);
				if (ear.occluded || ear.dist > 2.6) continue;
				if (!best || ear.dist < best.dist) {
					best = { id: a.id, label: a.name.toUpperCase(), dist: ear.dist };
				}
			}
			if (best) return best;
		}
		return null;
	}, []);

	const handleTalkOrFire = useCallback(
		(targetId: string, text: string) => {
			const bridge = bridgeRef.current;
			if (!bridge) return;
			activeConversationRef.current = { agentId: targetId, until: Date.now() + 30_000 };
			if (isFiringPhrase(text)) {
				const target = agentsRef.current.find((a) => a.id === targetId);
				if (target) {
					speakAgentText(targetId, "Understood, manager. Packing up my desk now.", true, "direct");
					scheduleUndoableSever(target, `FIRING ${target.name.toUpperCase()} — UNDO WITHIN 5s`);
					return;
				}
			}
			void bridge.talk(targetId, text);
		},
		[scheduleUndoableSever, speakAgentText],
	);

	useEffect(() => {
		engineRef.current?.player.setEnabled(!modalOpen && !overviewActive);
	}, [modalOpen, overviewActive]);

	useEffect(() => {
		const container = mountRef.current;
		if (!container) return;

		const engine = new OfficeEngine(container, {
			onLoadProgress: (pct, label) => {
				setLoadPct(pct);
				setLoadLabel(label);
			},
			onReady: () => {
				setLoading(false);
				voiceRef.current?.warmupNeuralTts();
			},
			onFocusChange: (t) => setFocus(t),
			onRoomChange: (label, hasAlert, rId) => {
				setRoomLabel(label);
				setRoomHasAlert(hasAlert);
				setCurrentRoomId(rId);
			},
			onPointerLockChange: (locked) => setPointerLocked(locked),
			onCoffeeChatter: (speakerId, line) => {
				if (!engine.audio.isMuted && engine.audio.isReady && autoSpeakRef.current) {
					speakAgentText(speakerId, line, false, "chatter");
				}
			},
		});
		engineRef.current = engine;

		const voice = new VoiceController(engine.audio, {
			onListeningChange: (l) => setListening(l),
			onInterimTranscript: (t) => setInterimTranscript(t),
			canStillHear: (agentId) => {
				if (meetingRef.current?.active) {
					const cf = engine.getFloorLayout()?.conferenceRoom;
					if (cf && Math.hypot(engine.player.pos.x - cf.center.x, engine.player.pos.z - cf.center.z) <= 10.5) {
						return true;
					}
				}
				if (inspectAgentIdRef.current === agentId) return true;
				const active = activeConversationRef.current;
				const ear = engine.getAgentEarshot(agentId);
				if (active && active.agentId === agentId && Date.now() < active.until && ear.dist <= 10) return true;
				return ear.dist <= 8.5 && !ear.occluded;
			},
			getDistanceScale: (agentId) => {
				const ear = engine.getAgentEarshot(agentId);
				if (ear.dist >= 8.5) return 0;
				const linear = Math.max(0, 1 - Math.max(0, ear.dist - 1.0) / 7.5);
				return ear.occluded ? linear * 0.2 : linear;
			},
			onBargeIn: () => {
				if (meetingRef.current?.active) {
					engine.setMeetingSpeaker(null, true);
					setMeeting((cur) => (cur ? { ...cur, interruptedByOperator: true, speakingAgentId: null } : null));
					flashToast("INTERRUPTED — SPEAK NOW");
				}
			},
			onQueueDrained: () => {
				if (meetingRef.current?.active && !meetingRef.current.interruptedByOperator) {
					if (bridgeRef.current?.isDemo) {
						window.setTimeout(() => {
							if (meetingRef.current?.active && !voice.isSpeaking && !meetingRef.current.interruptedByOperator) {
								void bridgeRef.current?.advanceDemoMeeting();
							}
						}, 450);
					}
				}
			},
			onFinalTranscript: (text) => {
				const cmd = parseVoiceCommand(text);
				// Handle spoken quick commands first
				if (cmd.kind === "adjourn-meeting" && meetingRef.current?.active) {
					adjournMeeting();
					return;
				}
				if (cmd.kind === "next-alert") {
					jumpToNextAlert();
					return;
				}
				if (cmd.kind === "call-meeting") {
					const layout = engine.getFloorLayout();
					const match = cmd.wing
						? layout?.rooms.find((r) => r.displayName.toLowerCase().includes(cmd.wing!.toLowerCase()))
						: layout?.rooms.find((r) => r.id === roomIdRef.current) ?? layout?.rooms[0];
					if (match) callRoomMeeting(match.id);
					return;
				}
				if (cmd.kind === "go-to") {
					const t = cmd.target.toLowerCase();
					setOverviewActive(false);
					if (t.includes("conference")) engine.teleportToConferenceRoom();
					else if (t.includes("coffee") || t.includes("break") || t.includes("lounge")) engine.teleportToCoffeeRoom();
					else if (t.includes("boss") || t.includes("office")) engine.teleportToBossOffice();
					else if (t.includes("weapon") || t.includes("armory")) engine.teleportToWeaponsRoom();
					else if (t.includes("lobby") || t.includes("reception")) engine.teleportToLobby();
					else {
						const r = engine.getFloorLayout()?.rooms.find((rm) => rm.displayName.toLowerCase().includes(t));
						if (r) engine.teleportToRoom(r.id);
					}
					return;
				}
				if (cmd.kind === "approve" || cmd.kind === "deny") {
					const t = resolveVoiceTarget()?.id ?? agentsRef.current.find((a) => a.needsYou)?.id;
					if (t) {
						void bridgeRef.current?.approve(t, cmd.kind === "approve");
						flashToast(`${cmd.kind.toUpperCase()} SENT`);
					}
					return;
				}
				// Active Conference Room Meeting receives spoken input only when within earshot of the boardroom
				if (meetingRef.current?.active) {
					const cf = engine.getFloorLayout()?.conferenceRoom;
					const nearConf = cf
						? Math.hypot(engine.player.pos.x - cf.center.x, engine.player.pos.z - cf.center.z) <= 10
						: true;
					if (!nearConf) {
						flashToast("WALK TO CONFERENCE ROOM TO SPEAK (10m)");
						return;
					}
					void bridgeRef.current?.sendMeetingSpeech(text, true);
					return;
				}
				if (cmd.kind === "addressed") {
					const a = agentsRef.current.find((it) => it.name.toLowerCase().includes(cmd.name.toLowerCase()));
					if (a) {
						const ear = engine.getAgentEarshot(a.id);
						if (inspectAgentIdRef.current !== a.id && (ear.dist > 6.5 || ear.occluded)) {
							flashToast(`${a.name.toUpperCase()} CAN'T HEAR YOU (${Math.round(ear.dist)}m) — WALK CLOSER OR USE [C] INTERCOM`);
							return;
						}
						handleTalkOrFire(a.id, cmd.body);
						return;
					}
				}
				// Strict explicit target within earshot — never silently route across the office!
				const target = resolveVoiceTarget();
				if (!target) {
					flashToast("OUT OF EARSHOT — WALK CLOSER OR USE [C] INTERCOM");
					return;
				}
				handleTalkOrFire(target.id, text);
			},
			onSpeakingChange: (aid, sub) => {
				setSpeakingAgentId(aid);
				setSpeakingSubtitle(sub);
				if (!aid) engine.setCoffeeSpeaker(null);
				if (meetingRef.current?.active) {
					engine.setMeetingSpeaker(aid, Boolean(meetingRef.current.interruptedByOperator && !aid));
				}
			},
			onNeuralStatus: (st) => setNeuralTts(st),
		});
		voiceRef.current = voice;

		const bridge = new OfficeBridge({
			onModeChange: (m) => {
				setMode(m);
				voice.setServerTtsEnabled(m === "live");
			},
			onSnapshot: (snap) => {
				setAgents(snap.agents);
				setMessages(snap.messages);
				setBossFolders(snap.bossFolders);
				setHandoffs(snap.handoffs ?? []);
				voice.setSttProvider(snap.voice.sttProvider);
				const isCloud =
					snap.voice.ttsProvider === "cartesia" ||
					snap.voice.ttsProvider === "elevenlabs" ||
					snap.voice.ttsProvider === "openai";
				voice.setServerCloudTts(isCloud);
				engine.updateAgents(snap.agents, snap.bossFolders, snap.handoffs);
				for (const a of snap.agents) {
					const isAlert = a.status === "needs-you" || a.needsYou !== null;
					if (isAlert && !seenAlertsRef.current.has(a.id)) {
						seenAlertsRef.current.add(a.id);
						const ear = engine.getAgentEarshot(a.id);
						if (ear.pos && ear.dist <= 14) {
							engine.audio.playAlertChime(ear.pos, true);
						}
						const callout = a.needsYou?.reason === "approval"
							? `${a.name} here — I need your approval in ${a.project}.`
							: `${a.name} here — quick question for you.`;
						if (!engine.audio.isMuted && engine.audio.isReady && autoSpeakRef.current && ear.dist <= 9.0 && !ear.occluded) {
							speakAgentText(a.id, callout, false, "alert");
						}
					} else if (!isAlert && seenAlertsRef.current.has(a.id)) {
						seenAlertsRef.current.delete(a.id);
					}
				}
			},
			onMessage: (msg) => {
				engine.handleMessageEvent(msg);
				setMessages((prev) => [...prev.slice(-59), msg]);
			},
			onTranscript: (agentId, lines) => {
				transcriptsRef.current.set(agentId, lines);
				engine.setTranscriptLines(agentId, lines);
				forceTranscriptTick((n) => (n + 1) % 10000);
			},
			onAgentReply: (agentId, text) => {
				if (autoSpeakRef.current) speakAgentText(agentId, text, true, "reply");
			},
			onMeetingUpdate: (m) => {
				if (m?.active) {
					prevMeetingParticipantsRef.current = m.participantIds;
					setMeeting(m);
					engine.setConferenceMeeting(m);
					const last = m.messages[m.messages.length - 1];
					if (last && last.speakerId !== "operator" && m.speakingAgentId === last.speakerId) {
						speakAgentText(last.speakerId, last.body, true, "meeting");
					}
				} else {
					const prevIds = prevMeetingParticipantsRef.current;
					prevMeetingParticipantsRef.current = [];
					setMeeting(null);
					engine.setConferenceMeeting(null, prevIds);
					voice.stopBargeInMonitor();
					setBargeInActive(false);
				}
			},
		});
		bridgeRef.current = bridge;

		let cancelled = false;
		void engine.loadAssets().then(() => {
			if (!cancelled) void bridge.start();
		});

		window.__PULSAR_OFFICE_DEBUG__ = {
			setCamera: (pos, lookAt) => {
				const THREE_POS = engine.camera.position.clone().set(pos[0], pos[1], pos[2]);
				const THREE_LOOK = engine.camera.position.clone().set(lookAt[0], lookAt[1], lookAt[2]);
				engine.player.setExactCamera(THREE_POS, THREE_LOOK);
			},
			teleportLobby: () => engine.teleportToLobby(),
			teleportBoss: () => engine.teleportToBossOffice(),
			teleportWeaponsRoom: () => engine.teleportToWeaponsRoom(),
			teleportConference: () => engine.teleportToConferenceRoom(),
			teleportCoffee: () => engine.teleportToCoffeeRoom(),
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
			openQuickJump: (o) => setQuickJumpOpen(o),
			toggleOverview: (on) => {
				engine.setOverviewMode(on);
				setOverviewActive(on);
			},
			startMeeting: (roomId) => callRoomMeeting(roomId),
			interruptMeeting: (text) => void bridge.sendMeetingSpeech(text, true),
			triggerMessage: () => {
				const m = bridge.triggerDemoMessage();
				if (m) engine.handleMessageEvent(m);
			},
			triggerAlert: () => bridge.triggerDemoAlert(),
			triggerDeliverFolder: (id, snap) => engine.triggerDeliverFolder(id, snap),
			triggerSprintBack: (id, snap) => engine.triggerSprintBack(id, snap),
		};

		return () => {
			cancelled = true;
			delete window.__PULSAR_OFFICE_DEBUG__;
			clearPendingSever();
			bridge.dispose();
			voice.dispose();
			engine.dispose();
		};
	}, []);

	// Keyboard shortcuts
	useEffect(() => {
		const triggerWeaponAttack = () => {
			engineRef.current?.useWeapon((hitAgentId, weapon) => {
				const target = agentsRef.current.find((a) => a.id === hitAgentId);
				if (inspectAgentIdRef.current === hitAgentId) setInspectAgentId(null);
				if (target) {
					flashToast(`${WEAPON_LABELS[weapon]} · TERMINATED ${target.name.toUpperCase()}`);
				}
				void bridgeRef.current?.kill(hitAgentId);
			});
		};

		const onMouseDown = (e: MouseEvent) => {
			if (e.button !== 0 || modalOpen || overviewActive) return;
			if (document.pointerLockElement && engineRef.current?.getWeaponState().equipped) {
				triggerWeaponAttack();
			}
		};

		const onKey = (e: KeyboardEvent) => {
			const tag = (e.target as HTMLElement | null)?.tagName;
			const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
			if ((e.metaKey || e.ctrlKey) && e.code === "KeyK") {
				e.preventDefault();
				if (document.pointerLockElement) document.exitPointerLock?.();
				setQuickJumpOpen((v) => !v);
				return;
			}
			if (e.code === "Escape") {
				setInspectAgentId(null);
				setHireTarget(null);
				setMapOpen(false);
				setIntercomOpen(false);
				setManagerWebUiOpen(false);
				setQuickJumpOpen(false);
				engineRef.current?.player.exitLean();
				return;
			}
			if (typing) return;
			if (e.code === "Tab" && (!modalOpen || mapOpen)) {
				e.preventDefault();
				setMapOpen((v) => !v);
				return;
			}
			if (modalOpen) return;

			if (e.code === "KeyG") {
				e.preventDefault();
				jumpToNextAlert();
				return;
			}
			if (e.code === "KeyO") {
				e.preventDefault();
				toggleOverview();
				return;
			}
			if (e.code === "KeyM" && roomIdRef.current) {
				e.preventDefault();
				callRoomMeeting(roomIdRef.current);
				return;
			}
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
					if (target) scheduleUndoableSever(target);
				}
			}
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("mousedown", onMouseDown);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("mousedown", onMouseDown);
		};
	}, [callRoomMeeting, flashToast, jumpToNextAlert, mapOpen, modalOpen, overviewActive, scheduleUndoableSever, syncWeapons, toggleOverview]);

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
	const projectNames = [...new Set(agents.map((a) => a.project))];

	const voiceTarget = resolveVoiceTarget();
	const voiceTargetLabel = meeting?.active
		? `CONFERENCE (${meeting.projectName.toUpperCase()})`
		: voiceTarget
			? `${voiceTarget.label}${voiceTarget.dist !== null ? ` (${voiceTarget.dist.toFixed(1)}m)` : ""}`
			: "OUT OF EARSHOT — WALK CLOSER";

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
		scheduleUndoableSever(agent);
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
					currentRoomId={currentRoomId}
					currentRoomHasAlert={roomHasAlert}
					overviewActive={overviewActive}
					focusTarget={focus}
					focusedAgent={focusedAgent}
					alertAgents={alertAgents}
					voiceTargetLabel={voiceTargetLabel}
					muted={muted}
					autoSpeakReplies={autoSpeakReplies}
					ttsLabel={
						neuralTts.state === "ready"
							? `TTS·${neuralTts.backend === "webgpu" ? "GPU" : "WASM"}`
							: neuralTts.state === "loading" && typeof neuralTts.pct === "number" && neuralTts.pct > 0
								? `TTS ${neuralTts.pct}%`
								: "TTS"
					}
					listening={listening}
					interimTranscript={interimTranscript}
					speakingAgentName={speakingAgent?.name ?? null}
					speakingSubtitle={speakingSubtitle}
					pointerLocked={pointerLocked}
					equippedWeapon={equippedWeapon}
					weaponInventory={weaponInventory}
					statusToast={statusToast}
					pendingSever={pendingSever}
					onUndoSever={clearPendingSever}
					onConfirmSeverNow={() => pendingSever && executeKillNow(pendingSever.agent)}
					onToggleMute={handleToggleMute}
					onToggleAutoSpeak={() => setAutoSpeakReplies((v) => !v)}
					onToggleVoice={handleToggleVoice}
					onToggleOverview={toggleOverview}
					onOpenQuickJump={() => setQuickJumpOpen(true)}
					onOpenMap={() => setMapOpen(true)}
					onOpenIntercom={() => setIntercomOpen(true)}
					onOpenManagerWebUi={() => setManagerWebUiOpen(true)}
					onCallRoomMeeting={callRoomMeeting}
					onApproveAgent={(id, ok) => void bridgeRef.current?.approve(id, ok)}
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
					onTeleportToAgent={(id) => jumpTo((e) => e.teleportToAgent(id))}
					onTouchMove={(x, y) => engineRef.current?.player.setTouchMove(x, y)}
					rooms={layout?.rooms ?? []}
				/>
			)}

			{meeting?.active && (
				<ConferenceOverlay
					meeting={meeting}
					agents={agents}
					bargeInActive={bargeInActive}
					onToggleBargeIn={() => {
						if (bargeInActive) {
							voiceRef.current?.stopBargeInMonitor();
							setBargeInActive(false);
						} else {
							void voiceRef.current?.startBargeInMonitor().then((ok) => setBargeInActive(ok));
						}
					}}
					onInterruptSend={(text) => {
						voiceRef.current?.stopSpeaking();
						void bridgeRef.current?.sendMeetingSpeech(text, true);
					}}
					onNextSpeaker={() => void bridgeRef.current?.advanceDemoMeeting()}
					onAdjourn={adjournMeeting}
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
					handoffs={handoffs}
					agentPositions={engineRef.current?.getAgentPositions() ?? []}
					playerPos={{
						x: engineRef.current?.player.pos.x ?? 0,
						z: engineRef.current?.player.pos.z ?? 0,
					}}
					onTeleportLobby={() => {
						jumpTo((e) => e.teleportToLobby());
						setMapOpen(false);
					}}
					onTeleportBoss={() => {
						jumpTo((e) => e.teleportToBossOffice());
						setMapOpen(false);
					}}
					onTeleportWeaponsRoom={() => {
						jumpTo((e) => e.teleportToWeaponsRoom());
						setMapOpen(false);
					}}
					onTeleportConference={() => {
						jumpTo((e) => e.teleportToConferenceRoom());
						setMapOpen(false);
					}}
					onTeleportCoffee={() => {
						jumpTo((e) => e.teleportToCoffeeRoom());
						setMapOpen(false);
					}}
					onTeleportRoom={(rid) => {
						jumpTo((e) => e.teleportToRoom(rid));
						setMapOpen(false);
					}}
					onTeleportAgent={(aid) => {
						jumpTo((e) => e.teleportToAgent(aid));
						setMapOpen(false);
					}}
					onCallMeeting={(room) => {
						setMapOpen(false);
						callRoomMeeting(room.id);
					}}
					onClose={() => setMapOpen(false)}
				/>
			)}

			{quickJumpOpen && layout && (
				<QuickJumpModal
					agents={agents}
					rooms={layout.rooms}
					bossFolders={bossFolders}
					onJumpAgent={(aid) => jumpTo((e) => e.teleportToAgent(aid))}
					onJumpRoom={(rid) => jumpTo((e) => e.teleportToRoom(rid))}
					onJumpSpecial={(where) => {
						if (where === "webui") setManagerWebUiOpen(true);
						else if (where === "overview") toggleOverview();
						else {
							jumpTo((e) => {
								if (where === "lobby") e.teleportToLobby();
								else if (where === "boss") e.teleportToBossOffice();
								else if (where === "weapons") e.teleportToWeaponsRoom();
								else if (where === "conference") e.teleportToConferenceRoom();
								else if (where === "coffee") e.teleportToCoffeeRoom();
							});
						}
					}}
					onCallMeeting={(room) => callRoomMeeting(room.id)}
					onOpenFolder={(aid) => setInspectAgentId(aid)}
					onDismissFolder={(aid) => void bridgeRef.current?.dismissBossFolder(aid)}
					onClose={() => setQuickJumpOpen(false)}
				/>
			)}

			{intercomOpen && (
				<IntercomBar
					agents={agents}
					messages={messages}
					projects={projectNames}
					onSend={(req) => void bridgeRef.current?.talkBroadcast(req)}
					onJumpAgent={(aid) => jumpTo((e) => e.teleportToAgent(aid))}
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
