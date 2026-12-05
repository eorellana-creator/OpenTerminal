"use client";

import { useEffect } from "react";
import TopBar from "./TopBar";
import Sidebar from "./Sidebar";
import Workspace from "./Workspace";
import CommandPalette from "./CommandPalette";
import WeltradeWorkspace from "./WeltradeWorkspace";
import WeltradeSidebar from "./WeltradeSidebar";
import AggrWorkspace from "./AggrWorkspace";
import BacktestSidebar from "./BacktestSidebar";
import BacktestWorkspace from "./BacktestWorkspace";
import { useTerminal } from "../store/terminal";
import { useWorkspaces, type TabKey } from "../store/workspaces";

const TABS: { key: TabKey; label: string }[] = [
  { key: "markets", label: "MERCADOS" },
  { key: "weltrade", label: "WELTRADE SINTÉTICOS" },
  { key: "aggr", label: "TRADES AGREGADOS" },
  { key: "backtest", label: "BACKTESTING" },
];

export default function Terminal() {
  const setCommandOpen = useTerminal((s) => s.setCommandOpen);
  const addWidget = useTerminal((s) => s.addWidget);
  const tab = useWorkspaces((s) => s.tab);
  const setTab = useWorkspaces((s) => s.setTab);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen(true);
        return;
      }
      // Alt+number adds market widgets, so it only applies on that tab.
      if (e.altKey && tab === "markets") {
        const map: Record<string, () => void> = {
          "1": () => addWidget("chart"),
          "2": () => addWidget("quote"),
          "3": () => addWidget("news"),
          "4": () => addWidget("screener"),
          "5": () => addWidget("heatmap"),
          "6": () => addWidget("crypto"),
          "7": () => addWidget("options"),
          "8": () => addWidget("portfolio"),
          "9": () => addWidget("ai"),
        };
        const fn = map[e.key];
        if (fn) {
          e.preventDefault();
          fn();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen, addWidget, tab]);

  return (
    <div className="flex flex-col h-screen">
      <TopBar />
      <nav className="workspace-tabs">
        {TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
            {t.label}
          </button>
        ))}
      </nav>
      {/* Only the visible tab is mounted, so hidden charts don't keep polling (or streaming). */}
      {tab === "aggr" ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <AggrWorkspace />
        </div>
      ) : tab === "backtest" ? (
        <div className="flex flex-1 overflow-hidden">
          <BacktestSidebar />
          <main className="flex-1 min-w-0 overflow-hidden">
            <BacktestWorkspace />
          </main>
        </div>
      ) : tab === "markets" ? (
        <div className="flex flex-1 overflow-hidden">
          <Sidebar />
          <main className="flex-1 overflow-auto">
            <Workspace />
          </main>
        </div>
      ) : (
        <div className="flex flex-1 overflow-hidden">
          <WeltradeSidebar />
          <main className="flex-1 overflow-auto">
            <WeltradeWorkspace />
          </main>
        </div>
      )}
      <CommandPalette />
    </div>
  );
}
