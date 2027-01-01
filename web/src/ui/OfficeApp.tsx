import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type {
	BossFolderItem,
	ConferenceScreenContent,
	HandoffLink,
	MeetingState,
	OfficeAgent,
	OfficeHumanPeer,
	OfficeMessageEvent,
	SpawnDeskRequest,
} from "../../../src/shared/types.ts";
import { isFiringPhrase, parseVoiceCommand, type WeaponKind } from "../../../src/shared/firing.ts";
import { OfficeEngine, type EngineStats } from "../engine/OfficeEngine.ts";
import { outageTime } from "../engine/MainBreaker.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";
import { VoiceController, type NeuralTtsStatus } from "../engine/VoiceController.ts";
import { isHumanVerified, onVerifiedChange } from "../net/human-auth.ts";
import { OfficeBridge } from "../net/pulsar-bridge.ts";
import { HudOverlay, WEAPON_NAMES } from "./HudOverlay.tsx";
import { useHudMode } from "./useHudMode.ts";

const ConferenceOverlay = lazy(() =>
	import("./ConferenceOverlay.tsx").then((m) => ({ default: m.ConferenceOverlay })),
);
const FloorplanMap = lazy(() =>
	import("./FloorplanMap.tsx").then((m) => ({ default: m.FloorplanMap })),
);
const HireModal = lazy(() =>
	import("./HireModal.tsx").then((m) => ({ default: m.HireModal })),
);
const IntercomBar = lazy(() =>
	import("./IntercomBar.tsx").then((m) => ({ default: m.IntercomBar })),
);
const ManagerWebUiModal = lazy(() =>
	import("./ManagerWebUiModal.tsx").then((m) => ({ default: m.ManagerWebUiModal })),
);
const ProveHumanModal = lazy(() =>
	import("./ProveHumanModal.tsx").then((m) => ({ default: m.ProveHumanModal })),
);
const QuickJumpModal = lazy(() =>
	import("./QuickJumpModal.tsx").then((m) => ({ default: m.QuickJumpModal })),
);
const ScreenInspector = lazy(() =>
	import("./ScreenInspector.tsx").then((m) => ({ default: m.ScreenInspector })),
);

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
			togglePower(): boolean | null;
			setLook(exposure: number, contrast: number): void;
			giBusy(): boolean;
			setDisabled(bits: number): void;
			benchmarkGi(): { ms: number; mrays: number; texels: number } | null;
			teleportLobby(): void;
			teleportBoss(): void;
			teleportWeaponsRoom(): void;
			teleportConference(roomIndex?: number): void;
			teleportCoffee(): void;
			teleportRoom(roomId: string): void;
			teleportAgent(agentId: string): void;
			getLayout(): ReturnType<OfficeEngine["getFloorLayout"]>;
			getStats(): EngineStats;
			getAgentPositions(): ReturnType<OfficeEngine["getAgentPositions"]>;
			equipWeapon(kind: WeaponKind | null): void;
			attack(heavy?: boolean): boolean;
			reload(): boolean;
			getAmmo(): { ammo: number; magSize: number; reloading: boolean };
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
			injectAgents(agents: OfficeAgent[], snapSeated?: boolean): void;
			setConferenceScreen(content: ConferenceScreenContent): void;
			getVolume(): number;
			getPeers(): OfficeHumanPeer[];
		};
	}
}

const HIT_PLACE = { head: "head", chest: "chest", stomach: "stomach", lShoulder: "left shoulder", rShoulder: "right shoulder", lLeg: "left leg", rLeg: "right leg" } as const;

