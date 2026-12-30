import { ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { proveHuman } from "../net/human-auth.ts";

interface ProveHumanModalProps {
	reason: string;
	verified: boolean;
	onSuccess: () => void;
	onClose: () => void;
}

export function ProveHumanModal({ reason, verified, onSuccess, onClose }: ProveHumanModalProps) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const runVerify = async () => {
		setBusy(true);
		setError(null);
		try {
			await proveHuman();
			onSuccess();
		} catch (e) {
			const err = e as { name?: string; message?: string };
			if (err?.name === "NotAllowedError") {
				setError("Passkey verification was cancelled.");
			} else {
				setError(err?.message || "Could not verify passkey on this device.");
			}
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div className="lumon-panel" style={{ width: "min(460px, 92vw)" }} onClick={(e) => e.stopPropagation()}>
				<div className="lumon-panel-head">
					<div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
						<span className="lumon-panel-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
							<ShieldCheck size={15} color={verified ? "#5ef2c2" : "#ffbe5c"} />
							<span>{verified ? "HUMAN VERIFIED" : "VERIFY HUMAN IDENTITY"}</span>
						</span>
						<span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.1em", color: "var(--lumon-muted)" }}>
							PASSKEY · TOUCH ID / FACE ID
						</span>
					</div>
					<button type="button" className="lumon-btn is-ghost" style={{ padding: "6px 10px", whiteSpace: "nowrap" }} onClick={onClose} aria-label="Close">
						<X size={13} style={{ verticalAlign: -2, marginRight: 3 }} />
						ESC
					</button>
				</div>

				<div className="lumon-panel-body" style={{ gap: 14 }}>
					<div style={{ fontSize: 13, lineHeight: 1.5, color: "#d8eee6" }}>
						{reason}
					</div>
					<div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "#88baa9", lineHeight: 1.5 }}>
						Uses your device passkey to authorize real approvals, stop agents, and sign commands. Active sessions sync automatically with open console tabs.
					</div>
					{error && (
						<div style={{ fontSize: 12, color: "#ff9ba3", background: "rgba(120, 12, 24, 0.45)", border: "1px solid rgba(255, 78, 95, 0.5)", padding: "8px 10px" }}>
							{error}
						</div>
					)}
					<div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
						<button type="button" className="lumon-btn is-ghost" onClick={onClose} disabled={busy}>
							CANCEL
						</button>
						<button
							type="button"
							className="lumon-btn is-approve"
							onClick={() => void runVerify()}
							disabled={busy}
						>
							<ShieldCheck size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
							{busy ? "WAITING FOR PASSKEY..." : verified ? "RE-VERIFY PASSKEY" : "VERIFY WITH PASSKEY"}
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
