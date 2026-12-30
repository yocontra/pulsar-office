/**
 * Mean albedo of every large surface, linear RGB, for the light bake. The materials use the same numbers as `color`,
 * and the surface shaders multiply them by a factor whose mean is 1, so bounced light matches what the eye sees.
 */
export type SurfaceAlbedoKind =
	| "wall"
	| "ceilingTile"
	| "ceilingGrid"
	| "lightLens"
	| "roomCarpet"
	| "bossCarpet"
	| "corridorCarpet"
	| "terrazzo"
	| "darkTerrazzo"
	| "baseboard"
	| "walnut"
	| "brass"
	| "aluminium"
	| "planter"
	| "foliage";

export const SURFACE_ALBEDO: Record<SurfaceAlbedoKind, readonly [number, number, number]> = {
	wall: [0.74, 0.76, 0.73],
	ceilingTile: [0.74, 0.745, 0.715],
	ceilingGrid: [0.76, 0.77, 0.75],
	lightLens: [0.82, 0.83, 0.82],
	roomCarpet: [0.022, 0.066, 0.043],
	bossCarpet: [0.016, 0.055, 0.037],
	corridorCarpet: [0.33, 0.385, 0.345],
	terrazzo: [0.55, 0.545, 0.515],
	darkTerrazzo: [0.05, 0.058, 0.058],
	baseboard: [0.033, 0.036, 0.035],
	walnut: [0.256, 0.143, 0.082],
	brass: [0.6, 0.43, 0.18],
	aluminium: [0.6, 0.61, 0.61],
	planter: [0.62, 0.6, 0.54],
	foliage: [0.045, 0.115, 0.04],
};
