import { useState } from "react";
import type { SpawnDeskRequest } from "../../../src/shared/types.ts";

interface HireModalProps {
	deskKey: string;
	defaultCwd: string;
	roomName: string;
	onClose: () => void;
	onHire: (req: SpawnDeskRequest) => void;
}

const HARNESSES = ["claude", "codex", "opencode", "pi", "kiro"];

export function HireModal({
	deskKey,
	defaultCwd,
	roomName,
	onClose,
	onHire,
}: HireModalProps) {
	const [cwd, setCwd] = useState(defaultCwd || `/Users/operator/Projects/${roomName.toLowerCase()}`);
	const [harness, setHarness] = useState("claude");
	const [name, setName] = useState("");
	const [branch, setBranch] = useState("");
	const [prompt, setPrompt] = useState("");
	const [worktree, setWorktree] = useState(false);

	const submit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!cwd.trim()) return;
		onHire({
			cwd: cwd.trim(),
			harness,
			name: name.trim() || undefined,
			branch: branch.trim() || undefined,
			prompt: prompt.trim() || undefined,
			worktree,
			deskKey,
		});
		onClose();
	};

	return (
		<div className="modal-backdrop" onClick={onClose}>
			<div
				className="lumon-panel"
				style={{ width: "min(520px, 94vw)" }}
				onClick={(e) => e.stopPropagation()}
			>
				<div className="lumon-panel-head">
					<span className="lumon-panel-title">
						Lumon Onboarding · Desk {deskKey.toUpperCase()}
					</span>
					<button type="button" className="lumon-btn is-ghost" onClick={onClose}>
						Cancel
					</button>
				</div>
				<form className="lumon-panel-body" onSubmit={submit}>
					<div className="lumon-field">
						<label htmlFor="hire-cwd">Project Directory</label>
						<input
							id="hire-cwd"
							className="lumon-input"
							value={cwd}
							onChange={(e) => setCwd(e.target.value)}
							required
						/>
					</div>
					<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
						<div className="lumon-field">
							<label htmlFor="hire-harness">Harness</label>
							<select
								id="hire-harness"
								className="lumon-select"
								value={harness}
								onChange={(e) => setHarness(e.target.value)}
							>
								{HARNESSES.map((h) => (
									<option key={h} value={h}>
										{h}
									</option>
								))}
							</select>
						</div>
						<div className="lumon-field">
							<label htmlFor="hire-name">Refiner Name (Optional)</label>
							<input
								id="hire-name"
								className="lumon-input"
								placeholder="e.g. Mark-S"
								value={name}
								onChange={(e) => setName(e.target.value)}
							/>
						</div>
					</div>
					<div className="lumon-field">
						<label htmlFor="hire-branch">Branch (Optional)</label>
						<input
							id="hire-branch"
							className="lumon-input"
							placeholder="feat/new-refinement"
							value={branch}
							onChange={(e) => setBranch(e.target.value)}
						/>
					</div>
					<div className="lumon-field">
						<label htmlFor="hire-prompt">Initial Directive (Optional)</label>
						<input
							id="hire-prompt"
							className="lumon-input"
							placeholder="Summarize open PRs and run tests..."
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
						/>
					</div>
					<label
						style={{
							display: "flex",
							alignItems: "center",
							gap: 8,
							fontFamily: "var(--font-mono)",
							fontSize: 11,
							color: "var(--lumon-muted)",
						}}
					>
						<input
							type="checkbox"
							checked={worktree}
							onChange={(e) => setWorktree(e.target.checked)}
						/>
						Isolate in dedicated git worktree
					</label>
					<div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
						<button type="submit" className="lumon-btn">
							Assign Desk & Spawn
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}
