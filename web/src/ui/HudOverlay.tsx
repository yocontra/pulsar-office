import { useEffect, useRef, useState } from "react";
import {
	AudioLines,
	Check,
	EyeOff,
	Layers,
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
	type LucideIcon,
} from "lucide-react";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { WeaponKind } from "../../../src/shared/firing.ts";
import type { RoomSpec } from "../engine/FloorLayout.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";
import { IntroLegend, Key, KeyLegend } from "./KeyLegend.tsx";
import type { HudMode } from "./useHudMode.ts";

interface HudOverlayProps {
	hud: HudMode;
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
	onThrowBreaker: () => void;
	onEquipWeapon: (kind: WeaponKind | null) => void;
	onInspectAgent: (agent: OfficeAgent) => void;
	onHireAtDesk: (deskKey: string, roomId: string) => void;
	onKillAgent: (agent: OfficeAgent) => void;
	onTeleportToAgent: (agentId: string) => void;
	onTouchMove: (x: number, y: number) => void;
	rooms: RoomSpec[];
}

export const WEAPON_NAMES: Record<WeaponKind, string> = { bat: "Walnut bat", saw: "Hand saw", gun: "Sidearm" };
const SLOTS: WeaponKind[] = ["bat", "saw", "gun"];
/** A new alert is spelled out for this long, then only the count stays while the player looks around. */
const ALERT_TEXT_MS = 7000;
/** How long the equipment slots stay up after a change while the player looks around. */
const SLOTS_MS = 2500;

const waitingFor = (a: OfficeAgent) =>
	a.needsYou?.reason === "approval" ? "needs approval" : "has a question";

function ToolButton(props: {
	icon: LucideIcon;
	label: string;
	title: string;
	onClick: () => void;
	pressed?: boolean;
}) {
	const Icon = props.icon;
	return (
		<button
			type="button"
			className="hud-tool"
			aria-label={props.label}
			aria-pressed={props.pressed}
			title={props.title}
			onClick={props.onClick}
		>
			<Icon size={15} strokeWidth={1.6} aria-hidden />
			<span>{props.label}</span>
		</button>
	);
}

interface PromptSpec {
	title: string;
	detail?: string;
	alert?: boolean;
	/** The first action is the one the short prompt shows. */
	actions: Array<{ key?: string; label: string; run: () => void; tone?: "approve" | "danger"; short?: boolean }>;
}

function promptFor(props: HudOverlayProps): PromptSpec | null {
	const { focusTarget: f, focusedAgent: a, listening } = props;
	const mic = { key: "V", label: listening ? "Microphone on" : "Speak", run: props.onToggleVoice };
	if (f.kind === "agent" && a) {
		const alert = a.status === "needs-you" || a.needsYou !== null;
		return {
			title: alert ? `${a.name} ${waitingFor(a)}` : a.name,
			detail: a.needsYou?.detail ?? a.activity ?? a.status,
			alert,
			actions: [
				{ key: "F", label: alert ? "Review" : "Open screen", run: () => props.onInspectAgent(a), short: true },
				{ ...mic, short: !alert },
				...(alert ? [{ label: "Approve", run: () => props.onApproveAgent(a.id, true), tone: "approve" as const }] : []),
				{ key: "X", label: "Terminate", run: () => props.onKillAgent(a), tone: "danger" as const },
			],
		};
	}
	if (f.kind === "folder" && a) {
		return {
			title: `Report from ${a.name}`,
			detail: a.workBoard?.summary ?? a.activity ?? "Completed work",
			actions: [{ key: "F", label: "Open report", run: () => props.onInspectAgent(a), short: true }, mic],
		};
	}
	if (f.kind === "weapon-pickup" && f.weaponKind && !props.weaponInventory.includes(f.weaponKind)) {
		const kind = f.weaponKind;
		return { title: WEAPON_NAMES[kind], actions: [{ key: "E", label: "Take", run: () => props.onPickupWeapon(kind), short: true }] };
	}
	if (f.kind === "breaker") return { title: "Main breaker", actions: [{ key: "E", label: "Throw the lever", run: props.onThrowBreaker, short: true }] };
	if (f.kind === "manager-pc") {
		return {
			title: "Manager's desk",
			detail: "Opens the live web console",
			actions: [{ key: "F", label: "Sit down", run: props.onOpenManagerWebUi, short: true }],
		};
	}
	if (f.kind === "empty-desk" && f.deskKey) {
		const deskKey = f.deskKey;
		return {
			title: "Empty desk",
			detail: `Desk ${deskKey.toUpperCase()}`,
			actions: [{ key: "E", label: "Hire an agent", run: () => props.onHireAtDesk(deskKey, f.roomId ?? ""), short: true }],
		};
	}
	return null;
}

