import { KEEPER_NAME } from './script';

export interface OverlayState {
  banner: { text: string; tone: string; id: number } | null;
  hint: boolean;
  line: { text: string; id: number } | null; // what the keeper says, shown as a subtitle
}
export const emptyOverlay: OverlayState = { banner: null, hint: false, line: null };

/** HTML on top of the canvas: result banner, keeper subtitle and the swipe hint. */
export default function Overlay({ banner, hint, line }: OverlayState) {
  return (
    <>
      {banner && <div key={`banner-${banner.id}`} className={`banner3d ${banner.tone}`}>{banner.text}</div>}
      {hint && <div className="hint3d"><span className="swipe" aria-hidden="true" />Svep snabbt uppåt mot målet!</div>}
      {line && <p key={line.id} className="sub3d" aria-live="polite"><b>{KEEPER_NAME}:</b> {line.text}</p>}
    </>
  );
}
