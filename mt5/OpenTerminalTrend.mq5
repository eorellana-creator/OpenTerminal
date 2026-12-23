//+------------------------------------------------------------------+
//|                                           OpenTerminalTrend.mq5  |
//| Seguimiento de tendencia para los índices de régimen de Weltrade |
//| (TrendX, BreakX, SwitchX). Reglas iguales a las del backtest:     |
//|   - EMA 20/50: entra al cruce, sale en el cruce contrario.        |
//|   - Donchian 20/10: entra cuando el cierre rompe el máximo/mínimo |
//|     de los 20 cierres anteriores; sale cuando el cierre rompe el  |
//|     mínimo/máximo de los 10 anteriores.                           |
//|   - Stop inicial 2 x ATR(14) de la vela de la señal.             |
//|   - TP a R x el stop inicial (InpRR; 0 = sin TP, solo la salida). |
//|   - Breakeven: SL a la entrada al llegar a 1R de beneficio.       |
//|   - Todo se decide al cierre de la vela; una posición a la vez.   |
//| Pensado para M5: TrendX 1200 y SwitchX 1800 -> EMA;               |
//|                  BreakX 1800 -> Donchian.                         |
//+------------------------------------------------------------------+
#property copyright "OpenTerminal"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

enum OT_STRAT
  {
   OT_STRAT_AUTO     = 0, // Automática por símbolo (BreakX = Donchian, resto = EMA)
   OT_STRAT_EMA      = 1, // Cruce de EMA rápida/lenta
   OT_STRAT_DONCHIAN = 2  // Ruptura de canal Donchian
  };

input OT_STRAT        InpStrategy   = OT_STRAT_AUTO; // Estrategia
input ENUM_TIMEFRAMES InpTF         = PERIOD_M5;     // Marco temporal de las señales (probado en M5)
input int             InpFast       = 20;            // EMA rápida
input int             InpSlow       = 50;            // EMA lenta
input int             InpDonEntry   = 20;            // Donchian: cierres para la entrada
input int             InpDonExit    = 10;            // Donchian: cierres para la salida
input int             InpAtrPeriod  = 14;            // Periodo ATR
input double          InpStopAtr    = 2.0;           // Stop inicial (x ATR)
input double          InpRR         = 3.0;           // TP: beneficio por cada 1 de riesgo (0 = sin TP, sale solo por la señal contraria)
input bool            InpBreakEven  = true;          // Mover el SL a la entrada
input double          InpBETriggerR = 1.0;           // Al llegar a ... R de beneficio (1R = el stop inicial)
input int             InpBEOffsetPts= 0;             // Puntos a asegurar más allá de la entrada (cubre spread/comisión)
input double          InpLot        = 0.5;           // Lote inicial (luego se cambia en el panel)
input bool            InpReverse    = false;         // Al salir por señal contraria, abrir la contraria en la misma vela
input bool            InpStartOn    = false;         // Operar al cargar (si no hay estado guardado)
input long            InpMagic      = 0;             // Número mágico (0 = automático)
input int             InpSlippage   = 20;            // Deslizamiento máximo (puntos)

#define PFX "OTT_"

CTrade   g_trade;
long     g_magic;
int      g_strat;          // OT_STRAT_EMA u OT_STRAT_DONCHIAN
int      g_hFast = INVALID_HANDLE, g_hSlow = INVALID_HANDLE, g_hAtr = INVALID_HANDLE;
datetime g_lastBar = 0;
bool     g_on;
string   g_gvOn;
string   g_gvLot;
double   g_lot = 0.5;       // lote de cada operación (casilla del panel)
string   g_lastMsg = "Sin señales todavía";
datetime g_tpFailBar = 0;   // vela en que falló poner el TP: no se reintenta hasta la siguiente

//---------------------------------------------------------------- utilidades

long AutoMagic()
  {
   long h = 0;
   const string s = _Symbol;
   for(int k = 0; k < StringLen(s); k++) h = (h * 31 + StringGetCharacter(s, k)) % 100000;
   return 880000000 + h * 1000 + (PeriodSeconds(InpTF) / 60) % 1000;
  }

