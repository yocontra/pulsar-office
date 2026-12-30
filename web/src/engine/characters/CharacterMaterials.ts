import * as THREE from "three";

/**
 * Skin, hair, eye and fabric shading for the Rocketbox rigs, injected into the stock physical material.
 *
 * Four programs in total (one per kind). The code only assumes the standard three.js light path: it wraps
 * RE_Direct for lights that exist and edits `irradiance` / `radiance` before `lights_fragment_end`, so baked
 * probes, light maps and image based light all get the same response. A missing anchor leaves the material stock.
 */
export type CharacterMaterialKind = "skin" | "hair" | "eyes" | "fabric";

export interface FaceFrame {
	/** Bind-pose mesh space -> face space: origin between the eyes, unit = distance between the eyes, +X left, +Y up, +Z forward. */
	matrix: THREE.Matrix4;
	/** Bind-pose forward direction in mesh space. */
	forward: THREE.Vector3;
	/** Top of the skull in mesh space, where the hair starts to fall. */
	crown: THREE.Vector3;
	/** Linear luminance that separates hair texels from skin texels in the head atlas. */
	hairLum: number;
	/** Linear mean colour of the hair; black for a bald head. */
	hairColor: THREE.Color;
	/** The atlas photos show dark hair in shadow. This brings its reflectance to about 6 %, as measured on real brown hair. */
	hairGain: number;
}

const DETAIL_SIZE = 256;

/** Tileable value noise on a `cells` lattice. */
function lattice(cells: number, seed: number): (x: number, y: number) => number {
	const v = new Float32Array(cells * cells);
	let s = seed | 0;
	for (let i = 0; i < v.length; i++) {
		s = (Math.imul(s, 1664525) + 1013904223) | 0;
		v[i] = (s >>> 8) / 16777216;
	}
	const at = (x: number, y: number) => v[(((y % cells) + cells) % cells) * cells + (((x % cells) + cells) % cells)]!;
	return (x, y) => {
		const fx = x * cells;
		const fy = y * cells;
		const ix = Math.floor(fx);
		const iy = Math.floor(fy);
		const u = (fx - ix) ** 2 * (3 - 2 * (fx - ix));
		const w = (fy - iy) ** 2 * (3 - 2 * (fy - iy));
		return (at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - w) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * w;
	};
}

/** RG = tangent normal, B = height, A = low frequency variation. */
function bakeDetail(height: (x: number, y: number) => number, variation: (x: number, y: number) => number, slope: number): THREE.DataTexture {
	const n = DETAIL_SIZE;
	const h = new Float32Array(n * n);
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) h[y * n + x] = height(x / n, y / n);
	const data = new Uint8Array(n * n * 4);
	const at = (x: number, y: number) => h[((y + n) % n) * n + ((x + n) % n)]!;
	for (let y = 0; y < n; y++) {
		for (let x = 0; x < n; x++) {
			const dx = (at(x - 1, y) - at(x + 1, y)) * slope;
			const dy = (at(x, y - 1) - at(x, y + 1)) * slope;
			const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
			const i = (y * n + x) * 4;
			data[i] = Math.round((dx * inv * 0.5 + 0.5) * 255);
			data[i + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
			data[i + 2] = Math.round(Math.max(0, Math.min(1, at(x, y))) * 255);
			data[i + 3] = Math.round(Math.max(0, Math.min(1, variation(x / n, y / n))) * 255);
		}
	}
	const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = 4;
	tex.needsUpdate = true;
	return tex;
}

/** Pores: jittered pits joined by the fine crease network that real skin shows between them. */
function bakePores(): THREE.DataTexture {
	const cells = 22;
	const pts = new Float32Array(cells * cells * 3);
	let s = 77;
	const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 8) / 16777216;
	for (let i = 0; i < pts.length; i++) pts[i] = rnd();
	const soft = lattice(9, 5);
	const fine = lattice(90, 9);
	return bakeDetail(
		(x, y) => {
			const cx = Math.floor(x * cells);
			const cy = Math.floor(y * cells);
			let d1 = 9;
			let d2 = 9;
			let size = 0;
			for (let j = -1; j <= 1; j++) {
				for (let i = -1; i <= 1; i++) {
					const k = ((((cy + j) % cells) + cells) % cells) * cells + ((((cx + i) % cells) + cells) % cells);
					const dx = cx + i + pts[k * 3]! - x * cells;
					const dy = cy + j + pts[k * 3 + 1]! - y * cells;
					const d = Math.sqrt(dx * dx + dy * dy);
					if (d < d1) { d2 = d1; d1 = d; size = pts[k * 3 + 2]!; }
					else if (d < d2) d2 = d;
				}
			}
			const pit = Math.exp(-((d1 / (0.16 + size * 0.14)) ** 2)) * (0.35 + size * 0.5);
			const crease = Math.exp(-(((d2 - d1) / 0.13) ** 2)) * 0.28;
			return 0.8 - pit - crease + (fine(x, y) - 0.5) * 0.12 + (soft(x, y) - 0.5) * 0.12;
		},
		(x, y) => soft(x, y) * 0.65 + lattice2(x, y) * 0.35,
		2.4,
	);
}
const lattice2 = lattice(31, 21);