function Alerts(props: HudOverlayProps) {
	const { alertAgents, hud } = props;
	const [open, setOpen] = useState(false);
	const [fresh, setFresh] = useState(true);
	const count = alertAgents.length;
	const first = alertAgents[0];
	useEffect(() => {
		if (count === 0) {
			setOpen(false);
			return;
		}
		setFresh(true);
		const t = window.setTimeout(() => setFresh(false), ALERT_TEXT_MS);
		return () => window.clearTimeout(t);
	}, [count]);
	if (!first) return null;
	const expanded = open && hud.controls;
	const text = count === 1 ? `${first.name} ${waitingFor(first)}` : `${count} people are waiting for you`;
	return (
		<div className="hud-alerts">
			<button
				type="button"
				className="hud-line hud-alert-line"
				aria-expanded={expanded}
				aria-controls="hud-alert-list"
				title={`${count} waiting. G goes to the next one`}
				onClick={() => setOpen((v) => !v)}
			>
				<span className="hud-alert-mark" aria-hidden>!</span>
				<span className="hud-ellipsis" role="status" aria-label={text}>{fresh || hud.controls ? text : count}</span>
				<Key>G</Key>
			</button>
			{expanded && (
				<ul id="hud-alert-list" className="hud-alert-list">
					{alertAgents.map((a) => (
						<li key={a.id}>
							<button type="button" className="hud-alert-main" onClick={() => props.onTeleportToAgent(a.id)} title={`Go to ${a.name}`}>
								<strong>{a.name}</strong>
								<span className="hud-muted"> {a.project}</span>
								<span className="hud-alert-detail">{a.needsYou?.detail ?? "Needs your attention"}</span>
							</button>
							<div className="hud-actions">
								<button type="button" className="hud-key-btn is-approve" aria-label={`Approve ${a.name}`} onClick={() => props.onApproveAgent(a.id, true)}>
									<Check size={12} aria-hidden /> Approve
								</button>
								<button type="button" className="hud-key-btn is-danger" aria-label={`Deny ${a.name}`} onClick={() => props.onApproveAgent(a.id, false)}>
									<X size={12} aria-hidden /> Deny
								</button>
							</div>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function Equipment(props: HudOverlayProps) {
	const { equippedWeapon, weaponInventory, weaponAmmo, hud } = props;
	const [recent, setRecent] = useState(false);
	const lastRef = useRef(equippedWeapon);
	useEffect(() => {
		if (lastRef.current === equippedWeapon) return;
		lastRef.current = equippedWeapon;
		setRecent(true);
		const t = window.setTimeout(() => setRecent(false), SLOTS_MS);
		return () => window.clearTimeout(t);
	}, [equippedWeapon]);
	if (weaponInventory.length === 0) return null;
	return (
		<div className="hud-equipment">
			<div className="hud-slots" data-shown={hud.controls || recent}>
				{SLOTS.map((k, idx) =>
					weaponInventory.includes(k) ? (
						<button
							key={k}
							type="button"
							className="hud-key-btn"
							aria-pressed={equippedWeapon === k}
							onClick={() => props.onEquipWeapon(equippedWeapon === k ? null : k)}
						>
							<Key>{idx + 1}</Key> {WEAPON_NAMES[k]}
						</button>
					) : null,
				)}
				{equippedWeapon && (
					<button type="button" className="hud-key-btn" onClick={() => props.onEquipWeapon(null)}>
						<Key>Q</Key> Holster
					</button>
				)}
			</div>
			{equippedWeapon === "gun" && (
				<div className="hud-line hud-ammo" role="status" aria-label={weaponAmmo.reloading ? "Reloading" : `${weaponAmmo.ammo} of ${weaponAmmo.magSize} rounds`}>
					{weaponAmmo.reloading ? (
						"Reloading"
					) : (
						<>
							{weaponAmmo.ammo === 0 && <span><Key>R</Key> Reload</span>}
							<span><strong>{weaponAmmo.ammo}</strong> / {weaponAmmo.magSize}</span>
						</>
					)}
				</div>
			)}
		</div>
	);
}

export function HudOverlay(props: HudOverlayProps) {
	const {
		hud,
		overviewActive,
		focusTarget,
		focusedAgent,
		muted,
		volume,
		listening,
		interimTranscript,
		speakingSubtitle,
		hitmarker,
		hitmarkerKind,
		statusToast,
		statusToastKind = "info",
		pendingSever,
		currentRoomId,
		humanPeerCount,
	} = props;

	// Asking for the controls brings the interface back from clean mode for as long as they are open.
	const clean = props.cinemaMode && !hud.legend;
	const prompt = overviewActive || clean ? null : promptFor(props);
	const focusedAlert = Boolean(focusedAgent && (focusedAgent.status === "needs-you" || focusedAgent.needsYou !== null));

	return (
		<div className={`hud-layer ${hud.touch ? "is-touch" : ""}`}>
			{!overviewActive && !clean && (
				<div
					className={`hud-reticle ${prompt ? "is-active" : ""} ${focusedAlert ? "is-alert" : ""} ${props.equippedWeapon ? "is-weapon" : ""}`}
					data-target={focusTarget.kind}
				/>
			)}
			{!overviewActive && !clean && hitmarker && <div className={`hud-hitmarker is-${hitmarkerKind}`} />}

			{!clean && (
				<>
					<div className="hud-bar" data-shown={hud.controls} role="toolbar" aria-label="Office controls">
						<div className="hud-place">
							<strong>{props.currentRoomLabel}</strong>
							{props.currentRoomHasAlert && <span className="hud-alert-mark" title="Someone here is waiting for you">!</span>}
							{props.mode === "demo" && <span className="hud-muted">Demo</span>}
							{humanPeerCount > 0 && <span className="hud-muted">{humanPeerCount + 1} people here</span>}
						</div>
						<div className="hud-tools">
							<ToolButton icon={Search} label="Go to" title="Go to anyone or anywhere [Cmd/Ctrl+K]" onClick={props.onOpenQuickJump} />
							<ToolButton icon={MapIcon} label="Floor plan" title="Floor plan [Tab]" onClick={props.onOpenMap} />
							<ToolButton icon={Layers} label="Overview" title="Cutaway floor overview [O]" pressed={overviewActive} onClick={props.onToggleOverview} />
							<ToolButton icon={Monitor} label="Console" title="Open the web console" onClick={props.onOpenManagerWebUi} />
						</div>
						<div className="hud-tools">
							{currentRoomId && (
								<ToolButton icon={Users} label="Meeting" title="Call everyone in this wing to the conference room [M]" onClick={() => props.onCallRoomMeeting(currentRoomId)} />
							)}
							{props.rooms.length >= 2 && !overviewActive && (
								<ToolButton icon={Users} label="Leads" title="Call one lead from each project to the main boardroom [L]" onClick={props.onCallLeadsMeeting} />
							)}
							<ToolButton icon={Radio} label="Intercom" title="Intercom and message log [C]" onClick={props.onOpenIntercom} />
							<ToolButton
								icon={listening ? Mic : MicOff}
								label={listening ? "Mic on" : "Mic off"}
								title="Open microphone. Look at an agent to speak [V]"
								pressed={listening}
								onClick={props.onToggleVoice}
							/>
						</div>
						<div className="hud-tools">
							<ToolButton
								icon={AudioLines}
								label="Voices"
								title={`Agents ${props.autoSpeakReplies ? "read their replies aloud" : "stay silent"} (${props.ttsLabel})`}
								pressed={props.autoSpeakReplies}
								onClick={props.onToggleAutoSpeak}
							/>
							<button
								type="button"
								className="hud-tool is-icon"
								aria-label={muted ? "Unmute audio" : "Mute audio"}
								title={muted ? "Unmute audio" : "Mute audio"}
								onClick={props.onToggleMute}
							>
								{muted || volume <= 0.01 ? <VolumeX size={15} strokeWidth={1.6} aria-hidden /> : <Volume2 size={15} strokeWidth={1.6} aria-hidden />}
							</button>
							<input
								type="range"
								className="hud-vol-slider"
								min={0}
								max={1}
								step={0.05}
								value={muted ? 0 : volume}
								aria-label="Master volume"
								title={`Volume ${Math.round(volume * 100)}%`}
								onChange={(e) => props.onVolumeChange(Number(e.target.value))}
							/>
						</div>
						<div className="hud-tools">
							<ToolButton
								icon={ShieldCheck}
								label={props.humanVerified ? "Verified" : "Verify"}
								title={props.humanVerified ? "Your identity is verified for this session" : "Verify your identity with a passkey to approve real requests"}
								pressed={props.humanVerified}
								onClick={props.onOpenVerify}
							/>
							<ToolButton icon={EyeOff} label="Hide" title="Hide the interface [U]" onClick={props.onToggleCinemaMode} />
							<button type="button" className="hud-tool is-icon" aria-label="Show all controls" aria-expanded={hud.legend} title="All controls [H]" onClick={hud.toggleLegend}>
								?
							</button>
						</div>
					</div>

					<Alerts {...props} />

					{prompt && (
						hud.controls ? (
							<div className={`hud-prompt hud-prompt-card ${prompt.alert ? "is-alert" : ""}`}>
								<div className="hud-prompt-title">{prompt.title}</div>
								{prompt.detail && <div className="hud-prompt-sub">{prompt.detail}</div>}
								<div className="hud-actions">
									{prompt.actions.map((a) => (
										<button key={a.label} type="button" className={`hud-key-btn ${a.tone ? `is-${a.tone}` : ""}`} onClick={a.run}>
											{a.key && !hud.touch && <Key>{a.key}</Key>} {a.label}
										</button>
									))}
								</div>
							</div>
						) : (
							<div className="hud-prompt hud-line" role="status">
								{prompt.alert && <span className="hud-alert-mark" aria-hidden>!</span>}
								<strong className="hud-ellipsis">{prompt.title}</strong>
								{prompt.actions.filter((a) => a.short).map((a) => (
									<span key={a.label}><Key>{a.key}</Key> {a.label}</span>
								))}
							</div>
						)
					)}

					{!overviewActive && <Equipment {...props} />}
					{hud.legend && <KeyLegend touch={hud.touch} />}
					{hud.intro && !(hud.touch && prompt) && <IntroLegend touch={hud.touch} />}
					{!hud.touch && <div className="hud-line hud-hint" data-shown={hud.hint}><Key>H</Key> Controls</div>}
				</>
			)}

			{/* Clean mode has no key to undo it on a touch screen, so one button stays. */}
			{clean && hud.touch && (
				<button type="button" className="hud-key-btn hud-restore" onClick={props.onToggleCinemaMode}>Show interface</button>
			)}

			{pendingSever && (
				<div className="hud-toast hud-sever" role="alert">
					<span>
						Terminating <strong>{pendingSever.agent.name}</strong> in {pendingSever.secondsLeft} s
					</span>
					<button type="button" className="hud-key-btn is-approve" onClick={props.onUndoSever}>Undo</button>
					<button type="button" className="hud-key-btn is-danger" onClick={props.onConfirmSeverNow}>Now</button>
				</div>
			)}
			{statusToast && !pendingSever && (
				<div className={`hud-toast is-${statusToastKind}`} role="status">{statusToast}</div>
			)}

			{(listening || interimTranscript || speakingSubtitle) && (
				<div className="hud-subtitle">
					{listening || interimTranscript ? (
						<>
							<strong><Mic size={12} aria-hidden /> {props.voiceTargetLabel}</strong>
							{interimTranscript || "Listening"}
						</>
					) : (
						<>
							<strong>{props.speakingAgentName ?? "Agent"}</strong>
							{speakingSubtitle}
						</>
					)}
				</div>
			)}

			<div className="hud-touch-pad" aria-label="Walk">
				{([
					["Forward", "▲", 0, 1],
					["Left", "◄", -1, 0],
					["Back", "▼", 0, -1],
					["Right", "►", 1, 0],
				] as const).map(([label, glyph, x, y]) => (
					<button
						key={label}
						type="button"
						aria-label={label}
						onPointerDown={() => props.onTouchMove(x, y)}
						onPointerUp={() => props.onTouchMove(0, 0)}
						onPointerCancel={() => props.onTouchMove(0, 0)}
					>
						{glyph}
					</button>
				))}
			</div>
		</div>
	);
}