string StratName()
  {
   if(g_strat == OT_STRAT_EMA)
      return "EMA " + IntegerToString(InpFast) + "/" + IntegerToString(InpSlow);
   return "Donchian " + IntegerToString(InpDonEntry) + "/" + IntegerToString(InpDonExit);
  }

double Buf(const int h, const int shift)
  {
   double v[1];
   if(CopyBuffer(h, 0, shift, 1, v) != 1) return EMPTY_VALUE;
   return v[0];
  }

// Máximo / mínimo de los cierres desde 'from' (desplazamiento) hacia atrás, 'count' velas.
bool CloseRange(const int from, const int count, double &hi, double &lo)
  {
   double c[];
   if(CopyClose(_Symbol, InpTF, from, count, c) != count) return false;
   hi = c[ArrayMaximum(c)];
   lo = c[ArrayMinimum(c)];
   return true;
  }

// Posición propia abierta: +1 compra, -1 venta, 0 ninguna.
int MyPosition(ulong &ticket)
  {
   ticket = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
     {
      const ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != g_magic) continue;
      ticket = t;
      return PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? 1 : -1;
     }
   return 0;
  }

double NormLot(double lot)
  {
   const double mn = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   const double mx = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   const double st = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(st > 0) lot = MathRound(lot / st) * st;
   lot = MathMax(mn, MathMin(mx, lot));
   return NormalizeDouble(lot, LotDigits());
  }

int LotDigits()
  {
   const double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   int d = 0;
   double s = step;
   while(d < 8 && MathAbs(s - MathRound(s)) > 1e-9) { s *= 10; d++; }
   return d;
  }

//---------------------------------------------------------------- operaciones