/** 2/2 twill with uneven yarns and loose surface fibre: worsted wool close up, plain cloth further away. */
function bakeWeave(): THREE.DataTexture {
	const yarns = 32;
	const uneven = lattice(64, 3);
	const fibre = lattice(128, 13);
	const cloud = lattice(7, 31);
	return bakeDetail(
		(x, y) => {
			const u = x * yarns;
			const v = y * yarns;
			const over = (((Math.floor(u) + Math.floor(v)) % 4) + 4) % 4 < 2;
			const across = over ? u - Math.floor(u) : v - Math.floor(v);
			const round = Math.sqrt(Math.max(0, 1 - (across * 2 - 1) ** 2));
			return 0.25 + round * 0.45 + (over ? 0.1 : 0) + (uneven(x, y) - 0.5) * 0.25 + (fibre(x, y) - 0.5) * 0.3;
		},
		cloud,
		1.5,
	);
}

let pores: THREE.DataTexture | null = null;
let weave: THREE.DataTexture | null = null;

const FRAG_PARS = /* glsl */ `
varying vec3 vFace;
#ifdef CH_STRAND
varying vec3 vStrand;
varying vec3 vShell;
#endif
uniform sampler2D uDetail;
uniform float uDetailScale;
uniform vec3 uTint;
uniform float uAmount;
float chLum( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }
vec3 chDetailNormal( vec3 n, mat3 frame, vec2 uv, float strength ) {
	vec2 d = texture2D( uDetail, uv ).xy * 2.0 - 1.0;
	return normalize( n + ( frame[ 0 ] * d.x + frame[ 1 ] * d.y ) * strength );
}
float chBlob( vec3 p, vec3 c, vec3 r ) { vec3 d = ( p - c ) / r; return exp( - dot( d, d ) ); }
`;

const RE_ARGS = "const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight";

const HAIR_PARS = /* glsl */ `
uniform float uHairGain;
vec3 chStrand = vec3( 0.0, 1.0, 0.0 );
vec3 chHairColor = vec3( 0.1 );
float chShift = 0.0;
float chStrandLobe( vec3 n, vec3 v, vec3 l, float shift, float power ) {
	float th = dot( normalize( chStrand + n * shift ), normalize( l + v ) );
	float s = sqrt( max( 0.0, 1.0 - th * th ) );
	return smoothstep( - 1.0, 0.0, th ) * pow( s, power );
}
// Strands run away from the crown, so noise over the angle around it draws them. The level is explicit: the angle jumps at the back of the head.
vec3 chStreaks( vec3 c ) {
	vec3 d = vFace - vec3( 0.0, 1.75, - 1.35 );
	float a = atan( d.x, d.z );
	float px = length( fwidth( vFace ) );
	float lod = log2( max( 1.0, px * 256.0 * 1.6 ) );
	float fine = textureLod( uDetail, vec2( a * 2.8648, length( d ) * 0.10 ), lod ).b + textureLod( uDetail, vec2( a * 1.2732 + 0.37, length( d ) * 0.06 ), lod * 0.6 ).a;
	return c * vec3( 1.10, 1.0, 0.86 ) * uHairGain * clamp( 1.0 + ( fine - 1.2 ) * 1.1, 0.45, 1.7 );
}
vec3 chHairSpec( vec3 n, vec3 v, vec3 l, float broad ) {
	// White reflection from the cuticle toward the root, tinted light that crossed the fibre toward the tip.
	float r = chStrandLobe( n, v, l, - 0.10 + chShift, 90.0 * broad );
	float trt = chStrandLobe( n, v, l, 0.16 + chShift, 26.0 * broad );
	return vec3( 0.036 ) * r + ( chHairColor * 0.55 + 0.002 ) * trt;
}
`;

const STRAND = /* glsl */ `chStrand = normalize( vStrand - normal * dot( vStrand, normal ) + vec3( 1e-6, 0.0, 0.0 ) );`;

