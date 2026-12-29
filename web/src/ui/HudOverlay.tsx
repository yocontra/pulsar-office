import {
	Map as MapIcon,
	Mic,
	MicOff,
	Radio,
	Volume2,
	VolumeX,
	X,
} from "lucide-react";
import type { OfficeAgent } from "../../../src/shared/types.ts";
import type { RoomSpec } from "../engine/FloorLayout.ts";
import type { FocusTarget } from "../engine/PlayerController.ts";

interface HudOverlayProps {
	mode: "live" | "demo";
	currentRoomLabel: string;
	currentRoomHasAlert: boolean;
	focusTarget: FocusTarget;
	focusedAgent: OfficeAgent | null;
	alertAgents: OfficeAgent[];
	muted: boolean;
	listening: boolean;
	interimTranscript: string;
	speakingAgentName: string | null;
	speakingSubtitle: string;
	pointerLocked: boolean;
	onToggleMute: () => void;
	onToggleVoice: () => void;
	onOpenMap: () => void;
	onOpenIntercom: () => void;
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
		currentRoomHasAlert,
		focusTarget,
		focusedAgent,
		alertAgents,
		muted,
		listening,
		interimTranscript,
		speakingAgentName,
		speakingSubtitle,
		pointerLocked,
	} = props;

	const focusedAlert = focusedAgent
		? focusedAgent.status === "needs-you" || focusedAgent.needsYou !== null
		: false;

	return (
		<div className="hud-layer">
			{/* Center reticle */}
			<div
				className={`hud-reticle ${focusTarget.kind !== "none" ? "is-active" : ""} ${focusedAlert ? "is-alert" : ""}`}
			/>

			{/* Current location badge */}
			<div className={`hud-top-left ${currentRoomHasAlert ? "has-alert" : ""}`}>
				<span className={`hud-dot ${currentRoomHasAlert ? "is-alert" : ""}`} />
				<span>{currentRoomLabel}</span>
				{mode === "demo" && <span className="hud-mode-pill">DEMO</span>}
				{pointerLocked && <span style={{ opacity: 0.6 }}>ESC CURSOR</span>}
			</div>

			{/* Top-right compact controls */}
			<div className="hud-top-right">
				<button
					type="button"
					className={`hud-icon-btn ${listening ? "is-active" : ""}`}
					onClick={props.onToggleVoice}
					title="Push to talk [V]"
				>
					{listening ? <Mic size={14} /> : <MicOff size={14} />}
					<span>{listening ? "LISTENING" : "VOICE"}</span>
				</button>
				<button
					type="button"
					className="hud-icon-btn"
					onClick={props.onOpenIntercom}
					title="Office Intercom [C]"
				>
					<Radio size={14} />
					<span>COM</span>
				</button>
				<button
					type="button"
					className={`hud-icon-btn ${alertAgents.length > 0 ? "is-alert" : ""}`}
					onClick={props.onOpenMap}
					title="Floorplan [Tab]"
				>
					<MapIcon size={14} />
					<span>MAP</span>
				</button>
				<button
					type="button"
					className="hud-icon-btn"
					onClick={props.onToggleMute}
					title={muted ? "Unmute Audio" : "Mute Audio"}
				>
					{muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
				</button>
			</div>

			{/* Alert rail for rooms needing attention */}
			{alertAgents.length > 0 && (
				<div className="hud-alerts-rail">
					{alertAgents.slice(0, 4).map((a) => (
						<button
							type="button"
							key={a.id}
							className="hud-alert-toast"
							onClick={() => props.onTeleportToAgent(a.id)}
						>
							<strong>! {a.project.toUpperCase()}</strong> · {a.name}
							<div style={{ opacity: 0.82, marginTop: 2 }}>
								{a.needsYou?.detail ?? "Needs manager attention"}
							</div>
						</button>
					))}
				</div>
			)}

			{/* Contextual interaction prompt */}
			{focusTarget.kind === "agent" && focusedAgent && (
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
							<button
								type="button"
								className="hud-key-btn"
								onClick={props.onToggleVoice}
							>
								[V] TALK
							</button>
							<button
								type="button"
								className="hud-key-btn"
								onClick={() => props.onInspectAgent(focusedAgent)}
							>
								[F] INSPECT CRT
							</button>
							<button
								type="button"
								className="hud-key-btn is-danger"
								onClick={() => props.onKillAgent(focusedAgent)}
							>
								<X size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
								[X] SEVER
							</button>
						</div>
					</div>
				</div>
			)}

			{focusTarget.kind === "empty-desk" && focusTarget.deskKey && (
				<div className="hud-prompt">
					<div className="hud-prompt-card">
						<div className="hud-prompt-title">EMPTY WORKSTATION</div>
						<div className="hud-prompt-sub">
							Desk {focusTarget.deskKey.toUpperCase()} ready for onboarding
						</div>
						<div className="hud-keys">
							<button
								type="button"
								className="hud-key-btn"
								onClick={() =>
									props.onHireAtDesk(focusTarget.deskKey!, focusTarget.roomId ?? "")
								}
							>
								[E] HIRE REFINER
							</button>
						</div>
					</div>
				</div>
			)}

			{/* Subtitles: live STT or agent TTS */}
			{(listening || interimTranscript || speakingSubtitle) && (
				<div className="hud-subtitle">
					{listening || interimTranscript ? (
						<>
							<strong>YOU</strong>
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

			{/* Minimal controls bar */}
			<div className="hud-hint-bar">
				WASD MOVE · DRAG/CLICK LOOK · [V] VOICE · [F] CRT · [E] HIRE · [C] COM · [TAB] MAP
			</div>

			{/* Touch D-pad for phones/iPhone Duo */}
			<div className="hud-touch-pad">
				<div />
				<button
					type="button"
					onPointerDown={() => props.onTouchMove(0, 1)}
					onPointerUp={() => props.onTouchMove(0, 0)}
					onPointerCancel={() => props.onTouchMove(0, 0)}
				>
					▲
				</button>
				<div />
				<button
					type="button"
					onPointerDown={() => props.onTouchMove(-1, 0)}
					onPointerUp={() => props.onTouchMove(0, 0)}
					onPointerCancel={() => props.onTouchMove(0, 0)}
				>
					◄
				</button>
				<button
					type="button"
					onPointerDown={() => props.onTouchMove(0, -1)}
					onPointerUp={() => props.onTouchMove(0, 0)}
					onPointerCancel={() => props.onTouchMove(0, 0)}
				>
					▼
				</button>
				<button
					type="button"
					onPointerDown={() => props.onTouchMove(1, 0)}
					onPointerUp={() => props.onTouchMove(0, 0)}
					onPointerCancel={() => props.onTouchMove(0, 0)}
				>
					►
				</button>
			</div>
		</div>
	);
}