bool ClosePos(const ulong t, const string why)
  {
   if(g_trade.PositionClose(t))
     {
      g_lastMsg = TimeToString(TimeCurrent(), TIME_MINUTES) + " cierre: " + why;
      PrintFormat("OpenTerminalTrend: cerrada #%I64u (%s)", t, why);
      return true;
     }
   PrintFormat("OpenTerminalTrend: no se pudo cerrar #%I64u: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
   return false;
  }

void Open(const int side, const double atr)
  {
   const bool buy = side > 0;
   const double px = buy ? SymbolInfoDouble(_Symbol, SYMBOL_ASK) : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double sl = buy ? px - InpStopAtr * atr : px + InpStopAtr * atr;
   // respetar la distancia mínima del bróker
   const double minDist = (SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) + 2) * _Point;
   if(MathAbs(px - sl) < minDist) sl = buy ? px - minDist : px + minDist;
   sl = NormalizeDouble(sl, _Digits);
   const double lot = NormLot(g_lot);
   const double tp  = InpRR > 0 ? NormalizeDouble(buy ? px + MathAbs(px - sl) * InpRR : px - MathAbs(px - sl) * InpRR, _Digits) : 0;
   const string cmt = "OTT " + StratName();
   const bool ok = buy ? g_trade.Buy(lot, _Symbol, 0, sl, tp, cmt) : g_trade.Sell(lot, _Symbol, 0, sl, tp, cmt);
   if(!ok)
     {
      PrintFormat("OpenTerminalTrend: orden %s %.2f falló: %d %s", buy ? "BUY" : "SELL", lot,
                  g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
      return;
     }
   g_lastMsg = TimeToString(TimeCurrent(), TIME_MINUTES) + (buy ? " COMPRA " : " VENTA ") + DoubleToString(lot, 2) +
               " SL " + DoubleToString(sl, _Digits) + (tp > 0 ? " TP " + DoubleToString(tp, _Digits) : "");
   PrintFormat("OpenTerminalTrend: %s %.2f a %s, SL %s (%.1f x ATR), TP %s", buy ? "BUY" : "SELL", lot,
               DoubleToString(px, _Digits), DoubleToString(sl, _Digits), InpStopAtr,
               tp > 0 ? DoubleToString(tp, _Digits) + " (1:" + DoubleToString(InpRR, 1) + ")" : "ninguno");
  }

// Riesgo inicial de la posición: distancia al SL de la orden que la abrió (sigue
// valiendo aunque el SL ya se haya movido a breakeven). 0 si no se encuentra.
double InitialRisk(const ulong posTicket, const bool buy, const double open)
  {
   if(!PositionSelectByTicket(posTicket)) return 0;
   const ulong ord = (ulong)PositionGetInteger(POSITION_IDENTIFIER);
   double sl0 = 0;
   if(HistoryOrderSelect(ord)) sl0 = HistoryOrderGetDouble(ord, ORDER_SL);
   else if(HistorySelectByPosition(ord) && HistoryOrdersTotal() > 0)
      sl0 = HistoryOrderGetDouble(HistoryOrderGetTicket(0), ORDER_SL);
   PositionSelectByTicket(posTicket);                    // las consultas al historial no cambian la posición, pero por si acaso
   if(sl0 <= 0) sl0 = PositionGetDouble(POSITION_SL);    // sin historial: el SL actual, si sigue en contra
   const double r = buy ? open - sl0 : sl0 - open;
   return r > 0 ? r : 0;
  }

// Pone el TP 1:R a una posición propia que no lo tiene (abierta antes de existir el TP,
// o si el bróker lo rechazó). Si el precio ya pasó ese nivel, no la toca: sigue la salida por señal.
void EnsureTP()
  {
   if(InpRR <= 0) return;
   ulong t;
   const int pos = MyPosition(t);
   if(pos == 0 || !PositionSelectByTicket(t) || PositionGetDouble(POSITION_TP) > 0) return;
   if(g_tpFailBar == iTime(_Symbol, InpTF, 0)) return;
   const bool   buy  = pos > 0;
   const double open = PositionGetDouble(POSITION_PRICE_OPEN);
   const double risk = InitialRisk(t, buy, open);
   if(risk <= 0 || !PositionSelectByTicket(t)) return;
   const double sl    = PositionGetDouble(POSITION_SL);
   const double tp    = NormalizeDouble(buy ? open + risk * InpRR : open - risk * InpRR, _Digits);
   const double price = buy ? SymbolInfoDouble(_Symbol, SYMBOL_BID) : SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   const double minDist = (MathMax(SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL),
                                   SymbolInfoInteger(_Symbol, SYMBOL_TRADE_FREEZE_LEVEL)) + 1) * _Point;
   if(buy ? tp - price < minDist : price - tp < minDist) return;
   if(g_trade.PositionModify(t, sl, tp))
      PrintFormat("OpenTerminalTrend: #%I64u TP %s (1:%.1f del riesgo inicial %s)", t, DoubleToString(tp, _Digits), InpRR, DoubleToString(risk, _Digits));
   else
     {
      g_tpFailBar = iTime(_Symbol, InpTF, 0);
      PrintFormat("OpenTerminalTrend: no se pudo poner TP a #%I64u: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
     }
  }

// Breakeven: cuando el precio avanza InpBETriggerR veces el riesgo inicial, el SL pasa a la entrada.
// El riesgo inicial es la distancia entrada-SL mientras el SL sigue en contra; una vez movido
// (SL en la entrada o mejor) la posición ya no se toca.
void ManageBreakEven()
  {
   if(!InpBreakEven || InpBETriggerR <= 0) return;
   ulong t;
   const int pos = MyPosition(t);
   if(pos == 0 || !PositionSelectByTicket(t)) return;
   const bool   buy  = pos > 0;
   const double open = PositionGetDouble(POSITION_PRICE_OPEN);
   const double sl   = PositionGetDouble(POSITION_SL);
   const double tp   = PositionGetDouble(POSITION_TP);
   if(sl <= 0) return;
   const double risk = buy ? open - sl : sl - open;
   if(risk <= 0) return;                                     // ya está en breakeven o mejor
   const double price = buy ? SymbolInfoDouble(_Symbol, SYMBOL_BID) : SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   const double gain  = buy ? price - open : open - price;
   if(gain < risk * InpBETriggerR) return;
   const double newSL = NormalizeDouble(buy ? open + InpBEOffsetPts * _Point : open - InpBEOffsetPts * _Point, _Digits);
   // El bróker exige una distancia mínima entre el precio y el SL.
   const double minDist = (MathMax(SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL),
                                   SymbolInfoInteger(_Symbol, SYMBOL_TRADE_FREEZE_LEVEL)) + 1) * _Point;
   if(buy ? price - newSL < minDist : newSL - price < minDist) return;
   if(g_trade.PositionModify(t, newSL, tp))
     {
      g_lastMsg = TimeToString(TimeCurrent(), TIME_MINUTES) + " SL a breakeven " + DoubleToString(newSL, _Digits);
      PrintFormat("OpenTerminalTrend: #%I64u a breakeven (SL %s)", t, DoubleToString(newSL, _Digits));
     }
   else
      PrintFormat("OpenTerminalTrend: no se pudo mover #%I64u a breakeven: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
  }

// Señal en la vela cerrada (desplazamiento 1): entrada (+1/-1/0) y si hay que salir de largos / cortos.
bool Signal(int &entry, bool &exitLong, bool &exitShort, double &atr)
  {
   entry = 0; exitLong = exitShort = false;
   atr = Buf(g_hAtr, 1);
   if(atr == EMPTY_VALUE || atr <= 0) return false;
   if(g_strat == OT_STRAT_EMA)
     {
      const double f1 = Buf(g_hFast, 1), s1 = Buf(g_hSlow, 1), f2 = Buf(g_hFast, 2), s2 = Buf(g_hSlow, 2);
      if(f1 == EMPTY_VALUE || s1 == EMPTY_VALUE || f2 == EMPTY_VALUE || s2 == EMPTY_VALUE) return false;
      exitLong  = f1 < s1;
      exitShort = f1 > s1;
      if(f1 > s1 && f2 <= s2) entry = 1;
      if(f1 < s1 && f2 >= s2) entry = -1;
      return true;
     }
   double c[2];
   if(CopyClose(_Symbol, InpTF, 1, 2, c) != 2) return false; // c[0] = vela 2, c[1] = vela 1
   double hi1, lo1, hi2, lo2, xhi, xlo;
   if(!CloseRange(2, InpDonEntry, hi1, lo1) || !CloseRange(3, InpDonEntry, hi2, lo2) || !CloseRange(2, InpDonExit, xhi, xlo))
      return false;
   if(c[1] > hi1 && c[0] <= hi2) entry = 1;
   if(c[1] < lo1 && c[0] >= lo2) entry = -1;
   exitLong  = c[1] < xlo;
   exitShort = c[1] > xhi;
   return true;
  }

void OnNewBar()
  {
   int entry; bool exL, exS; double atr;
   if(!Signal(entry, exL, exS, atr)) return;
   ulong t;
   int pos = MyPosition(t);
   bool closedNow = false;
   if(pos != 0 && ((pos > 0 && exL) || (pos < 0 && exS)))
     {
      if(ClosePos(t, pos > 0 ? "salida de largo" : "salida de corto")) { pos = 0; closedNow = true; }
     }
   if(entry != 0)
     {
      const string dir = entry > 0 ? "compra" : "venta";
      if(!g_on)                         g_lastMsg = TimeToString(TimeCurrent(), TIME_MINUTES) + " señal de " + dir + " (OFF)";
      else if(pos != 0)                 { /* ya hay posición */ }
      else if(closedNow && !InpReverse) g_lastMsg = TimeToString(TimeCurrent(), TIME_MINUTES) + " señal de " + dir + " omitida (salida en la misma vela)";
      else                              Open(entry, atr);
      DrawArrow(entry);
     }
  }

//---------------------------------------------------------------- panel

void DrawArrow(const int side)
  {
   const datetime t = iTime(_Symbol, InpTF, 1);
   const string nm = PFX + "ARR_" + IntegerToString((long)t);
   const double y = side > 0 ? iLow(_Symbol, InpTF, 1) : iHigh(_Symbol, InpTF, 1);
   ObjectCreate(0, nm, OBJ_ARROW, 0, t, y);
   ObjectSetInteger(0, nm, OBJPROP_ARROWCODE, side > 0 ? 233 : 234);
   ObjectSetInteger(0, nm, OBJPROP_COLOR, side > 0 ? clrLime : clrRed);
   ObjectSetInteger(0, nm, OBJPROP_ANCHOR, side > 0 ? ANCHOR_TOP : ANCHOR_BOTTOM);
   ObjectSetInteger(0, nm, OBJPROP_WIDTH, 1);
  }

void Label(const string nm, const int y)
  {
   ObjectCreate(0, nm, OBJ_LABEL, 0, 0, 0);
   ObjectSetInteger(0, nm, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, nm, OBJPROP_ANCHOR, ANCHOR_LEFT_UPPER);
   ObjectSetInteger(0, nm, OBJPROP_XDISTANCE, 6);
   ObjectSetInteger(0, nm, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 7);
   ObjectSetInteger(0, nm, OBJPROP_COLOR, C'200,200,200');
   ObjectSetInteger(0, nm, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, nm, OBJPROP_HIDDEN, true);
  }

void BuildPanel()
  {
   const string b = PFX + "BTN";
   ObjectCreate(0, b, OBJ_BUTTON, 0, 0, 0);
   ObjectSetInteger(0, b, OBJPROP_CORNER, CORNER_LEFT_LOWER);
   ObjectSetInteger(0, b, OBJPROP_XDISTANCE, 6);
   ObjectSetInteger(0, b, OBJPROP_YDISTANCE, 24);
   ObjectSetInteger(0, b, OBJPROP_XSIZE, 110);
   ObjectSetInteger(0, b, OBJPROP_YSIZE, 18);
   ObjectSetInteger(0, b, OBJPROP_FONTSIZE, 7);
   ObjectSetInteger(0, b, OBJPROP_COLOR, clrWhite);
   ObjectSetInteger(0, b, OBJPROP_BORDER_COLOR, C'80,80,80');
   ObjectSetInteger(0, b, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, b, OBJPROP_HIDDEN, true);
   // Lote: [-] [casilla] [+], a la derecha del botón.
   const string lots[3] = { "LOTDN", "LOT", "LOTUP" };
   const int    lx[3]   = { 6 + 110 + 8, 6 + 110 + 8 + 17, 6 + 110 + 8 + 17 + 41 };
   const int    lw[3]   = { 16, 40, 16 };
   for(int k = 0; k < 3; k++)
     {
      const string nm = PFX + lots[k];
      ObjectCreate(0, nm, k == 1 ? OBJ_EDIT : OBJ_BUTTON, 0, 0, 0);
      ObjectSetInteger(0, nm, OBJPROP_CORNER, CORNER_LEFT_LOWER);
      ObjectSetInteger(0, nm, OBJPROP_XDISTANCE, lx[k]);
      ObjectSetInteger(0, nm, OBJPROP_YDISTANCE, 24);
      ObjectSetInteger(0, nm, OBJPROP_XSIZE, lw[k]);
      ObjectSetInteger(0, nm, OBJPROP_YSIZE, 18);
      ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, k == 1 ? 8 : 9);
      ObjectSetString(0, nm, OBJPROP_FONT, "Consolas");
      ObjectSetInteger(0, nm, OBJPROP_COLOR, clrWhite);
      ObjectSetInteger(0, nm, OBJPROP_BGCOLOR, k == 1 ? C'20,20,20' : C'45,45,45');
      ObjectSetInteger(0, nm, OBJPROP_BORDER_COLOR, C'80,80,80');
      ObjectSetInteger(0, nm, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, nm, OBJPROP_HIDDEN, true);
      ObjectSetInteger(0, nm, OBJPROP_ZORDER, 100);
     }
   ObjectSetString(0, PFX + "LOTDN", OBJPROP_TEXT, "-");
   ObjectSetString(0, PFX + "LOTUP", OBJPROP_TEXT, "+");
   ObjectSetString(0, PFX + "LOTDN", OBJPROP_TOOLTIP, "Bajar lote 0.01");
   ObjectSetString(0, PFX + "LOTUP", OBJPROP_TOOLTIP, "Subir lote 0.01");
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_ALIGN, ALIGN_CENTER);
   ObjectSetString(0, PFX + "LOT", OBJPROP_TOOLTIP, "Lote de cada operación");
   Label(PFX + "L1", 20);
   Label(PFX + "L2", 32);
   Label(PFX + "L3", 44);
   UpdatePanel();
  }

