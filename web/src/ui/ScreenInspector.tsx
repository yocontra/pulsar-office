import { useState } from "react";
import type { OfficeAgent } from "../../../src/shared/types.ts";

interface ScreenInspectorProps {
	agent: OfficeAgent;
	lines: string[];
	onClose: () => void;
	onSend: (text: string) => void;
	onApprove: (approved: boolean) => void;
	onKill: () => void;
	onVoiceTalk: () => void;
}

export function ScreenInspector({
	agent,
	lines,
	onClose,
	onSend,
	onApprove,
	onKill,
	onVoiceTalk,
}: ScreenInspectorProps) {
	const [draft, setDraft] = useState("");
	const isAlert = agent.status === "needs-you" || agent.needsYou !== null;

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!draft.trim()) return;
		onSend(draft.trim());
		setDraft("");
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className={`lumon-panel ${isAlert ? "is-alert" : ""}`}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">
						{agent.name} · {agent.harness} · {agent.project}
						{agent.branch ? ` (${agent.branch})` : ""}
					</span>
					<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
						ESC CLOSE
					</button>
				</div>
				<div className="lumon-panel-body">
					{isAlert && agent.needsYou && (
						<div
							style={{
								padding: "10px 14px",
								border: "1px solid #ff2e42",
								background: "rgba(110,12,24,0.65)",
								display: "flex",
								justifyContent: "space-between",
								alignItems: "center",
								gap: 12,
							}}
						>
							<span style={{ fontSize: 13 }}>
								<strong>{agent.needsYou.reason.toUpperCase()}:</strong>{" "}
								{agent.needsYou.detail ?? "Agent requires operator decision."}
							</span>
							<div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
								<button
									type="button"
									className="lumon-btn is-approve"
									onClick={() => onApprove(true)}
								>
									Approve
								</button>
								<button
									type="button"
									className="lumon-btn is-danger"
									onClick={() => onApprove(false)}
								>
									Deny
								</button>
							</div>
						</div>
					)}

					<div className="crt-terminal-view">
						{lines.length > 0
							? lines.join("\n")
							: `> Connected to ${agent.name} (${agent.id})\n> Status: ${agent.status}\n> ${agent.activity ?? "Awaiting instruction..."}`}
					</div>

					<form className="lumon-input-row" onSubmit={submit}>
						<input
							className="lumon-input"
							placeholder={`Instruct ${agent.name}...`}
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							autoFocus
						/>
						<button type="submit" className="lumon-btn">
							Send
						</button>
						<button type="button" className="lumon-btn is-ghost" onClick={onVoiceTalk}>
							Voice
						</button>
						<button type="button" className="lumon-btn is-danger" onClick={onKill}>
							Sever
						</button>
					</form>
				</div>
			</div>
		</div>
	);
}
