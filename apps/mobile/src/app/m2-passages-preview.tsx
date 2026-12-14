import PassagePreview, { isPassagePreview } from '../passages/PassagePreview';
/** Not an activation path on a hosted pilot or native build. */
export default function PassagePreviewRoute() { return isPassagePreview() ? <PassagePreview /> : null; }
