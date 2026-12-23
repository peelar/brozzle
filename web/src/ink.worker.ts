// Draws a design off the page, where starting WebGL would hold up somebody who is typing already.
import { createInkViewer, type Shape, type View } from "./ink-viewer.ts";

let viewer: ReturnType<typeof createInkViewer> | undefined;
/** The model comes first, and the answer says whether it can be drawn here. Every view after it is answered with its picture. */
self.onmessage = ({ data }: MessageEvent<Shape | View>) => {
	if ("stl" in data) {
		try {
			viewer = createInkViewer(data);
		} catch {
			// The page tries it then.
		}
		postMessage(!!viewer);
	} else if (viewer) {
		const picture = viewer.draw(data);
		postMessage(picture, { transfer: [picture] });
	}
};
