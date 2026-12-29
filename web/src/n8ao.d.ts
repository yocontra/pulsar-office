declare module "n8ao" {
	import type { Pass } from "postprocessing";
	import type { Camera, Scene } from "three";

	export class N8AOPostPass extends Pass {
		configuration: {
			aoRadius: number;
			distanceFalloff: number;
			intensity: number;
			halfRes: boolean;
			gammaCorrection: boolean;
			aoSamples?: number;
			denoiseSamples?: number;
			denoiseRadius?: number;
			screenSpaceRadius?: boolean;
		};
		constructor(scene: Scene, camera: Camera, width?: number, height?: number);
	}
}
