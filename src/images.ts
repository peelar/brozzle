import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createNodePiImages } from "@earendil-works/pi-durable/images/pi-images/node";

export const images = await createNodePiImages({ worker: false });
export const fitImages = createFitImagesExtension(images);