const hairCeiling = (amount: string) => /* glsl */ `// The luminous ceiling is one very wide light: a broad band across the strands, scaled by the light that arrives here.
		vec3 up = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
		vec3 incoming = ( irradiance + iblIrradiance * PI ) * RECIPROCAL_PI;
		float open = saturate( dot( geometryNormal, up ) * 0.7 + 0.4 );
		reflectedLight.indirectSpecular += incoming * open * 0.10 * ${amount} * chHairSpec( geometryNormal, geometryViewDir, up, 0.32 );`;

interface KindSource {
	/** After lights_physical_pars_fragment. */
	pars: string;
	/** After map_fragment: albedo edits. */
	albedo: string;
	/** After normal_fragment_maps: normal and roughness edits. */
	surface: string;
	/** After lights_fragment_maps: `irradiance`, `iblIrradiance`, `radiance` are complete but not applied yet. */
	light: string;
	/** After lights_fragment_end. */
	finish: string;
}

const SOURCES: Record<CharacterMaterialKind, KindSource> = {
	skin: {
		pars: /* glsl */ `
uniform float uHairLum;
float chSkin = 1.0;
float chLips = 0.0;
float chLid = 0.0;
${HAIR_PARS}
void RE_Direct_Skin( ${RE_ARGS} ) {
	float nl = dot( geometryNormal, directLight.direction );
	// Energy conserving wrap per channel: red light travels furthest under the skin, so the terminator turns red.
	const vec3 w = vec3( 0.28, 0.12, 0.08 );
	vec3 wrapped = saturate( ( nl + w ) / ( ( 1.0 + w ) * ( 1.0 + w ) ) );
	reflectedLight.directDiffuse += wrapped * directLight.color * BRDF_Lambert( material.diffuseContribution );
	PhysicalMaterial tight = material;
	tight.roughness = material.roughness * 0.58;
	vec3 spec = mix( BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material ), BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, tight ), 0.22 );
	vec3 strands = chSkin < 0.99 ? chHairSpec( geometryNormal, geometryViewDir, directLight.direction, 1.0 ) : vec3( 0.0 );
	reflectedLight.directSpecular += saturate( nl ) * directLight.color * mix( strands, spec, chSkin );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Skin
`,
		albedo: /* glsl */ `
	vec3 fp = vec3( abs( vFace.x ), vFace.yz );
	// The head atlas also paints brows and the hair cap: those texels shade as hair, not as wet skin.
	{
		vec4 under = texture2D( map, vec2( vMapUv.x, 0.325 ) );
		// The atlas paints an open eye socket where a lowered lid lies. The lid gets the skin from below the eye.
		float lid = uAmount * ( 1.0 - smoothstep( 0.13, 0.20, length( ( fp.xy - vec2( 0.5, 0.0 ) ) * vec2( 0.46, 1.0 ) ) ) ) * smoothstep( - 1.1, - 0.7, fp.z ); // the front of the head only
		float dark = 1.0 - smoothstep( 0.5, 0.92, chLum( diffuseColor.rgb ) / max( chLum( under.rgb ), 0.01 ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, under.rgb * vec3( 0.92, 0.80, 0.76 ), lid * dark );
		chLid = lid;
		// Thin skin between brow and lashes is warm, not grey.
		diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.16, 0.98, 0.95 ), uAmount * chBlob( fp, vec3( 0.48, 0.14, 0.0 ), vec3( 0.36, 0.13, 0.9 ) ) );
	}
	chHairColor = diffuseColor.rgb;
	chShift = ( chLum( sqrt( max( diffuseColor.rgb, vec3( 0.0 ) ) ) ) - 0.22 ) * 0.55;
	chSkin = mix( 1.0, smoothstep( uHairLum * 0.65, uHairLum * 1.45, chLum( diffuseColor.rgb ) ), uAmount );
	chSkin = max( chSkin, chLid );
	if ( uTint.r + uTint.g > 0.0 ) {
		// Empty atlas texels beside the hair islands are black: they drew the dark seams.
		vec3 base = max( diffuseColor.rgb, uTint * 0.55 );
		diffuseColor.rgb = mix( diffuseColor.rgb, chStreaks( mix( base, uTint, 0.25 ) ), 1.0 - chSkin );
		chHairColor = diffuseColor.rgb;
	}
	chLips = uAmount * smoothstep( 0.10, 0.24, ( diffuseColor.r - diffuseColor.g ) / max( diffuseColor.r, 0.02 ) - 0.30 ) * chBlob( fp, vec3( 0.0, - 1.02, 0.35 ), vec3( 0.42, 0.16, 0.6 ) );
	// Blood sits close to the surface in the cheeks, nose, ears and around the eyes.
	float blood = chBlob( fp, vec3( 0.52, - 0.55, 0.1 ), vec3( 0.30, 0.26, 0.6 ) ) * 0.75
		+ chBlob( fp, vec3( 0.0, - 0.58, 0.55 ), vec3( 0.22, 0.20, 0.35 ) ) * 0.8
		+ chBlob( fp, vec3( 1.15, - 0.35, - 1.2 ), vec3( 0.28, 0.55, 0.6 ) ) * 0.9
		+ chBlob( fp, vec3( 0.5, - 0.17, 0.2 ), vec3( 0.30, 0.09, 0.5 ) ) * 0.35;
	vec4 chDet = texture2D( uDetail, vMapUv * uDetailScale * 0.17 );
	float mottle = ( chDet.a - 0.5 ) * 0.55;
	blood = ( blood * uAmount + mottle * 0.35 + ( 1.0 - uAmount ) * 0.15 ) * chSkin;
	diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.04, 0.875, 0.855 ), clamp( blood, - 0.4, 1.0 ) );
	diffuseColor.rgb *= 1.0 + mottle * 0.10 * chSkin;
`,
		surface: /* glsl */ `
	{
		normal = normalize( mix( normal, normalize( vShell ), uAmount * ( 1.0 - chSkin ) ) );
		${STRAND}
		vec2 poreUv = vNormalMapUv * uDetailScale;
		float zone = uAmount * ( chBlob( fp, vec3( 0.0, 0.75, 0.1 ), vec3( 0.55, 0.42, 0.7 ) ) + chBlob( fp, vec3( 0.0, - 0.45, 0.5 ), vec3( 0.20, 0.45, 0.5 ) ) + 0.5 * chBlob( fp, vec3( 0.0, - 1.6, 0.2 ), vec3( 0.3, 0.2, 0.5 ) ) );
		vec4 pore = texture2D( uDetail, poreUv );
		normal = chDetailNormal( normal, tbn, poreUv, 0.60 * chSkin * ( 1.0 - 0.7 * chLips ) * ( 1.0 - 0.6 * chLid ) );
		diffuseColor.rgb *= 1.0 - 0.22 * chSkin * saturate( 0.78 - pore.b );
		// Averaged slopes disappear with distance; the roughness keeps the lost width of the highlight.
		roughnessFactor = mix( 0.66, 0.40, saturate( zone ) );
		roughnessFactor = mix( roughnessFactor, 0.38, chLips );
		roughnessFactor += ( 0.72 - pore.b ) * 0.32 + ( chDet.a - 0.5 ) * 0.24;
		roughnessFactor = mix( 0.82, clamp( roughnessFactor, 0.3, 0.8 ), chSkin );
	}
`,
		light: /* glsl */ `
#if defined( RE_IndirectDiffuse )
	{
		// Same transport under pure irradiance: the band that turns away from the ceiling receives red light from its lit neighbours.
		float up = inverseTransformDirection( nonPerturbedNormal, viewMatrix ).y;
		vec3 bleed = vec3( 0.10, 0.0, - 0.025 ) * exp( - pow2( ( up + 0.12 ) / 0.42 ) ) * chSkin;
		// Nostrils, mouth line and lid creases: deep folds fill with red, never with grey.
		vec3 fold = pow( vec3( 1.0 - 0.45 * uAmount * chBlob( fp, vec3( 0.13, - 0.74, 0.42 ), vec3( 0.10, 0.07, 0.4 ) ) ), vec3( 0.6, 1.1, 1.2 ) );
		irradiance *= ( 1.0 + bleed ) * fold;
		iblIrradiance *= ( 1.0 + bleed ) * fold;
	}
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && defined( ENVMAP_TYPE_CUBE_UV )
	radiance = mix( radiance, getIBLRadiance( geometryViewDir, geometryNormal, material.roughness * 0.58 ), 0.22 ) * mix( 0.04, 1.0, chSkin );
#endif
`,
		finish: /* glsl */ `
#if defined( RE_IndirectDiffuse )
	if ( chSkin < 0.99 ) {
		${hairCeiling("( 1.0 - chSkin ) * 0.55")}
	}
	{
		// Oil on nose, forehead and lower lip mirrors the lit ceiling as a broad soft highlight; dry cheeks hardly do.
		vec3 up = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
		float c = saturate( dot( reflect( - geometryViewDir, geometryNormal ), up ) );
		float oil = 1.0 - smoothstep( 0.38, 0.66, material.roughness );
		float fr = 0.028 + 0.972 * pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 5.0 );
		vec3 lamp = ( irradiance + iblIrradiance * PI ) * RECIPROCAL_PI;
		reflectedLight.indirectSpecular += lamp * fr * chSkin * mix( 0.5, 2.6, oil ) * pow( c, mix( 4.0, 14.0, oil ) );
	}
#endif
`,
	},
	hair: {
		pars: /* glsl */ `
${HAIR_PARS}void RE_Direct_Hair( ${RE_ARGS} ) {
	float nl = dot( geometryNormal, directLight.direction );
	float soft = saturate( nl * 0.62 + 0.38 );
	reflectedLight.directDiffuse += soft * soft * directLight.color * BRDF_Lambert( material.diffuseContribution );
	reflectedLight.directSpecular += saturate( nl * 1.4 + 0.15 ) * directLight.color * chHairSpec( geometryNormal, geometryViewDir, directLight.direction, 1.0 );
}
#undef RE_Direct
#define RE_Direct RE_Direct_Hair
`,
		albedo: /* glsl */ `
	if ( diffuseColor.a < 0.06 ) discard;
	diffuseColor.rgb = max( diffuseColor.rgb, uTint * 0.4 ) * vec3( 1.10, 1.0, 0.86 ) * uHairGain;
	chHairColor = diffuseColor.rgb;
	chShift = ( chLum( sqrt( max( diffuseColor.rgb, vec3( 0.0 ) ) ) ) - 0.22 ) * 0.55;
`,
		surface: /* glsl */ `
	{
		normal = normalize( mix( normal, normalize( vShell ), 0.85 ) );
		${STRAND}
		roughnessFactor = 0.78;
	}
`,
		light: /* glsl */ `
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
	radiance *= 0.12;
#endif
`,
		finish: /* glsl */ `
#if defined( RE_IndirectDiffuse )
	{
		${hairCeiling("1.0")}
	}
#endif
`,
	},
	eyes: {
		pars: /* glsl */ `
float chCornea = 0.0;
float chLidShade = 1.0;
uniform float uLid;
varying vec3 vEyeWorld;
`,
		albedo: /* glsl */ `
	vec3 eye = ( vFace - vec3( sign( vFace.x ) * 0.5, 0.0, 0.0 ) ) / 0.19;
	float rim = length( eye.xy );
	chCornea = 1.0 - smoothstep( 0.44, 0.56, rim );
	// The lids and lashes shade the ball: most from above, then toward both corners.
	// The edge moves with gaze and blink. Right below it lies the dark line of lashes and wet lid.
	float below = uLid - 0.12 * eye.x * eye.x - eye.y;
	chLidShade = ( 1.0 - 0.42 * exp( - max( below, 0.0 ) / 0.20 ) ) * ( 1.0 - 0.72 * exp( - pow2( max( below, 0.0 ) / 0.085 ) ) ) * ( 1.0 - 0.30 * smoothstep( - 0.25, - 0.7, eye.y ) ) * ( 1.0 - 0.22 * smoothstep( 0.45, 1.0, abs( eye.x ) ) );
	// The painted ball turns brown behind the visible part; a side glance must still show white.
	diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.60, 0.545, 0.52 ), smoothstep( 0.60, 0.80, rim ) );
	vec3 sclera = vec3( 0.52, 0.475, 0.445 ) * mix( vec3( 1.0 ), vec3( 1.0, 0.86, 0.83 ), smoothstep( 0.6, 1.05, abs( eye.x ) ) );
	diffuseColor.rgb *= mix( sclera, mix( vec3( 1.0, 0.94, 0.88 ), vec3( 0.35 ), 1.0 - smoothstep( 0.14, 0.22, rim ) ), chCornea );
	diffuseColor.rgb *= 1.0 - 0.35 * exp( - pow2( ( rim - 0.50 ) / 0.06 ) );
	// The wet lid margin and the lashes in front of the ball: dark whatever the light does.
	diffuseColor.rgb *= 1.0 - 0.55 * exp( - pow2( max( below, 0.0 ) / 0.08 ) );
`,
		surface: /* glsl */ `
	roughnessFactor = mix( 0.24, 0.06, chCornea );
`,
		light: /* glsl */ `
#if defined( RE_IndirectDiffuse )
	irradiance *= pow( vec3( chLidShade ), vec3( 0.85, 1.0, 1.05 ) );
	iblIrradiance *= pow( vec3( chLidShade ), vec3( 0.85, 1.0, 1.05 ) );
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
	radiance *= mix( chLidShade, 1.0, 0.25 ) * mix( 0.45, 1.0, chCornea );
#endif
`,
		finish: /* glsl */ `
	reflectedLight.directDiffuse *= chLidShade;
`,
	},
	fabric: {
		pars: "float chCloth = 1.0;\nfloat chShirt = 0.0;\n",
		albedo: /* glsl */ `
	{
		float l = chLum( diffuseColor.rgb );
		// One atlas holds suit, shirt, tie and bare legs. Skin is warm and bright, cotton is bright and neutral.
		float warm = ( diffuseColor.r - diffuseColor.b ) / max( diffuseColor.r, 0.02 );
		float bare = smoothstep( 0.45, 0.58, warm ) * smoothstep( 0.14, 0.24, l );
		chShirt = smoothstep( 0.20, 0.38, l ) * ( 1.0 - bare );
		chCloth = 1.0 - bare;
		float suit = ( 1.0 - smoothstep( 0.10, 0.24, l ) ) * chCloth;
		// Keep the painted folds, replace the near-black base with the dyed wool of this person.
		vec3 dyed = uTint * ( 0.68 + 0.32 * min( l / 0.022, 2.2 ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, dyed, suit * uAmount );
		diffuseColor.rgb = mix( diffuseColor.rgb, min( diffuseColor.rgb * 1.05, vec3( 0.74, 0.74, 0.72 ) ), chShirt );
		vec4 cloth = texture2D( uDetail, vMapUv * uDetailScale );
		float cloud = texture2D( uDetail, vMapUv * 5.0 ).a - 0.5;
		diffuseColor.rgb *= 1.0 + chCloth * ( ( cloth.b - 0.58 ) * mix( 0.85, 0.25, chShirt ) + cloud * 0.05 * ( 1.0 - chShirt ) );
	}
`,
		surface: /* glsl */ `
	normal = chDetailNormal( normal, tbn, vNormalMapUv * uDetailScale, mix( 0.55, 0.22, chShirt ) * chCloth );
	roughnessFactor = mix( 0.58, mix( 0.92, 0.80, chShirt ), chCloth );
`,
		light: "",
		finish: "",
	},
};

