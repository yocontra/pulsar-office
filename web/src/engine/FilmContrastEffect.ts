import { SRGBColorSpace, Uniform } from "three";
import { BlendFunction, Effect } from "postprocessing";

const FRAGMENT = /* glsl */ `
uniform float contrast;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
	vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
	outputColor = vec4(mix(c, c * c * (3.0 - 2.0 * c), contrast), inputColor.a);
}
`;

/**
 * Contrast with a toe and a shoulder, like film. A straight contrast line cuts every tone below about 8 % to black
 * and burns the top of white walls; this curve only presses them together, so shade below a desk keeps its carpet.
 * The slope in the middle is 1 + contrast / 2.
 */
export class FilmContrastEffect extends Effect {
	constructor(contrast: number) {
		super("FilmContrastEffect", FRAGMENT, { blendFunction: BlendFunction.SRC, uniforms: new Map([["contrast", new Uniform(contrast)]]) });
		this.inputColorSpace = SRGBColorSpace;
	}
	get contrast(): number { return this.uniforms.get("contrast")!.value as number; }
	set contrast(v: number) { this.uniforms.get("contrast")!.value = v; }
}
