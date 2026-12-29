import { useState } from "react";
import { Mic, MicOff, SkipForward, X } from "lucide-react";
import type { MeetingState, OfficeAgent } from "../../../src/shared/types.ts";

interface ConferenceOverlayProps {
	meeting: MeetingState;
	agents: OfficeAgent[];
	bargeInActive: boolean;
	onToggleBargeIn: () => void;
	onInterruptSend: (text: string) => void;
	onNextSpeaker: () => void;
	onAdjourn: () => void;
}

export function ConferenceOverlay({
	meeting,
	agents,
	bargeInActive,
	onToggleBargeIn,
	onInterruptSend,
	onNextSpeaker,
	onAdjourn,
}: ConferenceOverlayProps) {
	const [draft, setDraft] = useState("");

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!draft.trim()) return;
		onInterruptSend(draft.trim());
		setDraft("");
	};

	return (
		<div className="conference-overlay">
			<div className="conference-head">
				<div>
					<div className="conference-title">
						CONFERENCE · {meeting.projectName.toUpperCase()}
					</div>
					<div className="conference-sub">
						{meeting.interruptedByOperator
							? "● INTERRUPTED — LISTENING TO MANAGER"
							: `ROUND ${meeting.round}/${meeting.maxAutoRounds} · ${meeting.agenda}`}
					</div>
				</div>
				<button type="button" className="hud-key-btn is-danger" onClick={onAdjourn}>
					<X size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
					ADJOURN
				</button>
			</div>

			<div className="conference-attendees">
				{meeting.participantIds.map((pid) => {
					const a = agents.find((it) => it.id === pid);
					const isSpeaking = meeting.speakingAgentId === pid;
					return (
						<span key={pid} className={`conference-chip ${isSpeaking ? "is-speaking" : ""}`}>
							{isSpeaking ? "● " : ""}{a?.name ?? pid}
						</span>
					);
				})}
			</div>

			<div className="conference-log">
				{meeting.messages.length === 0 ? (
					<div style={{ color: "var(--lumon-muted)", fontSize: 11 }}>
						Gathering agents around the boardroom table...
					</div>
				) : (
					meeting.messages.slice(-8).map((m) => (
						<div key={m.id} className={`conference-msg ${m.speakerId === "operator" ? "is-operator" : ""}`}>
							<strong>{m.speakerName}{m.interrupted ? " (BARGE-IN)" : ""}:</strong> {m.body}
						</div>
					))
				)}
			</div>

			<form className="conference-controls" onSubmit={submit}>
				<input
					className="lumon-input"
					placeholder="Interrupt & speak to the room..."
					value={draft}
					onChange={(e) => setDraft(e.target.value)}
				/>
				<button type="submit" className="hud-key-btn">SAY</button>
				<button
					type="button"
					className={`hud-key-btn ${bargeInActive ? "is-armory" : ""}`}
					onClick={onToggleBargeIn}
					title="Continuous mic barge-in interrupt"
				>
					{bargeInActive ? <Mic size={12} /> : <MicOff size={12} />}
				</button>
				<button type="button" className="hud-key-btn" onClick={onNextSpeaker} title="Next speaker">
					<SkipForward size={12} />
				</button>
			</form>
		</div>
	);
}