/** Insert `code` after the chunk include. Returns null if the chunk is not there. */
function after(src: string, chunk: string, code: string): string | null {
	const token = `#include <${chunk}>`;
	const i = src.indexOf(token);
	if (i < 0) return null;
	return `${src.slice(0, i + token.length)}\n${code}\n${src.slice(i + token.length)}`;
}

function buildFragment(source: string, kind: CharacterMaterialKind): string | null {
	const k = SOURCES[kind];
	let out: string | null = source;
	for (const [chunk, code] of [
		["lights_physical_pars_fragment", FRAG_PARS + k.pars],
		["map_fragment", k.albedo],
		["normal_fragment_maps", k.surface],
		["lights_fragment_maps", k.light],
		["lights_fragment_end", k.finish],
	] as const) {
		out = out && after(out, chunk, code);
	}
	return out;
}

function buildVertex(source: string, kind: CharacterMaterialKind): string | null {
	const eyes = kind === "eyes";
	let out = after(source, "common", `varying vec3 vFace;\nuniform mat4 uFace;\nuniform vec3 uForward;\n${eyes ? "varying vec3 vEyeWorld;" : ""}`);
	out = out && after(out, "begin_vertex", "vFace = ( uFace * vec4( position, 1.0 ) ).xyz;");
	if (kind === "skin" || kind === "hair") {
		// Hair falls away from the crown. Solved per vertex in the bind pose, then skinned like the normal.
		out = out && `#define CH_STRAND\nvarying vec3 vStrand;\nvarying vec3 vShell;\nuniform vec3 uCrown;\n${out}`;
		out = out && after(out, "defaultnormal_vertex", `
	{
		vec3 fall = position - uCrown;
		fall = normalize( fall - normal * dot( fall, normal ) + vec3( 0.0, 1e-5, 0.0 ) );
	#ifdef USE_SKINNING
		fall = ( bindMatrixInverse * ( skinMatrix * ( bindMatrix * vec4( fall, 0.0 ) ) ) ).xyz;
	#endif
		vStrand = ( modelViewMatrix * vec4( fall, 0.0 ) ).xyz;
		// Normal of a smooth head form. Hair cards stand upright on the skull; with their own normals they turn black next to the lit scalp.
		vec3 shell = ( uFace * vec4( position, 1.0 ) ).xyz - vec3( 0.0, 0.25, - 1.35 );
		shell = transpose( mat3( uFace ) ) * ( vec3( shell.x, max( shell.y, - 0.25 ), shell.z ) / vec3( 1.5, 2.1, 2.3 ) );
	#ifdef USE_SKINNING
		shell = ( bindMatrixInverse * ( skinMatrix * ( bindMatrix * vec4( shell, 0.0 ) ) ) ).xyz;
	#endif
		vShell = ( modelViewMatrix * vec4( shell, 0.0 ) ).xyz;
	}`);
	}
	if (eyes) {
		// The cornea is a tighter sphere than the ball, so its normals turn faster inside the limbus.
		out = out && after(out, "beginnormal_vertex", `
	{
		float c = dot( normalize( objectNormal ), uForward );
		objectNormal = normalize( objectNormal + ( objectNormal - uForward * c ) * 0.55 * smoothstep( 0.80, 0.90, c ) );
	}`);
		out = out && after(out, "project_vertex", "vEyeWorld = ( inverse( viewMatrix ) * vec4( mvPosition.xyz, 1.0 ) ).xyz;");
	}
	return out;
}

