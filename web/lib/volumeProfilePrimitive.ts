import type {
  IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time,
} from "lightweight-charts";
import type { VolumeProfile } from "./orderflow";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export type ProfileStyle = {
  buyColor: string;
  sellColor: string;
  pocColor: string;
  /** Share of the pane's width the longest row takes (0–1). */
  width: number;
};

/**
 * Draws a volume profile against the right edge of the price pane: one row
 * per price band, split into market buys and market sells, the value area
 * brighter than the rest, plus POC / VAH / VAL lines across the pane.
 */
export class VolumeProfilePrimitive implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private profile: VolumeProfile | null = null;
  private readonly view: IPrimitivePaneView;

  constructor(private style: ProfileStyle) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.view = { zOrder: () => "bottom", renderer: () => (this.profile ? renderer : null) };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<SeriesType>;
    this.requestUpdate = p.requestUpdate;
  }

  detached() {
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews() {
    return [this.view];
  }

  setProfile(profile: VolumeProfile | null) {
    this.profile = profile;
    this.requestUpdate?.();
  }

  private draw(target: Target) {
    const vp = this.profile;
    const series = this.series;
    if (!vp || !series) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const { buyColor, sellColor, pocColor, width } = this.style;
      let max = 0;
      for (let r = 0; r < vp.buy.length; r++) max = Math.max(max, vp.buy[r] + vp.sell[r]);
      if (max <= 0) return;
      const maxW = mediaSize.width * width;
      const right = mediaSize.width;
      const y = (price: number) => series.priceToCoordinate(price);

      for (let r = 0; r < vp.buy.length; r++) {
        const yTop = y(vp.low + (r + 1) * vp.step);
        const yBot = y(vp.low + r * vp.step);
        if (yTop === null || yBot === null) continue;
        const top = Math.min(yTop, yBot);
        const h = Math.max(1, Math.abs(yBot - yTop) - 1);
        if (top > mediaSize.height || top + h < 0) continue;
        const inValue = r >= vp.val && r <= vp.vah;
        ctx.globalAlpha = r === vp.poc ? 0.9 : inValue ? 0.55 : 0.25;
        const wBuy = (vp.buy[r] / max) * maxW;
        const wSell = (vp.sell[r] / max) * maxW;
        // Sells on the outside (right), buys stacked to their left.
        ctx.fillStyle = sellColor;
        ctx.fillRect(right - wSell, top, wSell, h);
        ctx.fillStyle = buyColor;
        ctx.fillRect(right - wSell - wBuy, top, wBuy, h);
      }
      ctx.globalAlpha = 1;

      const hline = (price: number, color: string, dash: number[], label: string) => {
        const yy = y(price);
        if (yy === null) return;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(yy) + 0.5);
        ctx.lineTo(right, Math.round(yy) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.font = "10px monospace";
        ctx.fillText(label, 4, yy - 3);
      };
      hline(vp.low + (vp.poc + 0.5) * vp.step, pocColor, [], "POC");
      hline(vp.low + (vp.vah + 1) * vp.step, pocColor + "99", [4, 4], "VAH");
      hline(vp.low + vp.val * vp.step, pocColor + "99", [4, 4], "VAL");
    });
  }
}