void UpdatePanel()
  {
   const string b = PFX + "BTN";
   ObjectSetString(0, b, OBJPROP_TEXT, g_on ? "TENDENCIA ON" : "TENDENCIA OFF");
   ObjectSetInteger(0, b, OBJPROP_BGCOLOR, g_on ? C'0,110,60' : C'120,30,30');
   ObjectSetInteger(0, b, OBJPROP_STATE, false);
   ObjectSetString(0, PFX + "LOT", OBJPROP_TEXT, DoubleToString(g_lot, LotDigits()));

   // Historial de esta estrategia en este símbolo
   int n = 0, wins = 0; double pnl = 0;
   if(HistorySelect(0, TimeCurrent() + 86400))
      for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
        {
         const ulong d = HistoryDealGetTicket(i);
         if(HistoryDealGetString(d, DEAL_SYMBOL) != _Symbol || HistoryDealGetInteger(d, DEAL_MAGIC) != g_magic) continue;
         if(HistoryDealGetInteger(d, DEAL_ENTRY) != DEAL_ENTRY_OUT) continue;
         const double p = HistoryDealGetDouble(d, DEAL_PROFIT) + HistoryDealGetDouble(d, DEAL_SWAP) + HistoryDealGetDouble(d, DEAL_COMMISSION);
         n++; pnl += p; if(p > 0) wins++;
        }
   ulong t; const int pos = MyPosition(t);
   const double spr = (SymbolInfoDouble(_Symbol, SYMBOL_ASK) - SymbolInfoDouble(_Symbol, SYMBOL_BID));
   const double atr = Buf(g_hAtr, 1);
   ObjectSetString(0, PFX + "L1", OBJPROP_TEXT, StringFormat("%s  %s  |  lote %s  |  TP %s  |  posición: %s", StratName(), EnumToString(InpTF),
                   DoubleToString(g_lot, LotDigits()),
                   InpRR > 0 ? "1:" + DoubleToString(InpRR, 1) : "no",
                   pos > 0 ? "COMPRA" : pos < 0 ? "VENTA" : "ninguna"));
   ObjectSetString(0, PFX + "L2", OBJPROP_TEXT, StringFormat("Historial: %d ops, %d ganadoras (%.0f%%), resultado %.2f  |  spread/stop: %s",
                   n, wins, n > 0 ? 100.0 * wins / n : 0.0, pnl,
                   (atr != EMPTY_VALUE && atr > 0) ? DoubleToString(100.0 * spr / (InpStopAtr * atr), 1) + "%" : "-"));
   ObjectSetString(0, PFX + "L3", OBJPROP_TEXT, "Última: " + g_lastMsg);
   ChartRedraw();
  }