export function classifyMaterial(name: string): CharacterMaterialKind | "glasses" | "shoes" | null {
	const n = name.toLowerCase();
	if (n.includes("opacity") || n.includes("hair")) return "hair";
	if (n.includes("glasses")) return "glasses";
	if (n.includes("eye")) return "eyes";
	if (n.includes("head") || n.includes("face") || n.includes("hand") || n.includes("scalp") || n.includes("skin")) return "skin";
	if (n.includes("shoe")) return "shoes";
	return n.includes("body") ? "fabric" : null;
}

const luminance = new WeakMap<THREE.Texture, number>();

/** Alpha weighted linear mean of a colour texture; 0 if the image cannot be read. */
function meanLuminance(tex: THREE.Texture): number {
	const known = luminance.get(tex);
	if (known !== undefined) return known;
	let mean = 0;
	try {
		const c = document.createElement("canvas");
		c.width = c.height = 32;
		const ctx = c.getContext("2d", { willReadFrequently: true })!;
		ctx.drawImage(tex.image as CanvasImageSource, 0, 0, 32, 32);
		const d = ctx.getImageData(0, 0, 32, 32).data;
		let weight = 0;
		for (let i = 0; i < d.length; i += 4) {
			const a = d[i + 3]! / 255;
			mean += a * (0.2126 * (d[i]! / 255) ** 2.2 + 0.7152 * (d[i + 1]! / 255) ** 2.2 + 0.0722 * (d[i + 2]! / 255) ** 2.2);
			weight += a;
		}
		mean = weight > 0 ? mean / weight : 0;
	} catch {}
	luminance.set(tex, mean);
	return mean;
}

