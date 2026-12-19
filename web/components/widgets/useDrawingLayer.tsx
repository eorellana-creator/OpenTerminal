"use client";

import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { DrawingController, type Bar, type DrawingActions, type DrawingContext } from "../../lib/drawingController";
import { useChartDrawings, useDrawings, type Tool } from "../../store/drawings";
import { DrawingSettings, DrawingToolbar } from "./DrawingToolbar";

/** Inverse of toLocalTime (exact except within an hour of a DST change). */
const fromLocalTime = (t: number) => t + new Date(t * 1000).getTimezoneOffset() * 60;
const toLocalTime = (t: number) => t - new Date(t * 1000).getTimezoneOffset() * 60;

/** Price with as many decimals as its size calls for. */
export const fmtPriceAuto = (p: number) => {
  const a = Math.abs(p);
  const digits = a >= 1000 ? 2 : a >= 10 ? 3 : a >= 1 ? 4 : 5;
  return p.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

const fmtChartTime = (chartTime: number, intraday: boolean) => {
  const iso = new Date(chartTime * 1000).toISOString();
  return intraday ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso.slice(0, 10);
};

/**
 * Drawings (Fibonacci, long/short positions, lines) on a lightweight-charts
 * chart: the left toolbar, the settings panel and the controller on the price
 * series. Drawings are stored per `chartKey`.
 *
 * `bars` are the bars on the chart with chart (display) times; on `intraday`
 * charts those are the viewer's local wall-clock times.
 *
 * Call `attach` in the effect that builds the chart (it returns the cleanup),
 * and put `toolbar` left of the chart and `settings` inside its box.
 */
export function useDrawingLayer({ chartKey, bars, intraday, onOpenSettings, extraTools }: {
  chartKey: string;
  bars: Bar[];
  intraday: boolean;
  /** Called when a drawing's settings open (e.g. to close other panels). */
  onOpenSettings?: () => void;
  /** More toolbar buttons under the drawing ones. */
  extraTools?: React.ReactNode;
}) {
  const [tool, setTool] = useState<Tool | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const drawings = useChartDrawings(chartKey);
  const hidden = useDrawings((s) => !!s.hidden[chartKey]);
  const defaults = useDrawings((s) => s.defaults);
  const account = useDrawings((s) => s.account);
  const add = useDrawings((s) => s.add);
  const update = useDrawings((s) => s.update);
  const remove = useDrawings((s) => s.remove);
  const ctlRef = useRef<DrawingController | null>(null);

  // What the controller reads (always the latest), and what it can do.
  const ctxRef = useRef<DrawingContext | null>(null);
  ctxRef.current = {
    drawings, tool, selected, hidden, defaults, account,
    candles: bars,
    toReal: intraday ? fromLocalTime : (t) => t,
    toChart: intraday ? toLocalTime : (t) => t,
    fmtPrice: fmtPriceAuto,
    fmtTime: (t) => fmtChartTime(intraday ? toLocalTime(t) : t, intraday),
  };
  const openSettingsRef = useRef(onOpenSettings);
  openSettingsRef.current = onOpenSettings;
  const actRef = useRef<DrawingActions | null>(null);
  actRef.current = {
    add: (d) => add(chartKey, d),
    update: (id, patch) => update(chartKey, id, patch),
    remove: (id) => remove(chartKey, id),
    select: setSelected,
    toolDone: () => setTool(null),
    openSettings: (id) => {
      setSelected(id);
      openSettingsRef.current?.();
      setSettingsId(id);
    },
  };

  /** Hook the drawings to a chart's price series; returns the cleanup. */
  const attach = (chart: IChartApi, series: ISeriesApi<SeriesType>, el: HTMLElement) => {
    const ctl = new DrawingController(chart, series, el, () => ctxRef.current!, {
      add: (d) => actRef.current!.add(d),
      update: (id, p) => actRef.current!.update(id, p),
      remove: (id) => actRef.current!.remove(id),
      select: (id) => actRef.current!.select(id),
      toolDone: () => actRef.current!.toolDone(),
      openSettings: (id) => actRef.current!.openSettings(id),
    });
    ctlRef.current = ctl;
    return () => {
      ctl.destroy();
      if (ctlRef.current === ctl) ctlRef.current = null;
    };
  };
  /** Redraw after the chart's data changed. */
  const refresh = () => ctlRef.current?.refresh();

  useEffect(() => {
    ctlRef.current?.refresh();
  }, [drawings, selected, tool, hidden, account]);

  // Another symbol: nothing of the old one stays selected or half-placed.
  useEffect(() => {
    setTool(null);
    setSelected(null);
    setSettingsId(null);
  }, [chartKey]);
  // A deleted drawing can't stay selected or open.
  const selectedObj = drawings.find((d) => d.id === selected) ?? null;
  const settingsObj = drawings.find((d) => d.id === settingsId) ?? null;
  useEffect(() => {
    if (selected && !selectedObj) setSelected(null);
    if (settingsId && !settingsObj) setSettingsId(null);
  }, [selected, selectedObj, settingsId, settingsObj]);

  const toolbar = (
    <DrawingToolbar
      chartKey={chartKey}
      tool={tool}
      onTool={(t) => {
        setTool(t);
        if (t) setSelected(null);
      }}
      selected={selected}
      onSelect={setSelected}
      extra={extraTools}
      onSettings={() => {
        if (!selected) return;
        if (settingsId !== selected) openSettingsRef.current?.();
        setSettingsId(settingsId === selected ? null : selected);
      }}
    />
  );
  const settings = settingsObj ? (
    <DrawingSettings chartKey={chartKey} drawing={settingsObj} onClose={() => setSettingsId(null)} />
  ) : null;

  return { attach, refresh, toolbar, settings, closeSettings: () => setSettingsId(null) };
}