//---------------------------------------------------------------- eventos

int OnInit()
  {
   g_strat = (int)InpStrategy;
   if(g_strat == OT_STRAT_AUTO)
      g_strat = StringFind(_Symbol, "BreakX") >= 0 ? OT_STRAT_DONCHIAN : OT_STRAT_EMA;

   g_magic = InpMagic != 0 ? InpMagic : AutoMagic();
   g_trade.SetExpertMagicNumber(g_magic);
   g_trade.SetDeviationInPoints(InpSlippage);
   g_trade.SetTypeFillingBySymbol(_Symbol);

   g_hAtr = iATR(_Symbol, InpTF, InpAtrPeriod);
   if(g_hAtr == INVALID_HANDLE) return INIT_FAILED;
   if(g_strat == OT_STRAT_EMA)
     {
      g_hFast = iMA(_Symbol, InpTF, InpFast, 0, MODE_EMA, PRICE_CLOSE);
      g_hSlow = iMA(_Symbol, InpTF, InpSlow, 0, MODE_EMA, PRICE_CLOSE);
      if(g_hFast == INVALID_HANDLE || g_hSlow == INVALID_HANDLE) return INIT_FAILED;
      if(_Period == InpTF) { ChartIndicatorAdd(0, 0, g_hFast); ChartIndicatorAdd(0, 0, g_hSlow); }
     }

   g_gvOn = "OTT_" + IntegerToString(ChartID()) + "_on";
   g_on = GlobalVariableCheck(g_gvOn) ? GlobalVariableGet(g_gvOn) > 0.5 : InpStartOn;
   g_gvLot = "OTT_" + IntegerToString(ChartID()) + "_lot";
   g_lot = NormLot(GlobalVariableCheck(g_gvLot) ? GlobalVariableGet(g_gvLot) : InpLot);

   g_lastBar = iTime(_Symbol, InpTF, 0); // no actuar sobre la vela ya cerrada al cargar
   BuildPanel();
   EventSetTimer(2);
   PrintFormat("OpenTerminalTrend: %s en %s %s, magic %I64d, %s", StratName(), _Symbol, EnumToString(InpTF), g_magic, g_on ? "ON" : "OFF");
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   ObjectsDeleteAll(0, PFX + "BTN");
   ObjectsDeleteAll(0, PFX + "L");      // L1-L3 y LOT, LOTDN, LOTUP
   if(reason == REASON_REMOVE) GlobalVariableDel(g_gvLot);
   if(g_hFast != INVALID_HANDLE) IndicatorRelease(g_hFast);
   if(g_hSlow != INVALID_HANDLE) IndicatorRelease(g_hSlow);
   if(g_hAtr  != INVALID_HANDLE) IndicatorRelease(g_hAtr);
  }

