import { buildHand, type Grip } from "./HandMesh.ts";

self.onmessage = (e: MessageEvent<{ grips: Grip[]; cell: number }>) => {
	for (const grip of e.data.grips) {
		const data = buildHand(grip, e.data.cell);
		(self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(
			{ grip, data },
			[data.position.buffer, data.normal.buffer, data.skin.buffer, data.nail.buffer, data.index.buffer] as Transferable[],
		);
	}
};