/** The same person varies what they say, and two people do not say the same thing at once. */
const spokenBefore = new Map<string, number>();
function pickLine(id: string, lines: readonly string[]): string {
	let h = spokenBefore.get(id) ?? [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
	spokenBefore.set(id, ++h);
	return lines[h % lines.length]!;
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
	const autoSpeakDefault = typeof window === "undefined"
		? true
		: new URLSearchParams(window.location.search).get("notts") !== "1";
	const autoSpeakRef = useRef(autoSpeakDefault);
	const activeConversationRef = useRef<{ agentId: string; until: number } | null>(null);
	const alertCycleIdxRef = useRef(0);
	const seenAlertsRef = useRef(new Set<string>());
	const severTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const roomIdRef = useRef<string | null>(null);
	const speakerDisplayNamesRef = useRef(new Map<string, string>());
	const peersRef = useRef<OfficeHumanPeer[]>([]);

	const [loading, setLoading] = useState(true);
	const [loadPct, setLoadPct] = useState(0);
	const [loadLabel, setLoadLabel] = useState("Opening the floor");
	const [loadDetail, setLoadDetail] = useState("Starting engine");
	const [mode, setMode] = useState<"live" | "demo">("live");
	const [agents, setAgents] = useState<OfficeAgent[]>([]);
	const [messages, setMessages] = useState<OfficeMessageEvent[]>([]);
	const [bossFolders, setBossFolders] = useState<BossFolderItem[]>([]);
	const [handoffs, setHandoffs] = useState<HandoffLink[]>([]);
	const [peers, setPeers] = useState<OfficeHumanPeer[]>([]);
	const [meeting, setMeeting] = useState<MeetingState | null>(null);
	const [bargeInActive, setBargeInActive] = useState(false);
	const [focus, setFocus] = useState<FocusTarget>(EMPTY_FOCUS);
	const [roomLabel, setRoomLabel] = useState("RECEPTION LOBBY");
	const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
	const [roomHasAlert, setRoomHasAlert] = useState(false);
	const [overviewActive, setOverviewActive] = useState(false);
	const [cinemaMode, setCinemaMode] = useState(false);
	const [muted, setMuted] = useState(false);
	const [volume, setVolume] = useState(0.8);
	const [autoSpeakReplies, setAutoSpeakReplies] = useState(autoSpeakDefault);
	const [neuralTts, setNeuralTts] = useState<NeuralTtsStatus>({ state: "idle" });
	const [listening, setListening] = useState(false);
	const [interimTranscript, setInterimTranscript] = useState("");
	const [speakingAgentId, setSpeakingAgentId] = useState<string | null>(null);
	const [speakingSubtitle, setSpeakingSubtitle] = useState("");
	const [pointerLocked, setPointerLocked] = useState(false);
	const [equippedWeapon, setEquippedWeapon] = useState<WeaponKind | null>(null);
	const [weaponInventory, setWeaponInventory] = useState<WeaponKind[]>([]);
	const [weaponAmmo, setWeaponAmmo] = useState({ ammo: 12, magSize: 12, reloading: false });
	const [hitmarker, setHitmarker] = useState(false);
	const [hitmarkerKind, setHitmarkerKind] = useState<"hit" | "heavy" | "ko">("hit");
	const [confirmTerminate, setConfirmTerminate] = useState<OfficeAgent | null>(null);
	const [statusToast, setStatusToast] = useState<string | null>(null);
	const [statusToastKind, setStatusToastKind] = useState<"info" | "success" | "alert">("info");
	const [pendingSever, setPendingSever] = useState<{ agent: OfficeAgent; secondsLeft: number } | null>(null);

	const [inspectAgentId, setInspectAgentId] = useState<string | null>(null);
	const [inspectSource, setInspectSource] = useState<"desk" | "boss-folder">("desk");
	const [hireTarget, setHireTarget] = useState<{ deskKey: string; roomId: string } | null>(null);
	const [mapOpen, setMapOpen] = useState(false);
	const [intercomOpen, setIntercomOpen] = useState(false);
	const [managerWebUiOpen, setManagerWebUiOpen] = useState(false);
	const [quickJumpOpen, setQuickJumpOpen] = useState(false);
	const [humanVerified, setHumanVerified] = useState(() => isHumanVerified());
	const [proveModal, setProveModal] = useState<{ reason: string; onSuccess?: () => void } | null>(null);
	const [, forceTranscriptTick] = useState(0);

	agentsRef.current = agents;
	peersRef.current = peers;
	focusRef.current = focus;
	inspectAgentIdRef.current = inspectAgentId;
	meetingRef.current = meeting;
	autoSpeakRef.current = autoSpeakReplies;
	roomIdRef.current = currentRoomId;

	const modalOpen = Boolean(inspectAgentId || hireTarget || mapOpen || intercomOpen || managerWebUiOpen || quickJumpOpen || proveModal || confirmTerminate);

	const hud = useHudMode({ ready: !loading, pointerLocked, modalOpen });

	useEffect(() => onVerifiedChange(setHumanVerified), []);

	const flashToast = useCallback((msg: string) => {
		const upper = msg.toUpperCase();
		const kind: "info" | "success" | "alert" =
			/FAILED|ERROR|DENIED|TERMINAT|HP LEFT|NO AGENTS|NO PROJECT|MISSING|COULD NOT|CANNOT HEAR/.test(upper)
				? "alert"
				: /APPROVED|VERIFIED|PICKED UP|BOARDROOM|PROJECT LEADS|WALKING IT OFF|NEW WING|EXPANDED/.test(upper)
					? "success"
					: "info";
		setStatusToastKind(kind);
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
			if (kind === "direct" || kind === "reply") engine.engageAgent(agentId, 16);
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
		engineRef.current?.removeAgentImmediately(agent.id);
		flashToast(`Terminated ${agent.name}`);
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

	const openManagerConsole = useCallback(() => {
		if (document.pointerLockElement) document.exitPointerLock?.();
		engineRef.current?.sitAtManagerDesk();
		setManagerWebUiOpen(true);
	}, []);

	const closeManagerConsole = useCallback(() => {
		setManagerWebUiOpen(false);
		engineRef.current?.player.exitLean();
	}, []);

	const callRoomMeeting = useCallback((roomId: string) => {
		const layout = engineRef.current?.getFloorLayout();
		const room = layout?.rooms.find((r) => r.id === roomId);
		if (!room) {
			flashToast("Go to a project wing to call a meeting");
			return;
		}
		const participantIds = room.desks.map((d) => d.agentId).filter((id): id is string => Boolean(id));
		if (participantIds.length === 0) {
			flashToast(`No agents in ${room.displayName} to meet`);
			return;
		}
		engineRef.current?.teleportToConferenceRoom(0);
		setOverviewActive(false);
		const bridge = bridgeRef.current;
		if (!bridge) return;
		void bridge
			.startMeeting(
				room.id,
				room.project,
				`Project sync & blockers in ${room.displayName}`,
				participantIds,
			)
			.then((mtg) => {
				if (!mtg) {
					flashToast("Meeting failed to start");
					return;
				}
				void voiceRef.current?.startBargeInMonitor().then((ok) => setBargeInActive(ok));
				flashToast(`${room.displayName} is in the boardroom. Speak to interrupt`);
			})
			.catch((err) => {
				flashToast(`Meeting failed: ${err instanceof Error ? err.message : String(err)}`);
			});
	}, [flashToast]);

	const callLeadsMeeting = useCallback(() => {
		const layout = engineRef.current?.getFloorLayout();
		if (!layout) return;
		const maxSeats = Math.max(1, layout.conferenceRoom.seatSlots.length - 1);
		const leadIds: string[] = [];
		for (const room of layout.rooms) {
			if (leadIds.length >= maxSeats) break;
			const roomAgents = room.desks
				.map((d) => (d.agentId ? agentsRef.current.find((a) => a.id === d.agentId) : undefined))
				.filter((a): a is OfficeAgent => Boolean(a));
			if (roomAgents.length === 0) continue;
			roomAgents.sort((a, b) => {
				if (b.subagentsRunning !== a.subagentsRunning) return b.subagentsRunning - a.subagentsRunning;
				const aAlert = a.needsYou !== null || a.status === "needs-you" ? 1 : 0;
				const bAlert = b.needsYou !== null || b.status === "needs-you" ? 1 : 0;
				if (bAlert !== aAlert) return bAlert - aAlert;
				return (b.status === "busy" ? 1 : 0) - (a.status === "busy" ? 1 : 0);
			});
			leadIds.push(roomAgents[0]!.id);
		}
		if (leadIds.length === 0) {
			flashToast("No project leads available");
			return;
		}
		engineRef.current?.teleportToConferenceRoom(0);
		setOverviewActive(false);
		const bridge = bridgeRef.current;
		if (!bridge) return;
		void bridge
			.startMeeting(
				"project-leads",
				"PROJECT LEADS",
				"Cross-project status, blockers & priorities",
				leadIds,
			)
			.then((mtg) => {
				if (!mtg) {
					flashToast("Leads meeting failed to start");
					return;
				}
				void voiceRef.current?.startBargeInMonitor().then((ok) => setBargeInActive(ok));
				flashToast(`${leadIds.length} project leads are in the boardroom. Speak to interrupt`);
			})
			.catch((err) => {
				flashToast(`Leads meeting failed: ${err instanceof Error ? err.message : String(err)}`);
			});
	}, [flashToast]);

	const adjournMeeting = useCallback(() => {
		voiceRef.current?.stopBargeInMonitor();
		voiceRef.current?.stopSpeaking();
		setBargeInActive(false);
		void bridgeRef.current?.endMeeting().catch((err) => {
			flashToast(`Failed to adjourn: ${err instanceof Error ? err.message : String(err)}`);
		});
	}, [flashToast]);

	const jumpTo = useCallback((fn: (engine: OfficeEngine) => void) => {
		engineRef.current?.setOverviewMode(false);
		setOverviewActive(false);
		if (engineRef.current) fn(engineRef.current);
	}, []);

	const jumpToNextAlert = useCallback(() => {
		const alerts = agentsRef.current.filter((a) => a.status === "needs-you" || a.needsYou !== null);
		if (alerts.length === 0) {
			flashToast("Nobody is waiting for you");
			return;
		}
		const target = alerts[alertCycleIdxRef.current % alerts.length]!;
		alertCycleIdxRef.current += 1;
		jumpTo((e) => e.teleportToAgent(target.id));
		flashToast(`${target.name} is waiting for you`);
	}, [flashToast, jumpTo]);

	const togglePower = useCallback(() => {
		const on = engineRef.current?.togglePower();
		if (on === false) flashToast("Main breaker open. The batteries will not last");
	}, [flashToast]);

	/** The remote switch only opens the breaker. Somebody has to walk to the lever to close it. */
	const cutPower = useCallback(() => {
		if (engineRef.current?.isPowered() === false) flashToast("The lever is at the far end of the corridor. Follow the last lamp");
		else togglePower();
	}, [flashToast, togglePower]);

	const toggleOverview = useCallback(() => {
		const next = !engineRef.current?.isOverviewMode();
		engineRef.current?.setOverviewMode(next);
		setOverviewActive(next);
	}, []);

	const handleApproveAgent = useCallback((agentId: string, approved: boolean) => {
		const bridge = bridgeRef.current;
		if (!bridge) return;
		const agent = agentsRef.current.find((a) => a.id === agentId);
		void bridge.approve(agentId, approved).then((res) => {
			if (res.ok) {
				flashToast(`${approved ? "Approved" : "Denied"} ${agent?.name ?? agentId}`);
				return;
			}
			if (res.needsVerify) {
				setProveModal({
					reason: `Verify your identity to ${approved ? "approve" : "deny"} ${agent?.name ?? "this agent"}'s request.`,
					onSuccess: () => {
						setProveModal(null);
						void handleApproveAgent(agentId, approved);
					},
				});
				return;
			}
			flashToast(`Approval failed: ${res.error ?? "unknown error"}`);
		});
	}, [flashToast]);

	const resolveVoiceAudience = useCallback((): {
		direct: { id: string; label: string; dist: number | null } | null;
		overhearers: Array<{ id: string; label: string }>;
	} => {
		const engine = engineRef.current;
		const overhearers: Array<{ id: string; label: string }> = [];
		const addOverhearers = (directId: string | null) => {
			if (!engine) return;
			for (const a of agentsRef.current) {
				if (a.id === directId) continue;
				const ear = engine.getAgentEarshot(a.id);
				if (!ear.occluded && ear.dist <= 4.5 && overhearers.length < 2) {
					overhearers.push({ id: a.id, label: a.name });
				}
			}
		};
		if (inspectAgentIdRef.current) {
			const a = agentsRef.current.find((it) => it.id === inspectAgentIdRef.current);
			if (a) {
				const d = engine?.getAgentEarshot(a.id).dist ?? null;
				addOverhearers(a.id);
				return { direct: { id: a.id, label: a.name, dist: Number.isFinite(d) ? d : null }, overhearers };
			}
		}
		if (engine) {
			const fwdX = -Math.sin(engine.player.yaw);
			const fwdZ = -Math.cos(engine.player.yaw);
			let bestDirect: { id: string; label: string; dist: number; score: number } | null = null;
			let bestCone: { id: string; label: string; dist: number; score: number } | null = null;
			for (const a of agentsRef.current) {
				const ear = engine.getAgentEarshot(a.id);
				if (ear.occluded || !ear.pos || ear.dist > 7.5) continue;
				const dx = ear.pos.x - engine.player.pos.x;
				const dz = ear.pos.z - engine.player.pos.z;
				const hLen = Math.max(0.01, Math.hypot(dx, dz));
				const dot = (dx * fwdX + dz * fwdZ) / hLen;
				if (dot >= 0.72) {
					const score = ear.dist * (1.25 - dot);
					if (!bestDirect || score < bestDirect.score) {
						bestDirect = { id: a.id, label: a.name, dist: ear.dist, score };
					}
				} else if (dot >= 0.30 && ear.dist <= 5.5) {
					const score = ear.dist * (1.35 - dot);
					if (!bestCone || score < bestCone.score) {
						bestCone = { id: a.id, label: a.name, dist: ear.dist, score };
					}
				}
			}
			const chosen = bestDirect ?? bestCone;
			if (chosen) {
				addOverhearers(chosen.id);
				return { direct: { id: chosen.id, label: chosen.label, dist: chosen.dist }, overhearers };
			}
		}
		addOverhearers(null);
		return { direct: null, overhearers };
	}, []);

	const resolveVoiceTarget = useCallback((): { id: string; label: string; dist: number | null } | null => {
		return resolveVoiceAudience().direct;
	}, [resolveVoiceAudience]);

	const handleTalkOrFire = useCallback(
		(targetId: string, text: string) => {
			const bridge = bridgeRef.current;
			if (!bridge) return;
			activeConversationRef.current = { agentId: targetId, until: Date.now() + 30_000 };
			if (isFiringPhrase(text)) {
				const target = agentsRef.current.find((a) => a.id === targetId);
				if (target) {
					speakAgentText(targetId, "Oh. Okay. I'll get my things.", true, "direct");
					scheduleUndoableSever(target, `Terminating ${target.name}. Undo within 5 s`);
					return;
				}
			}
			const target = agentsRef.current.find((a) => a.id === targetId);
			engineRef.current?.engageAgent(targetId, 16);
			if (target) flashToast(`Sent to ${target.name}`);
			void bridge.talk(targetId, text, "urgent").then((res) => {
				if (!res.ok) {
					flashToast(`Could not reach ${target?.name ?? targetId}: ${res.error ?? "error"}`);
				}
			});
		},
		[flashToast, scheduleUndoableSever, speakAgentText],
	);

	useEffect(() => {
		engineRef.current?.player.setEnabled(!modalOpen && !overviewActive);
	}, [modalOpen, overviewActive]);

	useEffect(() => {
		const container = mountRef.current;
		if (!container) return;

		const engine = new OfficeEngine(container, {
			onLoadProgress: (pct, label, detail) => {
				setLoadPct(pct);
				setLoadLabel(label);
				setLoadDetail(detail ?? "");
			},
			onReady: () => {
				setLoading(false);
				setVolume(engine.audio.getVolume());
				setMuted(engine.audio.isMuted);
				voiceRef.current?.warmupNeuralTts();
			},
			onFocusChange: (t) => setFocus(t),
			onBreakerTrip: () => flashToast("The main breaker has tripped. Raise the lever at the far end of the corridor"),
			onOutageLogged: (row) => flashToast(`Power restored. Dark for ${outageTime(row.seconds)}. ${row.remark}`),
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
			onHuddleChatter: (info) => {
				if (!engine.audio.isMuted && engine.audio.isReady && autoSpeakRef.current) {
					speakerDisplayNamesRef.current.set(info.speakerId, info.speakerName);
					engine.setHuddleSpeaker(info.speakerId);
					void voiceRef.current?.speakAsAgent(info.speakerId, info.voiceId, info.pos, info.line, {
						interrupt: false,
						rate: info.voiceRate,
						pitch: info.voicePitch,
					});
				}
			},
			onTopologyChange: (msg) => flashToast(msg),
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
				if (active && active.agentId === agentId && Date.now() < active.until && ear.dist <= 16) return true;
				return ear.dist <= 16.0 || (ear.occluded && ear.dist <= 7.0);
			},
			getDistanceScale: (agentId) => {
				const ear = engine.getAgentEarshot(agentId);
				if (ear.dist >= 20) return 0;
				const linear = Math.max(0.08, 1 - Math.max(0, ear.dist - 1.8) / 18.2);
				return ear.occluded ? linear * 0.34 : linear;
			},
			onBargeIn: () => {
				if (meetingRef.current?.active) {
					engine.setMeetingSpeaker(null, true);
					setMeeting((cur) => (cur ? { ...cur, interruptedByOperator: true, speakingAgentId: null } : null));
					flashToast("Speak now");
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
				if (cmd.kind === "call-leads-meeting") {
					callLeadsMeeting();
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
					if (t) handleApproveAgent(t, cmd.kind === "approve");
					return;
				}
				// Active Conference Room Meeting receives spoken input only when within earshot of the boardroom
				if (meetingRef.current?.active) {
					const cf = engine.getFloorLayout()?.conferenceRoom;
					const nearConf = cf
						? Math.hypot(engine.player.pos.x - cf.center.x, engine.player.pos.z - cf.center.z) <= 10
						: true;
					if (!nearConf) {
						flashToast("Walk to the conference room to speak");
						return;
					}
					void bridgeRef.current?.sendMeetingSpeech(text, true).catch((err) => {
						flashToast(`Speech failed: ${err instanceof Error ? err.message : String(err)}`);
					});
					return;
				}
				if (cmd.kind === "addressed") {
					const a = agentsRef.current.find((it) => it.name.toLowerCase().includes(cmd.name.toLowerCase()));
					if (a) {
						const ear = engine.getAgentEarshot(a.id);
						if (inspectAgentIdRef.current !== a.id && (ear.dist > 10 || ear.occluded)) {
							flashToast(`${a.name} cannot hear you from ${Math.round(ear.dist)} m. Walk closer or use the intercom (C)`);
							return;
						}
						handleTalkOrFire(a.id, cmd.body);
						return;
					}
				}
				// Smart directional audience: direct addressee + nearby overhearers turn to look!
				const audience = resolveVoiceAudience();
				if (!audience.direct) {
					flashToast("Nobody can hear you. Look at an agent or use the intercom (C)");
					return;
				}
				for (const oh of audience.overhearers) {
					engine.engageAgent(oh.id, 6);
				}
				handleTalkOrFire(audience.direct.id, text);
			},
			onSpeakingChange: (aid, sub) => {
				setSpeakingAgentId(aid);
				setSpeakingSubtitle(sub);
				if (!aid) {
					engine.setCoffeeSpeaker(null);
					engine.setHuddleSpeaker(null);
				}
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
				engine.updateAgents(snap.agents, snap.bossFolders, snap.handoffs, snap.projectMedia);
				if (snap.conferenceScreens) {
					engine.setConferenceScreens(snap.conferenceScreens);
				}
				if (snap.peers) {
					setPeers(snap.peers.filter((p) => p.peerId !== bridgeRef.current?.peerId));
					engine.updateHumanPeers(snap.peers, bridgeRef.current?.peerId ?? null);
				}
				for (const a of snap.agents) {
					const isAlert = a.status === "needs-you" || a.needsYou !== null;
					if (isAlert && !seenAlertsRef.current.has(a.id)) {
						seenAlertsRef.current.add(a.id);
						const ear = engine.getAgentEarshot(a.id);
						if (ear.pos && ear.dist <= 14) {
							engine.audio.playAlertChime(ear.pos, true);
						}
						const callout = a.needsYou?.reason === "approval"
							? pickLine(a.id, ["Hey, have you got a second? I need you to sign off on something.", "Sorry to bother you. Could you approve this for me?", "I can't go on without your okay. Whenever you're ready."])
							: pickLine(a.id, ["Hey, quick question for you.", "Have you got a minute? I'm a little stuck.", "Oh, good, you're here. Can I ask you something?"]);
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
			onConferenceScreenUpdate: (content) => {
				engine.upsertConferenceScreen(content);
			},
			onPeersUpdate: (nextPeers) => {
				setPeers(nextPeers);
				engine.updateHumanPeers(nextPeers, bridgeRef.current?.peerId ?? null);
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
		void Promise.all([engine.loadAssets(), bridge.start()]).catch((err) => {
			console.error("[office] startup failed:", err);
			if (!cancelled) {
				setLoading(false);
				flashToast("Could not finish loading the floor");
			}
		});

		const presenceTimer = window.setInterval(() => {
			if (cancelled) return;
			const p = engine.getLocalPresence();
			bridge.publishPresence({
				...p,
				speaking: Boolean(voice.isListening),
			});
		}, 120);

		window.__PULSAR_OFFICE_DEBUG__ = {
			setCamera: (pos, lookAt) => {
				const THREE_POS = engine.camera.position.clone().set(pos[0], pos[1], pos[2]);
				const THREE_LOOK = engine.camera.position.clone().set(lookAt[0], lookAt[1], lookAt[2]);
				engine.player.setExactCamera(THREE_POS, THREE_LOOK);
			},
			teleportLobby: () => engine.teleportToLobby(),
			teleportBoss: () => engine.teleportToBossOffice(),
			teleportWeaponsRoom: () => engine.teleportToWeaponsRoom(),
			teleportConference: (roomIndex = 0) => engine.teleportToConferenceRoom(roomIndex),
			teleportCoffee: () => engine.teleportToCoffeeRoom(),
			teleportRoom: (id) => engine.teleportToRoom(id),
			teleportAgent: (id) => engine.teleportToAgent(id),
			getLayout: () => engine.getFloorLayout(),
			getStats: () => engine.getStats(),
			benchmarkGi: () => engine.benchmarkGi(),
			togglePower: () => engine.togglePower(),
			setLook: (exposure: number, contrast: number) => engine.setLook(exposure, contrast),
			giBusy: () => engine.giBusy,
			setDisabled: (bits: number) => engine.setDisabled(bits),
			getAgentPositions: () => engine.getAgentPositions(),
			equipWeapon: (kind) => {
				engine.equipWeapon(kind);
				syncWeapons();
				setWeaponAmmo(engine.getWeaponAmmo());
			},
			attack: (heavy = false) => {
				const ok = engine.useWeapon((ev) => {
					setHitmarkerKind(ev.ko ? "ko" : ev.knockedDown || ev.headshot || ev.heavy ? "heavy" : "hit");
					setHitmarker(true);
					window.setTimeout(() => setHitmarker(false), ev.heavy ? 220 : 180);
					const target = agentsRef.current.find((a) => a.id === ev.agentId);
					if (ev.ko && target) {
						document.exitPointerLock?.();
						setConfirmTerminate(target);
					} else if (ev.knockedDown && target) {
						const verb = ev.weapon === "gun" ? "Shot" : ev.weapon === "saw" ? "Slashed" : ev.heavy ? "Crushed" : "Whomped";
						flashToast(`${verb} ${target.name}${ev.hitZone ? ` in the ${HIT_PLACE[ev.hitZone]}` : ""}. ${ev.hp} HP left`);
					}
				}, heavy);
				setWeaponAmmo(engine.getWeaponAmmo());
				return ok;
			},
			reload: () => {
				const ok = engine.reloadWeapon();
				setWeaponAmmo(engine.getWeaponAmmo());
				return ok;
			},
			getAmmo: () => engine.getWeaponAmmo(),
			openMap: (o) => setMapOpen(o),
			openInspector: (aid) => setInspectAgentId(aid),
			openManagerWebUi: (o) => {
				if (o) openManagerConsole();
				else closeManagerConsole();
			},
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
			injectAgents: (next, snapSeated = false) => {
				bridge.dispose();
				setAgents(next);
				engine.updateAgents(next, undefined, undefined, undefined, snapSeated);
			},
			setConferenceScreen: (content) => {
				engine.upsertConferenceScreen(content);
				void bridge.setConferenceScreen(content);
			},
			getVolume: () => engine.audio.getVolume(),
			getPeers: () => peersRef.current,
		};

		return () => {
			cancelled = true;
			window.clearInterval(presenceTimer);
			delete window.__PULSAR_OFFICE_DEBUG__;
			clearPendingSever();
			bridge.dispose();
			voice.dispose();
			engine.dispose();
		};
	}, []);

	useEffect(() => {
		if (!weaponAmmo.reloading) return;
		const id = window.setInterval(() => {
			const next = engineRef.current?.getWeaponAmmo();
			if (next) setWeaponAmmo(next);
		}, 120);
		return () => window.clearInterval(id);
	}, [weaponAmmo.reloading]);

	// Keyboard shortcuts
	useEffect(() => {
		const handleCombatHit = (ev: {
			agentId: string;
			weapon: WeaponKind;
			hp: number;
			knockedDown: boolean;
			headshot: boolean;
			hitZone?: keyof typeof HIT_PLACE;
			ko: boolean;
			heavy?: boolean;
		}) => {
			const engine = engineRef.current;
			setHitmarkerKind(ev.ko ? "ko" : ev.knockedDown || ev.headshot || ev.heavy ? "heavy" : "hit");
			setHitmarker(true);
			window.setTimeout(() => setHitmarker(false), ev.heavy ? 220 : 180);
			const target = agentsRef.current.find((a) => a.id === ev.agentId);
			if (ev.ko && target) {
				document.exitPointerLock?.();
				setConfirmTerminate(target);
				flashToast(`${target.name} is down`);
				return;
			}
			if (ev.knockedDown && target) {
				const verb = ev.weapon === "gun" ? "Shot" : ev.weapon === "saw" ? "Slashed" : ev.heavy ? "Crushed" : "Whomped";
				flashToast(`${verb} ${target.name}${ev.hitZone ? ` in the ${HIT_PLACE[ev.hitZone]}` : ""}. ${ev.hp} HP left`);
			}
			if (target && autoSpeakRef.current && engine && !engine.audio.isMuted) {
				const quips = ev.knockedDown
					? ["What is wrong with you?", "Okay. Okay, I'm staying down.", "I am so telling somebody about this."]
					: ["Hey! What was that for?", "Stop it! That really hurts.", "Are you serious right now?"];
				speakAgentText(ev.agentId, quips[Math.floor(Math.random() * quips.length)]!, true, "direct");
			}
		};

		const triggerWeaponAttack = () => {
			const engine = engineRef.current;
			if (!engine) return;
			engine.useWeapon(handleCombatHit);
			setWeaponAmmo(engine.getWeaponAmmo());
		};

		const onMouseDown = (e: MouseEvent) => {
			if (modalOpen || overviewActive) return;
			if (e.button === 2 && engineRef.current?.getWeaponState().equipped) {
				e.preventDefault();
				engineRef.current.setWeaponAiming(true);
				return;
			}
			if (e.button !== 0) return;
			const target = e.target as HTMLElement | null;
			const onCanvas = target?.tagName === "CANVAS";
			const eq = engineRef.current?.getWeaponState().equipped;
			if ((document.pointerLockElement || onCanvas) && eq) {
				if (eq === "bat") {
					engineRef.current?.startBatCharge();
				} else {
					triggerWeaponAttack();
				}
			}
		};

		const onMouseUp = (e: MouseEvent) => {
			if (e.button === 2) {
				engineRef.current?.setWeaponAiming(false);
				return;
			}
			if (e.button === 0 && engineRef.current?.isBatCharging()) {
				engineRef.current.releaseBatCharge(handleCombatHit);
				setWeaponAmmo(engineRef.current.getWeaponAmmo());
			}
		};

		const onContextMenu = (e: MouseEvent) => {
			if (!modalOpen && !overviewActive && engineRef.current?.getWeaponState().equipped) {
				e.preventDefault();
			}
		};

		const onWheel = (e: WheelEvent) => {
			if (modalOpen || overviewActive) return;
			const st = engineRef.current?.getWeaponState();
			if (!st || st.inventory.length === 0) return;
			const cycle: Array<WeaponKind | null> = [null, ...st.inventory];
			const curIdx = Math.max(0, cycle.indexOf(st.equipped));
			const delta = e.deltaY > 0 ? 1 : -1;
			const next = cycle[(curIdx + delta + cycle.length) % cycle.length]!;
			engineRef.current?.equipWeapon(next);
			syncWeapons();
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
				if (confirmTerminate) {
					engineRef.current?.reviveAgent(confirmTerminate.id);
					setConfirmTerminate(null);
					return;
				}
				setInspectAgentId(null);
				setHireTarget(null);
				setMapOpen(false);
				setIntercomOpen(false);
				setManagerWebUiOpen(false);
				setQuickJumpOpen(false);
				setProveModal(null);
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

			if (e.code === "KeyR") {
				if (engineRef.current?.reloadWeapon()) {
					setWeaponAmmo(engineRef.current.getWeaponAmmo());
				}
				return;
			}
			if (e.code === "KeyL") {
				e.preventDefault();
				callLeadsMeeting();
				return;
			}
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
			if (e.code === "KeyB") {
				e.preventDefault();
				cutPower();
				return;
			}
			if (e.code === "KeyU") {
				e.preventDefault();
				setCinemaMode((v) => !v);
				return;
			}
			if (e.code === "KeyM") {
				e.preventDefault();
				const layout = engineRef.current?.getFloorLayout();
				const curRoom = roomIdRef.current ? layout?.rooms.find((r) => r.id === roomIdRef.current) : undefined;
				if (curRoom) {
					callRoomMeeting(curRoom.id);
				} else {
					const withAgents = layout?.rooms.filter((r) => r.agentCount > 0) ?? [];
					if (withAgents.length > 1) callLeadsMeeting();
					else if (withAgents.length === 1) callRoomMeeting(withAgents[0]!.id);
					else flashToast("No agents available to meet");
				}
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
			if ((e.code === "KeyF" || e.code === "KeyE") && focusRef.current.kind === "manager-pc") {
				e.preventDefault();
				engineRef.current?.triggerInteractGesture();
				openManagerConsole();
				return;
			}
			if (e.code === "KeyF" && (focusRef.current.kind === "agent" || focusRef.current.kind === "folder") && focusRef.current.agentId) {
				e.preventDefault();
				engineRef.current?.triggerInteractGesture();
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
					setInspectSource("desk");
					engineRef.current?.audio.playCrtClick("open");
				} else {
					setInspectSource("boss-folder");
					engineRef.current?.audio.playPaperRustle();
				}
				setInspectAgentId(focusRef.current.agentId);
				return;
			}
			if (e.code === "KeyE" && focusRef.current.kind === "weapon-pickup" && focusRef.current.weaponKind) {
				e.preventDefault();
				engineRef.current?.pickupWeapon(focusRef.current.weaponKind);
				syncWeapons();
				flashToast(`Picked up: ${WEAPON_NAMES[focusRef.current.weaponKind]}`);
				return;
			}
			if (e.code === "KeyE" && focusRef.current.kind === "breaker") {
				e.preventDefault();
				togglePower();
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
		window.addEventListener("mouseup", onMouseUp);
		window.addEventListener("contextmenu", onContextMenu);
		window.addEventListener("wheel", onWheel, { passive: true });
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("mousedown", onMouseDown);
			window.removeEventListener("mouseup", onMouseUp);
			window.removeEventListener("contextmenu", onContextMenu);
			window.removeEventListener("wheel", onWheel);
		};
	}, [callLeadsMeeting, callRoomMeeting, closeManagerConsole, confirmTerminate, flashToast, jumpToNextAlert, mapOpen, modalOpen, openManagerConsole, overviewActive, scheduleUndoableSever, speakAgentText, syncWeapons, toggleOverview]);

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

	const voiceAudience = resolveVoiceAudience();
	const voiceTargetLabel = meeting?.active
		? `To the room: ${meeting.projectName}`
		: voiceAudience.direct
			? `To ${voiceAudience.direct.label}${voiceAudience.overhearers.length > 0 ? `, ${voiceAudience.overhearers.length} nearby` : ""}`
			: "Look at an agent to speak";

	const handleToggleMute = () => {
		const next = !muted;
		setMuted(next);
		engineRef.current?.audio.setMuted(next);
		if (next) voiceRef.current?.stopSpeaking();
	};

	const handleVolumeChange = (nextVol: number) => {
		engineRef.current?.audio.unlock();
		setVolume(nextVol);
		engineRef.current?.audio.setVolume(nextVol);
		if (nextVol > 0.01 && muted) {
			setMuted(false);
			engineRef.current?.audio.setMuted(false);
		}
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
					<div className="office-loading-mark" aria-hidden />
					<h1>Operations Floor</h1>
					<div
						className="office-loading-bar"
						role="progressbar"
						aria-label="Loading"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={Math.round(loadPct)}
					>
						<div className="office-loading-fill" style={{ transform: `scaleX(${Math.min(1, loadPct / 100)})` }} />
						<div className="office-loading-ticks" aria-hidden />
					</div>
					<div className="office-loading-meta">
						<span>{loadLabel}</span>
						<span className="office-loading-pct">{Math.round(loadPct)}%</span>
					</div>
					<div className="office-loading-detail">{loadDetail}</div>
				</div>
			)}

			{!loading && (
				<HudOverlay
					hud={hud}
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
					volume={volume}
					onVolumeChange={handleVolumeChange}
					cinemaMode={cinemaMode}
					onToggleCinemaMode={() => {
						setCinemaMode((v) => !v);
						if (!cinemaMode && !hud.touch) flashToast("Interface hidden. Press U to bring it back");
					}}
					humanPeerCount={peers.length}
					autoSpeakReplies={autoSpeakReplies}
					ttsLabel={
						neuralTts.state === "ready"
							? `neural voice, ${neuralTts.backend === "webgpu" ? "GPU" : "CPU"}`
							: neuralTts.state === "loading" && typeof neuralTts.pct === "number" && neuralTts.pct > 0
								? `neural voice ${neuralTts.pct}% loaded`
								: "system voice"
					}
					listening={listening}
					interimTranscript={interimTranscript}
					speakingAgentName={
						speakingAgent?.name ??
						(speakingAgentId ? speakerDisplayNamesRef.current.get(speakingAgentId) ?? null : null)
					}
					speakingSubtitle={speakingSubtitle}
					equippedWeapon={equippedWeapon}
					weaponInventory={weaponInventory}
					weaponAmmo={weaponAmmo}
					hitmarker={hitmarker}
					hitmarkerKind={hitmarkerKind}
					statusToast={statusToast}
					statusToastKind={statusToastKind}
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
					onOpenManagerWebUi={openManagerConsole}
					onCallRoomMeeting={callRoomMeeting}
					onCallLeadsMeeting={callLeadsMeeting}
					onApproveAgent={handleApproveAgent}
					humanVerified={humanVerified}
					onOpenVerify={() =>
						setProveModal({
							reason: "Confirm your identity with your device passkey to authorize real approvals and stop agents.",
							onSuccess: () => {
								setProveModal(null);
								flashToast("Your identity is verified");
							},
						})
					}
					onThrowBreaker={togglePower}
					onPickupWeapon={(kind) => {
						engineRef.current?.pickupWeapon(kind);
						syncWeapons();
						flashToast(`Picked up: ${WEAPON_NAMES[kind]}`);
					}}
					onEquipWeapon={(kind) => {
						engineRef.current?.equipWeapon(kind);
						syncWeapons();
					}}
					onInspectAgent={(a) => {
						setInspectSource(focus.kind === "folder" ? "boss-folder" : "desk");
						setInspectAgentId(a.id);
					}}
					onHireAtDesk={(deskKey, roomId) => setHireTarget({ deskKey, roomId })}
					onKillAgent={handleKill}
					onTeleportToAgent={(id) => jumpTo((e) => e.teleportToAgent(id))}
					onTouchMove={(x, y) => engineRef.current?.player.setTouchMove(x, y)}
					rooms={layout?.rooms ?? []}
				/>
			)}

			<Suspense fallback={null}>
				{meeting?.active && !overviewActive && (
					<ConferenceOverlay
					meeting={meeting}
					quiet={!hud.controls}
					hidden={cinemaMode && !hud.legend}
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
						void bridgeRef.current?.sendMeetingSpeech(text, true).catch((err) => {
							flashToast(`Speech failed: ${err instanceof Error ? err.message : String(err)}`);
						});
					}}
					onUpdateBoard={(content) => {
						engineRef.current?.upsertConferenceScreen(content);
						void bridgeRef.current?.setConferenceScreen(content);
						flashToast("Conference board updated");
					}}
					onNextSpeaker={() => void bridgeRef.current?.advanceDemoMeeting()}
					onAdjourn={adjournMeeting}
				/>
			)}

			{inspectedAgent && (
				<ScreenInspector
					agent={inspectedAgent}
					lines={transcriptsRef.current.get(inspectedAgent.id) ?? []}
					source={inspectSource}
					onClose={() => {
						engineRef.current?.audio.playCrtClick("close");
						setInspectAgentId(null);
						engineRef.current?.player.exitLean();
					}}
					onSend={(text) => handleTalkOrFire(inspectedAgent.id, text)}
					onApprove={(ok) => handleApproveAgent(inspectedAgent.id, ok)}
					onKill={() => handleKill(inspectedAgent)}
					onVoiceTalk={handleToggleVoice}
				/>
			)}

			{hireTarget && (
				<HireModal
					deskKey={hireTarget.deskKey}
					defaultCwd={hireRoom?.cwd ?? ""}
					roomName={hireRoom?.displayName ?? "GENERAL"}
					onClose={() => setHireTarget(null)}
					onHire={handleHire}
				/>
			)}

			{mapOpen && layout && (
				<FloorplanMap
					layout={layout}
					agents={agents}
					handoffs={handoffs}
					peers={peers}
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
					onTeleportConference={(roomIndex = 0) => {
						jumpTo((e) => e.teleportToConferenceRoom(roomIndex));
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
					onCallLeadsMeeting={callLeadsMeeting}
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
						if (where === "webui") openManagerConsole();
	else if (where === "overview") toggleOverview();
						else if (where === "breaker") cutPower();
						else if (where === "map") setMapOpen(true);
						else if (where === "intercom") setIntercomOpen(true);
						else if (where === "controls") hud.toggleLegend();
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
					onCallLeadsMeeting={callLeadsMeeting}
					onOpenFolder={(aid) => {
						setInspectSource("boss-folder");
						setInspectAgentId(aid);
					}}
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
					onInspectAgent={(id) => {
						setInspectSource("desk");
						setInspectAgentId(id);
					}}
					onKillAgent={handleKill}
					onClose={closeManagerConsole}
				/>
			)}

				{proveModal && (
					<ProveHumanModal
						reason={proveModal.reason}
						verified={humanVerified}
						onSuccess={() => {
							if (proveModal.onSuccess) proveModal.onSuccess();
							else setProveModal(null);
						}}
						onClose={() => setProveModal(null)}
					/>
				)}
			</Suspense>

			{confirmTerminate && (
				<div
					className="modal-backdrop"
					onClick={() => {
						engineRef.current?.reviveAgent(confirmTerminate.id);
						setConfirmTerminate(null);
					}}
				>
					<div className="lumon-panel" style={{ width: "min(440px, 92vw)" }} onClick={(e) => e.stopPropagation()}>
						<div className="lumon-panel-head">
							<span className="lumon-panel-title" style={{ color: "var(--hud-ink)" }}>
								Terminate {confirmTerminate.name}?
							</span>
						</div>
						<div className="lumon-panel-body" style={{ gap: 14 }}>
							<div style={{ fontSize: 13, lineHeight: 1.5, opacity: 0.9 }}>
								<strong>{confirmTerminate.name}</strong> ({confirmTerminate.project}) is knocked out.
								Nothing has changed on their live session yet. Terminate them for real, or let them walk it off?
							</div>
							<div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
								<button
									type="button"
									className="lumon-btn is-ghost"
									onClick={() => {
										engineRef.current?.reviveAgent(confirmTerminate.id);
										setConfirmTerminate(null);
										flashToast(`${confirmTerminate.name} is walking it off`);
									}}
								>
									Let them walk it off
								</button>
								<button
									type="button"
									className="lumon-btn"
									style={{ background: "#b3261e", borderColor: "#b3261e", color: "#fff" }}
									onClick={() => {
										const target = confirmTerminate;
										setConfirmTerminate(null);
										executeKillNow(target);
									}}
								>
									Terminate
								</button>
							</div>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