/** Locate the face in the bind pose. Every rig shares the bone names, not the proportions. */
export function measureFaceFrame(modelRoot: THREE.Object3D): FaceFrame | null {
	let mesh: THREE.SkinnedMesh | null = null;
	modelRoot.traverse((o) => { if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh; });
	const skinned = mesh as THREE.SkinnedMesh | null;
	if (!skinned) return null;
	const { bones, boneInverses } = skinned.skeleton;
	const at = (name: string) => {
		const i = bones.findIndex((b) => b.name.replace(/[\s_]+/g, "_").toLowerCase() === name);
		if (i < 0) return null;
		const toMesh = skinned.bindMatrix.clone().invert().multiply(boneInverses[i]!.clone().invert());
		return new THREE.Vector3().setFromMatrixPosition(toMesh);
	};
	const l = at("bip01_leye");
	const r = at("bip01_reye");
	const neck = at("bip01_neck");
	const spine = at("bip01_spine1");
	if (!l || !r || !neck || !spine) return null;
	const unit = l.distanceTo(r);
	if (unit < 1e-6) return null;
	const x = l.clone().sub(r).normalize();
	const up = neck.sub(spine);
	// The neck leans forward; the side axis and the dominant world axis of the bind pose give a clean upright frame.
	const y = Math.abs(up.y) >= Math.abs(up.z) ? new THREE.Vector3(0, Math.sign(up.y), 0) : new THREE.Vector3(0, 0, Math.sign(up.z));
	y.addScaledVector(x, -y.dot(x)).normalize();
	const z = new THREE.Vector3().crossVectors(x, y);
	const matrix = new THREE.Matrix4()
		.makeBasis(x.clone().multiplyScalar(unit), y.clone().multiplyScalar(unit), z.clone().multiplyScalar(unit))
		.setPosition(l.clone().add(r).multiplyScalar(0.5))
		.invert();
	let hairMap: THREE.Texture | null = null;
	modelRoot.traverse((o) => {
		const mats = (o as THREE.Mesh).isMesh ? [(o as THREE.Mesh).material].flat() : [];
		for (const m of mats) if (/opacity/i.test(m.name)) hairMap = (m as THREE.MeshStandardMaterial).map ?? hairMap;
	});
	// Dark hair is far below any skin tone. Fair hair is not: its own mean brightness sets the limit.
	const mean = hairMap ? meanLuminance(hairMap) : 0;
	return { matrix, forward: z, crown: new THREE.Vector3(0, 1.75, -1.35).applyMatrix4(matrix.clone().invert()), hairLum: mean > 0.1 ? mean * 1.25 : 0.055, hairColor: new THREE.Color(0, 0, 0), hairGain: 1 };
}

