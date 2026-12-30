import {
	AlertTriangle,
	Check,
	Eye,
	Map as MapIcon,
	Mic,
	MicOff,
	Monitor,
	Radio,
	Search,
	ShieldCheck,
	Users,
	Volume2,
	VolumeX,
	X,
} from "lucide-react";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import { WEAPON_LABELS, type WeaponKind } from "../../../src/shared/firing.ts";
import type { RoomSpec } from "../engine/FloorLayout.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";

interface HudOverlayProps {
	mode: "live" | "demo";
	currentRoomLabel: string;
	currentRoomId: string | null;
	currentRoomHasAlert: boolean;
	overviewActive: boolean;
	focusTarget: FocusTarget;
	focusedAgent: OfficeAgent | null;
	alertAgents: OfficeAgent[];
	voiceTargetLabel: string;
	muted: boolean;
	volume: number;
	onVolumeChange: (vol: number) => void;
	cinemaMode: boolean;
	onToggleCinemaMode: () => void;
	humanPeerCount: number;
	autoSpeakReplies: boolean;
	ttsLabel: string;
	listening: boolean;
	interimTranscript: string;
	speakingAgentName: string | null;
	speakingSubtitle: string;
	pointerLocked: boolean;
	equippedWeapon: WeaponKind | null;
	weaponInventory: WeaponKind[];
	weaponAmmo: { ammo: number; magSize: number; reloading: boolean };
	hitmarker: boolean;
	hitmarkerKind: "hit" | "heavy" | "ko";
	statusToast: string | null;
	statusToastKind?: "info" | "success" | "alert";
	pendingSever: { agent: OfficeAgent; secondsLeft: number } | null;
	onUndoSever: () => void;
	onConfirmSeverNow: () => void;
	onToggleMute: () => void;
	onToggleAutoSpeak: () => void;
	onToggleVoice: () => void;
	onToggleOverview: () => void;
	onOpenQuickJump: () => void;
	onOpenMap: () => void;
	onOpenIntercom: () => void;
	onOpenManagerWebUi: () => void;
	onCallRoomMeeting: (roomId: string) => void;
	onCallLeadsMeeting: () => void;
	onApproveAgent: (agentId: string, approved: boolean) => void;
	humanVerified: boolean;
	onOpenVerify: () => void;
	onPickupWeapon: (kind: WeaponKind) => void;
	onEquipWeapon: (kind: WeaponKind | null) => void;
	onInspectAgent: (agent: OfficeAgent) => void;
	onHireAtDesk: (deskKey: string, roomId: string) => void;
	onKillAgent: (agent: OfficeAgent) => void;
	onTeleportToAgent: (agentId: string) => void;
	onTouchMove: (x: number, y: number) => void;
	rooms: RoomSpec[];
}

