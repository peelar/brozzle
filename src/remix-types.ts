export type Hole = { x: number; y: number; diameter: number };
export type MeshReport = {
	triangles: number;
	closed: boolean;
	size: [number, number, number];
	duplicates: number;
	degenerate: number;
	flipped: number;
	openEdges: number;
	nonManifold: number;
	canRepair: boolean;
	holes: Hole[];
	plate?: { x: number; y: number; width: number; depth: number; thickness: number };
};
export type RemixTarget = { design: string; version: number } | { stl: string };
export type RemixRequest = RemixTarget & {
	operation: "repair" | "scale" | "hole";
	percent?: number;
	hole?: number;
	x?: number;
	y?: number;
	diameter?: number;
};
export type RemixPreview = { stl: string; hash: string; report: MeshReport; note: string };
export type RemixSave = RemixRequest & { hash: string; name: string; request: string };
