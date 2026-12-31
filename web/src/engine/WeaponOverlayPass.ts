import { Pass } from "postprocessing";
import * as THREE from "three";
import type { WeaponSystem } from "./Weapons.ts";

/**
 * Hands and weapons over the finished room. They have their own depth, so they never cut into a wall, and their own
 * multisampled buffer. They join the picture before the tone curve, so they share the exposure and the grade of the room.
 */
export class WeaponOverlayPass extends Pass {
	private readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 0 });
	private targetW = 1;
	private targetH = 1;
	private readonly clearColor = new THREE.Color();
	private readonly weapons: WeaponSystem;

	constructor(weapons: WeaponSystem) {
		super("WeaponOverlayPass");
		this.weapons = weapons;
		this.needsSwap = false;
		this.fullscreenMaterial = new THREE.ShaderMaterial({
			uniforms: { map: { value: this.target.texture } },
			vertexShader: "varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }",
			fragmentShader: "uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = texture2D(map, vUv); }",
			depthTest: false,
			depthWrite: false,
			transparent: true,
			blending: THREE.CustomBlending,
			blendSrc: THREE.OneFactor,
			blendDst: THREE.OneMinusSrcAlphaFactor,
			toneMapped: false,
		});
	}

	setSamples(samples: number): void {
		if (this.target.samples === samples) return;
		this.target.samples = samples;
		this.target.dispose();
	}

	override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget | null): void {
		if (this.target.width !== this.targetW || this.target.height !== this.targetH) {
			this.target.setSize(this.targetW, this.targetH);
		}
		renderer.getClearColor(this.clearColor);
		const alpha = renderer.getClearAlpha();
		renderer.setRenderTarget(this.target);
		renderer.setClearColor(0x000000, 0);
		renderer.clear();
		this.weapons.renderOverlay(renderer);
		renderer.setClearColor(this.clearColor, alpha);
		renderer.setRenderTarget(this.renderToScreen ? null : inputBuffer);
		renderer.render(this.scene, this.camera);
	}

	override setSize(width: number, height: number): void {
		this.targetW = Math.max(1, width);
		this.targetH = Math.max(1, height);
		if (this.target.width > 1 || this.target.height > 1) {
			this.target.setSize(this.targetW, this.targetH);
		}
	}

	override dispose(): void {
		this.target.dispose();
		super.dispose();
	}
}
