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
			<div className="modal-panel" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
				<div className="modal-header">
					<div>
						<div className="modal-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
							<ShieldCheck size={16} color={verified ? "#5ef2c2" : "#ffbe5c"} />
							<span>{verified ? "HUMAN VERIFIED" : "VERIFY HUMAN IDENTITY"}</span>
						</div>
						<div className="modal-sub">PASSKEY · TOUCH ID / FACE ID</div>
					</div>
					<button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
						<X size={16} />
					</button>
				</div>

				<div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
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
						<button type="button" className="hud-key-btn" onClick={onClose} disabled={busy}>
							CANCEL
						</button>
						<button
							type="button"
							className="hud-key-btn is-approve"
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