void OnTick()
  {
   EnsureTP();
   ManageBreakEven();
   const datetime cur = iTime(_Symbol, InpTF, 0);
   if(cur == 0 || cur == g_lastBar) return;
   g_lastBar = cur;
   OnNewBar();
   UpdatePanel();
  }

void OnTimer() { UpdatePanel(); }

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
  {
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == PFX + "BTN")
     {
      g_on = !g_on;
      GlobalVariableSet(g_gvOn, g_on ? 1 : 0);
      PrintFormat("OpenTerminalTrend: %s", g_on ? "ON" : "OFF");
      UpdatePanel();
     }
   else if(id == CHARTEVENT_OBJECT_CLICK && (sparam == PFX + "LOTUP" || sparam == PFX + "LOTDN"))
     {
      // Paso de 0.01 (o el paso mínimo del bróker si es mayor); nunca por debajo del lote mínimo.
      const double step = MathMax(0.01, SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP));
      SetLot(g_lot + (sparam == PFX + "LOTUP" ? step : -step));
      ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
     }
   else if(id == CHARTEVENT_OBJECT_ENDEDIT && sparam == PFX + "LOT")
     {
      string txt = ObjectGetString(0, PFX + "LOT", OBJPROP_TEXT);
      StringReplace(txt, ",", ".");
      const double v = StringToDouble(txt);
      SetLot(v > 0 ? v : g_lot);
     }
  }

void SetLot(const double lot)
  {
   g_lot = NormLot(MathMax(lot, 0.0));
   GlobalVariableSet(g_gvLot, g_lot);
   PrintFormat("OpenTerminalTrend: lote %s", DoubleToString(g_lot, LotDigits()));
   UpdatePanel();
  }
//+------------------------------------------------------------------+