export function HudOverlay(props: HudOverlayProps) {
	const {
		mode,
		currentRoomLabel,
		currentRoomId,
		currentRoomHasAlert,
		overviewActive,
		focusTarget,
		focusedAgent,
		alertAgents,
		voiceTargetLabel,
		muted,
		volume,
		cinemaMode,
		humanPeerCount,
		autoSpeakReplies,
		ttsLabel,
		listening,
		interimTranscript,
		speakingAgentName,
		speakingSubtitle,
		pointerLocked,
		equippedWeapon,
		weaponInventory,
		hitmarker,
		hitmarkerKind,
		statusToast,
		statusToastKind = "info",
		pendingSever,
	} = props;

	const focusedAlert = focusedAgent
		? focusedAgent.status === "needs-you" || focusedAgent.needsYou !== null
		: false;

	return (
		<div className={`hud-layer ${cinemaMode ? "is-cinema" : ""} ${pointerLocked ? "is-locked" : ""}`}>
			{/* Center reticle (hidden in overview cutaway mode or cinema mode) */}
			{!overviewActive && !cinemaMode && (
				<div
					data-target={focusTarget.kind}
					className={`hud-reticle ${focusTarget.kind !== "none" ? "is-active" : ""} ${focusedAlert ? "is-alert" : ""} ${equippedWeapon ? "is-weapon" : ""}`}
				/>
			)}
			{!overviewActive && !cinemaMode && hitmarker && (
				<div className={`hud-hitmarker is-${hitmarkerKind}`} />
			)}

			{/* Current location badge + quick meeting trigger when inside a project wing */}
			<div className={`hud-top-left ${currentRoomHasAlert ? "has-alert" : ""}`}>
				<span className={`hud-dot ${currentRoomHasAlert ? "is-alert" : ""}`} />
				<span>{currentRoomLabel}</span>
				{mode === "demo" && <span className="hud-mode-pill">DEMO</span>}
				{humanPeerCount > 0 && (
					<span className="hud-mode-pill is-peer">
						{humanPeerCount + 1} HUMANS
					</span>
				)}
				{!overviewActive && (
					<span style={{ opacity: 0.65 }}>
						{pointerLocked ? "ESC UNLOCK" : "CLICK TO LOOK · WASD WALK"}
					</span>
				)}
				{currentRoomId && (
					<button
						type="button"
						className="hud-mini-btn"
						onClick={() => props.onCallRoomMeeting(currentRoomId)}
						title="Call all agents in this wing into the Conference Room [M]"
					>
						<Users size={11} />
						<span>MEETING [M]</span>
					</button>
				)}
				{props.rooms.length >= 2 && !overviewActive && (
					<button
						type="button"
						className="hud-mini-btn"
						onClick={props.onCallLeadsMeeting}
						title="Call 1 lead from each project into the Main Boardroom [L]"
					>
						<Users size={11} />
						<span>LEADS [L]</span>
					</button>
				)}
			</div>

			{/* Top-right compact global controls (always accessible from anywhere!) */}
			<div className="hud-top-right">
				<button
					type="button"
					className="hud-icon-btn"
					onClick={props.onOpenQuickJump}
					title="Command Palette [Cmd/Ctrl+K]"
				>
					<Search size={14} />
					<span>⌘K</span>
				</button>
				<button
					type="button"
					className="hud-icon-btn"
					onClick={props.onOpenManagerWebUi}
					title="Open Embedded Web Console"
				>
					<Monitor size={14} />
					<span>WEB UI</span>
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${overviewActive ? "is-active" : ""}`}
					onClick={props.onToggleOverview}
					title="Cutaway Floor Overview [O]"
				>
					<Eye size={14} />
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${props.humanVerified ? "is-active" : ""}`}
					onClick={props.onOpenVerify}
					title={props.humanVerified ? "Verified human session active" : "Verify identity with passkey for real approvals"}
				>
					<ShieldCheck size={14} color={props.humanVerified ? "#5ef2c2" : "#ffbe5c"} />
					<span>{props.humanVerified ? "VERIFIED" : "VERIFY"}</span>
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${listening ? "is-active" : ""}`}
					onClick={props.onToggleVoice}
					title="Toggle continuous open mic (look at an agent to speak)"
				>
					{listening ? <Mic size={14} /> : <MicOff size={14} />}
					<span>{listening ? "MIC LIVE" : "MIC OFF"}</span>
				</button>
				<button
					type="button"
					className="hud-icon-btn"
					onClick={props.onOpenIntercom}
					title="Broadcast Intercom & Tube Log [C]"
				>
					<Radio size={14} />
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${alertAgents.length > 0 ? "is-alert" : ""}`}
					onClick={props.onOpenMap}
					title={alertAgents.length > 0 ? `${alertAgents.length} active alert(s) · Open Floorplan [Tab]` : "Tactical Floorplan [Tab]"}
				>
					{alertAgents.length > 0 ? <AlertTriangle size={14} /> : <MapIcon size={14} />}
					<span>{alertAgents.length > 0 ? `${alertAgents.length}` : "MAP"}</span>
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${autoSpeakReplies ? "is-active" : ""}`}
					onClick={props.onToggleAutoSpeak}
					title={autoSpeakReplies ? `Neural TTS: ${ttsLabel} (click to toggle auto-read)` : "Auto-read live agent replies OFF"}
				>
					<span>{ttsLabel}</span>
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${cinemaMode ? "is-active" : ""}`}
					onClick={props.onToggleCinemaMode}
					title="Toggle Clean Cinema Mode [U]"
				>
					<span>{cinemaMode ? "HUD" : "UI"}</span>
				</button>
				<div className="hud-vol-wrap" title={`Audio Volume: ${Math.round(volume * 100)}%`}>
					<button
						type="button"
						className="hud-icon-btn"
						style={{ border: 0, background: "transparent", height: 34, minWidth: 32, padding: "0 6px" }}
						onClick={props.onToggleMute}
						title={muted ? "Unmute Audio" : "Mute Audio"}
					>
						{muted || volume <= 0.01 ? <VolumeX size={14} /> : <Volume2 size={14} />}
					</button>
					<input
						type="range"
						className="hud-vol-slider"
						min={0}
						max={1}
						step={0.05}
						value={muted ? 0 : volume}
						aria-label="Master Volume"
						onChange={(e) => props.onVolumeChange(Number(e.target.value))}
					/>
				</div>
			</div>

			{/* Scrollable Alert Triage Rail with inline APPROVE / DENY / JUMP */}
			{alertAgents.length > 0 && (
				<div className="hud-alerts-rail">
					<div className="hud-alerts-header">
						{alertAgents.length} ACTIVE BLOCKER{alertAgents.length === 1 ? "" : "S"} · [G] NEXT
					</div>
					{alertAgents.slice(0, 4).map((a) => (
						<div
							key={a.id}
							className="hud-alert-toast"
							style={{ cursor: "pointer" }}
							onClick={() => props.onTeleportToAgent(a.id)}
							title={`Jump to ${a.name}`}
						>
							<div className="hud-alert-main">
								<strong>! {a.project.toUpperCase()}</strong> · {a.name}
								<span style={{ opacity: 0.65, marginLeft: 6, fontSize: 9 }}>JUMP →</span>
								<div style={{ opacity: 0.88, marginTop: 2 }}>
									{a.needsYou?.detail ?? "Needs manager attention"}
								</div>
							</div>
							<div className="hud-alert-actions" onClick={(e) => e.stopPropagation()}>
								<button
									type="button"
									className="hud-key-btn is-approve"
									onClick={() => props.onApproveAgent(a.id, true)}
								>
									<Check size={10} style={{ verticalAlign: -1, marginRight: 2 }} />
									APPROVE
								</button>
								<button
									type="button"
									className="hud-key-btn is-danger"
									onClick={() => props.onApproveAgent(a.id, false)}
								>
									DENY
								</button>
							</div>
						</div>
					))}
					{alertAgents.length > 4 && (
						<button
							type="button"
							className="hud-alert-toast"
							style={{ cursor: "pointer", textAlign: "center", fontSize: 10, letterSpacing: "0.08em", padding: "6px 10px" }}
							onClick={() => props.onTeleportToAgent(alertAgents[4]!.id)}
							title={`Jump to ${alertAgents[4]!.name}`}
						>
							+{alertAgents.length - 4} MORE BLOCKER{alertAgents.length - 4 === 1 ? "" : "S"} · [G] NEXT
						</button>
					)}
				</div>
			)}

			{/* Contextual interaction prompt */}
			{focusTarget.kind === "agent" && focusedAgent && !overviewActive && (
				<div className="hud-prompt">
					<div className={`hud-prompt-card ${focusedAlert ? "is-alert" : ""}`}>
						<div className="hud-prompt-title">
							{focusedAgent.name.toUpperCase()} · {focusedAgent.harness.toUpperCase()}
							{focusedAlert ? " · NEEDS YOU" : ""}
						</div>
						<div className="hud-prompt-sub">
							{focusedAgent.needsYou?.detail ??
								focusedAgent.activity ??
								focusedAgent.status}
						</div>
						<div className="hud-keys">
							<button type="button" className="hud-key-btn" onClick={props.onToggleVoice}>
								{listening ? "MIC LIVE · SPEAK" : "TURN MIC ON"}
							</button>
							<button type="button" className="hud-key-btn" onClick={() => props.onInspectAgent(focusedAgent)}>
								[F] INSPECT CRT
							</button>
							{focusedAlert && (
								<button type="button" className="hud-key-btn is-approve" onClick={() => props.onApproveAgent(focusedAgent.id, true)}>
									APPROVE
								</button>
							)}
							<button type="button" className="hud-key-btn is-danger" onClick={() => props.onKillAgent(focusedAgent)}>
								<X size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
								[X] TERMINATE
							</button>
						</div>
					</div>
				</div>
			)}

			{focusTarget.kind === "folder" && focusedAgent && !overviewActive && (
				<div className="hud-prompt">
					<div className="hud-prompt-card">
						<div className="hud-prompt-title">
							WORK REPORT · {focusedAgent.name.toUpperCase()}
						</div>
						<div className="hud-prompt-sub">
							{focusedAgent.workBoard?.summary ?? focusedAgent.activity ?? "Completed deliverable"}
						</div>
						<div className="hud-keys">
							<button type="button" className="hud-key-btn" onClick={() => props.onInspectAgent(focusedAgent)}>
								[F] OPEN REPORT
							</button>
							<button type="button" className="hud-key-btn" onClick={props.onToggleVoice}>
								{listening ? "MIC LIVE · ASSIGN" : "TURN MIC ON"}
							</button>
						</div>
					</div>
				</div>
			)}

			{focusTarget.kind === "weapon-pickup" && focusTarget.weaponKind && !weaponInventory.includes(focusTarget.weaponKind) && !overviewActive && (
				<div className="hud-prompt">
					<div className="hud-prompt-card is-armory">
						<div className="hud-prompt-title">
							{WEAPON_LABELS[focusTarget.weaponKind]}
						</div>
						<div className="hud-prompt-sub">
							Security Armory equipment · Press [E] to pick up and equip
						</div>
						<div className="hud-keys">
							<button type="button" className="hud-key-btn is-danger" onClick={() => props.onPickupWeapon(focusTarget.weaponKind!)}>
								[E] EQUIP {focusTarget.weaponKind.toUpperCase()}
							</button>
						</div>
					</div>
				</div>
			)}

			{focusTarget.kind === "manager-pc" && !overviewActive && (
				<div className="hud-prompt">
					<div className="hud-prompt-card">
						<div className="hud-prompt-title">
							EXECUTIVE CHAIR · MANAGER CONSOLE
						</div>
						<div className="hud-prompt-sub">
							Sit at the walnut desk to open the full live web console
						</div>
						<div className="hud-keys">
							<button type="button" className="hud-key-btn" onClick={props.onOpenManagerWebUi}>
								[F / E] SIT &amp; OPEN CONSOLE
							</button>
						</div>
					</div>
				</div>
			)}

			{focusTarget.kind === "empty-desk" && focusTarget.deskKey && !overviewActive && (
				<div className="hud-prompt">
					<div className="hud-prompt-card">
						<div className="hud-prompt-title">EMPTY WORKSTATION</div>
						<div className="hud-prompt-sub">
							Desk {focusTarget.deskKey.toUpperCase()} ready for onboarding
						</div>
						<div className="hud-keys">
							<button type="button" className="hud-key-btn" onClick={() => props.onHireAtDesk(focusTarget.deskKey!, focusTarget.roomId ?? "")}>
								[E] SPAWN AGENT
							</button>
						</div>
					</div>
				</div>
			)}

			{/* Undoable Sever Confirmation Toast */}
			{pendingSever && (
				<div className="hud-sever-toast">
					<span>
						TERMINATING <strong>{pendingSever.agent.name.toUpperCase()}</strong> IN {pendingSever.secondsLeft}s
					</span>
					<button type="button" className="hud-key-btn is-approve" onClick={props.onUndoSever}>UNDO</button>
					<button type="button" className="hud-key-btn is-danger" onClick={props.onConfirmSeverNow}>NOW</button>
				</div>
			)}

			{/* Brief action toast */}
			{statusToast && !pendingSever && (
				<div className={`hud-status-toast is-${statusToastKind}`}>{statusToast}</div>
			)}

			{/* Explicit Voice Target Pill + Subtitles */}
			{(listening || interimTranscript || speakingSubtitle) && (
				<div className="hud-subtitle">
					{listening || interimTranscript ? (
						<>
							<strong>MIC → {voiceTargetLabel}</strong>
							{interimTranscript || "Listening..."}
						</>
					) : (
						<>
							<strong>{speakingAgentName ?? "AGENT"}</strong>
							{speakingSubtitle}
						</>
					)}
				</div>
			)}

			{/* Weapon quick-slot bar when carrying weapons */}
			{weaponInventory.length > 0 && !overviewActive && (
				<div className="hud-weapons-bar">
					{(["bat", "saw", "gun"] as WeaponKind[]).map((k, idx) => {
						if (!weaponInventory.includes(k)) return null;
						const active = equippedWeapon === k;
						return (
							<button
								key={k}
								type="button"
								className={`hud-weapon-slot ${active ? "is-active" : ""}`}
								onClick={() => props.onEquipWeapon(active ? null : k)}
							>
								[{idx + 1}] {k.toUpperCase()}
							</button>
						);
					})}
					{equippedWeapon === "gun" && (
						<div className="hud-weapon-slot is-active" style={{ cursor: "default", borderColor: props.weaponAmmo.reloading ? "#ffbe5c" : undefined }}>
							{props.weaponAmmo.reloading
								? "RELOADING..."
								: `${props.weaponAmmo.ammo} / ${props.weaponAmmo.magSize} · [R]`}
						</div>
					)}
					{equippedWeapon && (
						<button type="button" className="hud-weapon-slot" onClick={() => props.onEquipWeapon(null)}>
							[Q] HOLSTER
						</button>
					)}
				</div>
			)}

			{/* Minimal controls bar */}
			<div className="hud-hint-bar">
				WASD MOVE · SHIFT SPRINT · SPACE JUMP · [⌘K] JUMP · [G] ALERT · [O] OVERVIEW · [B] BREAKER · [U] CLEAN · [M] MEETING · [L] LEADS · [C] COMMS · [V] MIC · [F] CRT/PC · [TAB] MAP
			</div>

			{/* Touch D-pad */}
			<div className="hud-touch-pad">
				<div />
				<button type="button" onPointerDown={() => props.onTouchMove(0, 1)} onPointerUp={() => props.onTouchMove(0, 0)} onPointerCancel={() => props.onTouchMove(0, 0)}>▲</button>
				<div />
				<button type="button" onPointerDown={() => props.onTouchMove(-1, 0)} onPointerUp={() => props.onTouchMove(0, 0)} onPointerCancel={() => props.onTouchMove(0, 0)}>◄</button>
				<button type="button" onPointerDown={() => props.onTouchMove(0, -1)} onPointerUp={() => props.onTouchMove(0, 0)} onPointerCancel={() => props.onTouchMove(0, 0)}>▼</button>
				<button type="button" onPointerDown={() => props.onTouchMove(1, 0)} onPointerUp={() => props.onTouchMove(0, 0)} onPointerCancel={() => props.onTouchMove(0, 0)}>►</button>
			</div>
		</div>
	);
}