const failed = new Set<string>();
const IDENTITY = new THREE.Matrix4();
const FORWARD = new THREE.Vector3(0, 0, 1);

/** Patch one cloned material. Never call it on a material that the GLTF cache still shares. */
export function enhanceCharacterMaterial(
	mat: THREE.MeshStandardMaterial,
	kind: CharacterMaterialKind,
	face: FaceFrame | null,
	tint: THREE.Color,
	tintAmount: number,
): void {
	if (failed.has(kind)) return;
	// Pores and weave need the tangent frame of the normal map; the face-anchored kinds need the frame of the head.
	if ((kind === "skin" || kind === "fabric") && !mat.normalMap) return;
	if (!mat.map || ((kind === "eyes" || kind === "hair") && !face)) return;
	const isHead = kind === "skin" && /head|face|scalp/i.test(mat.name) && Boolean(face);
	const phys = mat as THREE.MeshPhysicalMaterial;
	if (phys.isMeshPhysicalMaterial) {
		// The exported sheen is pure white at full strength, which paints every suit pale grey.
		if (kind === "fabric") {
			phys.sheenColor.copy(tint).lerp(new THREE.Color(0.5, 0.5, 0.5), 0.35).multiplyScalar(0.2);
			phys.sheenRoughness = 0.42;
			phys.specularIntensity = 0.45;
		} else {
			phys.sheen = 0;
			phys.specularIntensity = kind === "skin" ? 0.72 : kind === "hair" ? 0.35 : 0.65;
		}
	}
	if (kind === "eyes") mat.color.setScalar(1);
	if (kind === "skin") mat.normalScale.setScalar(isHead ? 0.85 : 0.9);
	const detail = kind === "fabric" ? (weave ??= bakeWeave()) : (pores ??= bakePores());
	const uniforms: Record<string, THREE.IUniform> = {
		uDetail: { value: detail },
		uDetailScale: { value: kind === "fabric" ? 95 : isHead ? 26 : 20 },
		uTint: { value: kind === "hair" || isHead ? face!.hairColor.clone() : kind === "skin" ? new THREE.Color(0, 0, 0) : tint.clone() },
		uHairGain: { value: face?.hairGain ?? 1 },
		uLid: { value: 0.45 },
		uAmount: { value: kind === "fabric" ? tintAmount : isHead ? 1 : 0 },
		uFace: { value: face?.matrix ?? IDENTITY },
		uForward: { value: face?.forward ?? FORWARD },
		uCrown: { value: face?.crown ?? FORWARD },
		uHairLum: { value: isHead ? face!.hairLum : 0 },
	};
	if (kind === "eyes") mat.userData.uLid = uniforms.uLid;
	const previous = mat.onBeforeCompile;
	const previousKey = Object.prototype.hasOwnProperty.call(mat, "customProgramCacheKey") ? mat.customProgramCacheKey.call(mat) : previous.toString();
	mat.onBeforeCompile = (shader, renderer) => {
		previous.call(mat, shader, renderer);
		const strand = kind === "skin" || kind === "hair" ? "#define CH_STRAND\n" : "";
		const body = buildFragment(shader.fragmentShader, kind);
		const fragment = body && strand + body;
		const vertex = buildVertex(shader.vertexShader, kind);
		if (!fragment || !vertex) {
			failed.add(kind);
			console.warn(`[office] ${kind} shading is off: three.js chunk layout changed`);
			return;
		}
		Object.assign(shader.uniforms, uniforms);
		shader.fragmentShader = fragment;
		shader.vertexShader = vertex;
	};
	mat.customProgramCacheKey = () => `${previousKey}|character-${kind}-5`;
}
