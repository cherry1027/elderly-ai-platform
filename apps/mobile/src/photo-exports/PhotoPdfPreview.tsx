import type { Language } from '../i18n';
import type { RealScope } from '../real-ai/api';
import type { Photo } from '../photos/client';
import type { createPhotoFixture } from '../photos/fixture.web';
export interface PhotoPdfPreviewProps {language:Language;scope:RealScope;photos:Photo[];photoSource:ReturnType<typeof createPhotoFixture>;blocked?:boolean;reviewKey?:string;reviewText?:string;pendingReview?:boolean;readReviewState?:()=>{key:string;text:string;pending:boolean};onReview?:()=>void;onLocked?:(v:boolean)=>void}
/** The opt-in browser demonstration does not alter native M1 PDF handling. */
export default function PhotoPdfPreview(_props:PhotoPdfPreviewProps):null{return null;}
