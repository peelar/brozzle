declare module "*manifest.json" {
	const manifest: Record<string, { chunks: string[]; gzip: boolean; policy: string; type: string; etag: string }>;
	export default manifest;
}
