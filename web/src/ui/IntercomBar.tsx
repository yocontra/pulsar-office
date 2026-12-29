import { useState } from "react";
import type { OfficeAgent } from "../../../src/shared/types.ts";

interface IntercomBarProps {
	agents: OfficeAgent[];
	onSend: (agentId: string, body: string) => void;
	onClose: () => void;
}

export function IntercomBar({ agents, onSend, onClose }: IntercomBarProps) {
	const [targetId, setTargetId] = useState(agents[0]?.id ?? "");
	const [body, setBody] = useState("");

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!targetId || !body.trim()) return;
		onSend(targetId, body.trim());
		setBody("");
		onClose();
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel"
				style={{ width: "min(560px, 94vw)" }}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">Floor Intercom · Page Any Agent</span>
					<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
						Cancel
					</button>
				</div>
				<form className="lumon-panel-body" onSubmit={submit}>
					<div className="lumon-field">
						<label htmlFor="com-target">Recipient</label>
						<select
							id="com-target"
							className="lumon-select"
							value={targetId}
							onChange={(e) => setTargetId(e.target.value)}
						>
							{agents.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name} — {a.project} ({a.status})
								</option>
							))}
						</select>
					</div>
					<div className="lumon-field">
						<label htmlFor="com-msg">Message (sent via Pneumatic Tube)</label>
						<input
							id="com-msg"
							className="lumon-input"
							placeholder="Status check on your current task?"
							value={body}
							onChange={(e) => setBody(e.target.value)}
							autoFocus
						/>
					</div>
					<div style={{ display: "flex", justifyContent: "flex-end" }}>
						<button type="submit" className="lumon-btn">
							Transmit Memo
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}
