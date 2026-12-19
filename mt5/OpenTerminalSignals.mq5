//+------------------------------------------------------------------+
//|                                          OpenTerminalSignals.mq5 |
//|  Señales de confluencia RSI + Estocásticos con la misma lógica    |
//|  que OpenTerminal (web/lib/signals.ts, web/lib/indicators.ts), y  |
//|  operativa automática que se enciende/apaga en cada gráfico.      |
//+------------------------------------------------------------------+
#property copyright "OpenTerminal"
#property version   "1.00"
#property description "Señales BUY/SELL de confluencia RSI + 3 Estocásticos (misma lógica que OpenTerminal)."
#property description "Botón OPERACIÓN ON/OFF abajo a la izquierda: cada gráfico es independiente."
#property description "El lote se edita en la casilla junto al botón."

#include <Trade\Trade.mqh>

enum ENUM_OT_CONFIRM   { OT_CONFIRM_NONE = 0, OT_CONFIRM_STOCH1 = 1, OT_CONFIRM_STOCH2 = 2, OT_CONFIRM_STOCH3 = 3 };
enum ENUM_OT_DIRECTION { OT_DIR_BOTH = 0, OT_DIR_LONG = 1, OT_DIR_SHORT = 2 };
enum ENUM_OT_SLMODE    { OT_SL_SWING = 0, OT_SL_ATR = 1, OT_SL_FIXED = 2 };

//--- Osciladores (mismos valores por defecto que OpenTerminal)
input group "RSI"
input bool   InpUseRSI        = true;  // RSI vota
input int    InpRsiPeriod     = 14;    // RSI periodo
input double InpRsiOversold   = 30;    // RSI sobreventa
input double InpRsiOverbought = 70;    // RSI sobrecompra
input group "STOCH1"
input bool   InpUseSt1   = true;       // STOCH1 vota
input int    InpSt1K     = 14;         // STOCH1 %K periodo
input int    InpSt1Smooth= 3;          // STOCH1 %K suavizado
input int    InpSt1D     = 3;          // STOCH1 %D periodo
input double InpSt1OS    = 20;         // STOCH1 sobreventa
input double InpSt1OB    = 80;         // STOCH1 sobrecompra
input group "STOCH2"
input bool   InpUseSt2   = true;       // STOCH2 vota
input int    InpSt2K     = 76;          // STOCH2 %K periodo
input int    InpSt2Smooth= 3;          // STOCH2 %K suavizado
input int    InpSt2D     = 4;          // STOCH2 %D periodo
input double InpSt2OS    = 20;         // STOCH2 sobreventa
input double InpSt2OB    = 80;         // STOCH2 sobrecompra
input group "STOCH3"
input bool   InpUseSt3   = true;       // STOCH3 vota
input int    InpSt3K     = 76;         // STOCH3 %K periodo
input int    InpSt3Smooth= 50;          // STOCH3 %K suavizado
input int    InpSt3D     = 50;          // STOCH3 %D periodo
input double InpSt3OS    = 20;         // STOCH3 sobreventa
input double InpSt3OB    = 80;         // STOCH3 sobrecompra

input group "Señales"
input int             InpMinInZone   = 3;                 // Mínimo de osciladores en zona
input ENUM_OT_CONFIRM InpConfirm     = OT_CONFIRM_STOCH1; // Confirmación %K vs %D
input int             InpCooldown    = 3;                 // Enfriamiento (velas entre señales)
input int             InpZoneMemory  = 0;                 // Memoria de zona (velas atrás)
input int             InpBars        = 1000;              // Velas a calcular
input int             InpArrowsShown = 50;                // Flechas visibles (0 = todas)
input color           InpBuyColor    = C'0,230,118';      // Color BUY
input color           InpSellColor   = C'255,23,68';      // Color SELL
input bool            InpAlert       = true;              // Alerta al aparecer una señal

input group "Operativa"
input double            InpLot           = 0.01;        // Lote inicial (editable en el panel)
input ENUM_OT_DIRECTION InpDirection     = OT_DIR_BOTH; // Dirección
input bool              InpExitOnOpposite= false;       // Cerrar con la señal contraria (corta el 1:3)
input bool              InpOnePosition   = true;        // Máx. una posición por dirección
input bool              InpTradeOpenBar  = false;       // Operar en la vela abierta (si no, al cierre)
input long              InpMagic         = 0;           // Número mágico (0 = automático por símbolo y marco)
input int               InpSlippage      = 30;          // Deslizamiento máx. (puntos)

input group "Stop loss y take profit (1:R)"
input ENUM_OT_SLMODE    InpSLMode        = OT_SL_SWING; // Cómo se coloca el SL
input int               InpSwingBars     = 5;           // SL swing: velas atrás para el máximo/mínimo
input double            InpSwingBuffer   = 0.2;         // SL swing: margen extra (x ATR)
input double            InpAtrMult       = 1.5;         // SL ATR: distancia (x ATR)
input double            InpMinSLAtr      = 0.5;         // SL mínimo (x ATR)
input double            InpSLDist        = 0;           // SL fijo: distancia en precio
input int               InpAtrPeriod     = 14;          // ATR periodo
input double            InpRR            = 3;           // Beneficio por cada 1 de riesgo (TP = SL x R)

input group "Breakeven"
input bool              InpBreakEven     = true;        // Mover el SL a la entrada
input double            InpBETriggerR    = 1.0;         // Al llegar a ... R de beneficio
input int               InpBEOffsetPts   = 0;           // Puntos a asegurar más allá de la entrada (cubre spread/comisión)

input group "Filtros contra señales en tendencia"
input bool              InpTrendFilter   = true;        // Solo a favor de la tendencia del marco mayor
input ENUM_TIMEFRAMES   InpTrendTF       = PERIOD_H1;   // Marco temporal de la tendencia
input int               InpTrendPeriod   = 50;          // EMA de tendencia (en ese marco)
input bool              InpBandFilter    = true;        // Exigir toque de banda de Bollinger
input int               InpBBPeriod      = 20;          // Bollinger periodo
input double            InpBBDev         = 2.0;         // Bollinger desviaciones
input int               InpBandBars      = 3;           // Velas para buscar el toque de banda
input bool              InpRearm         = true;        // Repetir lado solo tras cruzar la media de Bollinger
input int               InpMaxConsecLoss = 2;           // Pérdidas seguidas para pausar hasta mañana (0 = sin límite)
input bool              InpShowFiltered  = true;        // Mostrar señales descartadas
input color             InpFilteredColor = C'90,90,90'; // Color de señales descartadas

input group "Tipo B: contra tendencia, TP en la media de Bollinger"
input bool              InpTypeB         = false;       // Tipo B activado al poner el experto (luego, botón del panel)
input double            InpTypeBLotPct   = 50;          // Lote tipo B (% del lote del panel)
input double            InpTypeBMinRR    = 1.0;         // R:R mínimo hasta la media (si es menor, no se opera)
input int               InpBandWalkBars  = 3;           // No operar si cerró N velas seguidas fuera de la banda (0 = sin filtro)
input double            InpBandExpandMax = 1.5;         // No operar si las bandas se abrieron más de x veces en 5 velas (0 = sin filtro)
input color             InpTypeBColor    = C'255,170,0';// Color de señales tipo B

input group "Modo MEDIA: todas las señales, TP en la media de Bollinger"
input bool              InpMedia         = false;       // Modo MEDIA activado al poner el experto (luego, botón del panel)
input double            InpMediaLotPct   = 100;         // Lote modo MEDIA (% del lote del panel)
input double            InpMediaMinRR    = 0;           // R:R mínimo hasta la media (0 = cualquiera a favor)
input int               InpMediaMaxLoss  = 0;           // Pérdidas seguidas para pausar hasta mañana (0 = sin pausa)
input bool              InpMediaBE       = true;        // MEDIA: mover el SL a la entrada al llegar a 1R (como las A)
input bool              InpMediaOpenBar  = true;        // MEDIA: entrar en la vela abierta, apenas aparece la señal
input double            InpMidBackupAtr  = 0.25;        // MEDIA/B: TP de respaldo del bróker, más allá de la media (x ATR)
input bool              InpTrailMid      = true;        // MEDIA y tipo B: cerrar al tocar la media en vivo; si no, TP fijo en la de la señal
input color             InpMediaColor    = C'0,190,255';// Color de señales modo MEDIA

input group "Modo MEDIA: filtros contra entradas repetidas en tendencia"
input bool              InpMediaRearm    = true;        // Repetir lado solo tras cerrar al otro lado de la media
input int               InpMediaSideLoss = 2;           // Pérdidas seguidas en un lado para pausarlo hasta cruzar la media (0 = sin pausa)
input bool              InpMediaBandFilt = true;        // Aplicar los filtros de paseo por la banda y bandas abriéndose (los del tipo B)
input bool              InpSlopeFilter   = true;        // No operar contra la pendiente de la media de Bollinger
input int               InpSlopeBars     = 10;          // Pendiente: velas atrás
input double            InpSlopeMaxAtr   = 1.0;         // Pendiente: lo máximo que puede moverse la media en contra (x ATR)
input bool              InpSlopeAB       = false;       // Aplicar también el filtro de pendiente a las señales A y B

//--- Fuentes que votan
struct OtSource
  {
   string key;
   string label;
   bool   hasD;
   double os;
   double ob;
   double val[];
   double d[];
  };

OtSource g_src[];
int      g_conf = -1;          // índice en g_src del estocástico de confirmación, o -1

//--- Señales calculadas
struct OtSignal
  {
   int      i;
   int      side;              // 0 = buy, 1 = sell
   datetime time;
   bool     ok;                // se opera
   string   why;               // motivo del descarte
   int      kind;              // KIND_GRAY, KIND_A (a favor) o KIND_B (contra tendencia, TP en la media)
   double   slDist;            // distancia del SL desde el cierre de la vela de la señal
   double   tp;                // TP: 3R (A) o la media de Bollinger (B)
   int      result;            // en el historial: 1 llegó al TP, -1 al SL, 0 sigue abierta
   bool     okAB;              // se operaría con las reglas A/B
   bool     medOk;             // válida en modo MEDIA (la media queda a favor)
   double   tpMid;             // media de Bollinger en la vela de la señal
   int      resultMid;         // en el historial, yendo a la media
   double   rMid;              // en el historial, resultado en R yendo a la media
   bool     medRaw;            // la media queda a favor (MEDIA sin filtros)
   string   medWhy;            // por qué MEDIA la descarta
  };

const int KIND_GRAY = 0, KIND_A = 1, KIND_B = 2;

OtSignal g_sig[];
MqlRates g_rates[];
int      g_n = 0;
double   g_bbU[], g_bbM[], g_bbL[], g_atr[];
int      g_trend[];               // por vela: +1 alcista, -1 bajista, 0 sin datos

//--- Estado por gráfico
CTrade   g_trade;
long     g_magic;
bool     g_on  = false;
bool     g_typeB = false;
bool     g_medBlocked[2] = { false, false };  // MEDIA: lado en pausa por pérdidas seguidas (estado en la última vela)
bool     g_media = false;      // modo MEDIA: ignora las reglas A/B y opera todas las señales a la media
string   g_stats = "";
double   g_lot = 0.01;
datetime g_lastBar = 0;        // vela abierta en la última comprobación
datetime g_handled[2];         // última vela en la que ya se actuó, por lado
string   g_lastSigText = "—";
string   g_drawnSig = "";

const string PFX = "OTS_";
const int    SIDE_BUY = 0, SIDE_SELL = 1;

//+------------------------------------------------------------------+
bool Valid(const double v) { return v != EMPTY_VALUE && MathIsValidNumber(v); }

string GvName(const string what) { return "OTS_" + IntegerToString(ChartID()) + "_" + what; }

//+------------------------------------------------------------------+
//| Indicadores (copia de web/lib/indicators.ts)                      |
//+------------------------------------------------------------------+
// Media de src sobre `period` entradas, con src definido desde srcStart.
void WindowMean(const double &src[], const int srcStart, const int period, const int n, double &out[])
  {
   ArrayResize(out, n);
   const int first = srcStart + period - 1;
   double sum = 0;
   bool   have = false;
   for(int i = 0; i < n; i++)
     {
      if(i < first) { out[i] = EMPTY_VALUE; continue; }
      if(!have)
        {
         sum = 0;
         for(int j = i - period + 1; j <= i; j++) sum += src[j];
         have = true;
        }
      else
         sum += src[i] - src[i - period];
      out[i] = sum / period;
     }
  }

// RSI: primeras `p` velas promedio simple, después suavizado de Wilder.
void CalcRSI(const int p, double &out[])
  {
   ArrayResize(out, g_n);
   double g = 0, l = 0;
   for(int i = 0; i < g_n; i++)
     {
      if(i == 0) { g = 0; l = 0; out[i] = EMPTY_VALUE; continue; }
      const double diff = g_rates[i].close - g_rates[i - 1].close;
      const double gain = MathMax(diff, 0.0);
      const double loss = MathMax(-diff, 0.0);
      if(i <= p) { g += gain / p; l += loss / p; }
      else       { g = (g * (p - 1) + gain) / p; l = (l * (p - 1) + loss) / p; }
      out[i] = (i >= p) ? 100.0 - 100.0 / (1.0 + (l == 0 ? 100.0 : g / l)) : EMPTY_VALUE;
     }
  }

// Estocástico: %K bruto, suavizado con SMA(kSmooth); %D = SMA(%K, dPeriod).
void CalcStoch(const int kPeriod, const int kSmooth, const int dPeriod, double &kOut[], double &dOut[])
  {
   double raw[];
   ArrayResize(raw, g_n);
   for(int i = 0; i < g_n; i++)
     {
      if(i < kPeriod - 1) { raw[i] = EMPTY_VALUE; continue; }
      double hh = -DBL_MAX, ll = DBL_MAX;
      for(int j = i - kPeriod + 1; j <= i; j++)
        {
         if(g_rates[j].high > hh) hh = g_rates[j].high;
         if(g_rates[j].low  < ll) ll = g_rates[j].low;
        }
      const double range = hh - ll;
      raw[i] = (range == 0) ? 50.0 : (g_rates[i].close - ll) / range * 100.0;
     }
   int kStart = kPeriod - 1;
   if(kSmooth > 1)
     {
      WindowMean(raw, kStart, kSmooth, g_n, kOut);
      kStart += kSmooth - 1;
     }
   else
     {
      ArrayResize(kOut, g_n);
      for(int i = 0; i < g_n; i++) kOut[i] = raw[i];
     }
   WindowMean(kOut, kStart, dPeriod, g_n, dOut);
  }

//+------------------------------------------------------------------+
//| Señales (copia de web/lib/signals.ts)                             |
//+------------------------------------------------------------------+
// Velas atrás (0 = esta, hasta `memory`) en que la fuente estuvo en zona, o -1.
int ZoneAgo(const int s, const int i, const int side, const int memory)
  {
   for(int back = 0; back <= memory && i - back >= 0; back++)
     {
      const double pv = g_src[s].val[i - back];
      if(!Valid(pv)) continue;
      if(side == SIDE_BUY ? pv <= g_src[s].os : pv >= g_src[s].ob) return back;
     }
   return -1;
  }

bool IsMet(const int i, const int side, const int need, const int memory)
  {
   int zoneCount = 0;
   const int cnt = ArraySize(g_src);
   for(int s = 0; s < cnt; s++)
      if(ZoneAgo(s, i, side, memory) >= 0) zoneCount++;
   if(zoneCount < need) return false;
   if(g_conf < 0) return true;
   const double k = g_src[g_conf].val[i];
   const double d = g_src[g_conf].d[i];
   if(!Valid(k) || !Valid(d)) return false;
   return side == SIDE_BUY ? k > d : k < d;
  }

void ComputeSignals()
  {
   ArrayResize(g_sig, 0);
   const int cnt = ArraySize(g_src);
   if(cnt == 0) return;
   const int memory = MathMax(0, InpZoneMemory);
   const int need   = MathMax(1, MathMin(InpMinInZone, cnt));
   for(int side = 0; side < 2; side++)
     {
      bool prevMet = false;
      int  lastIdx = -1000000000;
      for(int i = 0; i < g_n; i++)
        {
         const bool met = IsMet(i, side, need, memory);
         if(met && !prevMet && i - lastIdx > InpCooldown)
           {
            const int m = ArraySize(g_sig);
            ArrayResize(g_sig, m + 1);
            g_sig[m].i = i;
            g_sig[m].side = side;
            g_sig[m].time = g_rates[i].time;
            g_sig[m].ok = true;
            g_sig[m].why = "";
            lastIdx = i;
           }
         prevMet = met;
        }
     }
   // Orden cronológico (ambos lados mezclados).
   const int total = ArraySize(g_sig);
   for(int a = 1; a < total; a++)
     {
      OtSignal v = g_sig[a];
      int b = a - 1;
      while(b >= 0 && g_sig[b].i > v.i) { g_sig[b + 1] = g_sig[b]; b--; }
      g_sig[b + 1] = v;
     }
  }

//+------------------------------------------------------------------+
//| Bollinger, EMA de tendencia y ATR                                 |
//+------------------------------------------------------------------+
void CalcContext()
  {
   ArrayResize(g_bbU, g_n); ArrayResize(g_bbM, g_n); ArrayResize(g_bbL, g_n);
   ArrayResize(g_atr, g_n);
   const int bp = MathMax(2, InpBBPeriod);
   const int ap = MathMax(1, InpAtrPeriod);
   for(int i = 0; i < g_n; i++)
     {
      // Bollinger como en OpenTerminal: media simple y desviación poblacional.
      if(i < bp - 1) { g_bbU[i] = g_bbM[i] = g_bbL[i] = EMPTY_VALUE; }
      else
        {
         double sum = 0;
         for(int j = i - bp + 1; j <= i; j++) sum += g_rates[j].close;
         const double mean = sum / bp;
         double var = 0;
         for(int j = i - bp + 1; j <= i; j++) var += MathPow(g_rates[j].close - mean, 2);
         const double sd = MathSqrt(var / bp);
         g_bbM[i] = mean;
         g_bbU[i] = mean + InpBBDev * sd;
         g_bbL[i] = mean - InpBBDev * sd;
        }
      // ATR: media simple del rango verdadero.
      if(i < ap) { g_atr[i] = EMPTY_VALUE; continue; }
      double tr = 0;
      for(int j = i - ap + 1; j <= i; j++)
        {
         const double pc = g_rates[j - 1].close;
         tr += MathMax(g_rates[j].high, pc) - MathMin(g_rates[j].low, pc);
        }
      g_atr[i] = tr / ap;
     }
  }

// Tendencia del marco mayor para cada vela: cierre de la última vela de ese marco
// ya cerrada (sin mirar el futuro) frente a su EMA.
void CalcTrend()
  {
   ArrayResize(g_trend, g_n);
   ArrayInitialize(g_trend, 0);
   ENUM_TIMEFRAMES tf = InpTrendTF == PERIOD_CURRENT ? (ENUM_TIMEFRAMES)_Period : InpTrendTF;
   if(PeriodSeconds(tf) < PeriodSeconds(_Period)) tf = (ENUM_TIMEFRAMES)_Period;
   const int tsec = PeriodSeconds(tf);
   const int csec = PeriodSeconds(_Period);
   const int tp = MathMax(1, InpTrendPeriod);
   // Velas del marco mayor que cubren el rango del gráfico, más el calentamiento de la EMA.
   const int need = (int)(((long)g_n * csec) / tsec) + 3 * tp + 10;
   MqlRates h[];
   ArraySetAsSeries(h, false);
   const int hn = CopyRates(_Symbol, tf, 0, need, h);
   if(hn <= 0) return;                                  // aún descargando: se reintenta en el próximo cálculo
   double ema[];
   ArrayResize(ema, hn);
   const double alpha = 2.0 / (tp + 1);
   double e = 0;
   for(int j = 0; j < hn; j++)
     {
      e = (j == 0) ? h[j].close : h[j].close * alpha + e * (1 - alpha);
      ema[j] = (j >= tp - 1) ? e : EMPTY_VALUE;
     }
   int j = -1;
   for(int i = 0; i < g_n; i++)
     {
      // La señal se decide al cerrar la vela i; vale la última vela mayor cerrada para entonces.
      const datetime decide = g_rates[i].time + csec;
      while(j + 1 < hn && h[j + 1].time + tsec <= decide) j++;
      if(j < 0 || !Valid(ema[j])) continue;
      g_trend[i] = h[j].close > ema[j] ? 1 : h[j].close < ema[j] ? -1 : 0;
     }
  }

// Filtros propios del tipo B: rebote que compense y sin tendencia desbocada.
string TypeBWhy(const int i, const bool buy, const double slD, const double tp)
  {
   const double c = g_rates[i].close;
   if(!Valid(g_bbM[i])) return "sin media de Bollinger";
   const double reward = buy ? tp - c : c - tp;
   if(reward <= 0) return "ya está al otro lado de la media";
   if(reward < slD * InpTypeBMinRR)
      return "hasta la media hay " + DoubleToString(reward / slD, 2) + "R (mín. " + DoubleToString(InpTypeBMinRR, 1) + ")";
   return BandWhy(i, buy);
  }

// Tendencia desbocada: N cierres seguidos fuera de la banda, o bandas abriéndose de golpe.
string BandWhy(const int i, const bool buy)
  {
   if(InpBandWalkBars > 0)
     {
      int run = 0;
      for(int j = i; j >= 0 && run < InpBandWalkBars; j--)
        {
         if(!Valid(g_bbU[j])) break;
         if(buy ? g_rates[j].close < g_bbL[j] : g_rates[j].close > g_bbU[j]) run++;
         else break;
        }
      if(run >= InpBandWalkBars) return "paseo por la banda (" + IntegerToString(run) + " cierres fuera)";
     }
   if(InpBandExpandMax > 0 && i >= 5 && Valid(g_bbU[i - 5]))
     {
      const double wNow = g_bbU[i] - g_bbL[i];
      const double wOld = g_bbU[i - 5] - g_bbL[i - 5];
      if(wOld > 0 && wNow > wOld * InpBandExpandMax) return "bandas abriéndose (x" + DoubleToString(wNow / wOld, 1) + ")";
     }
   return "";
  }

// Pendiente de la media: una compra no se toma si la media cayó más de InpSlopeMaxAtr x ATR
// en las últimas InpSlopeBars velas (al revés para las ventas). Ve la tendencia local
// mucho antes que la EMA del marco mayor.
string SlopeWhy(const int i, const bool buy)
  {
   const int b = i - MathMax(1, InpSlopeBars);
   if(b < 0 || !Valid(g_bbM[i]) || !Valid(g_bbM[b]) || !Valid(g_atr[i]) || g_atr[i] <= 0) return "";
   const double s = (g_bbM[i] - g_bbM[b]) / g_atr[i];
   if(buy ? s < -InpSlopeMaxAtr : s > InpSlopeMaxAtr)
      return "media " + (buy ? "bajando " : "subiendo ") + DoubleToString(MathAbs(s), 1) + " ATR en "
             + IntegerToString(MathMax(1, InpSlopeBars)) + " velas (máx. " + DoubleToString(InpSlopeMaxAtr, 1) + ")";
   return "";
  }

struct OtPend { int side; int exitIdx; int res; };

// Aplica los filtros a cada señal, en orden, como si se hubieran operado.
void Classify()
  {
   bool armed[2] = { true, true };
   int  takenIdx[2] = { -1, -1 };
   // Modo MEDIA, simulado en orden: rearme, pérdidas seguidas por lado y pausa del lado.
   bool   mArmed[2]   = { true, true };
   int    mTaken[2]   = { -1, -1 };
   int    mStreak[2]  = { 0, 0 };
   bool   mBlocked[2] = { false, false };
   OtPend pend[];
   int  k = 0;
   const int total = ArraySize(g_sig);
   for(int i = 0; i < g_n; i++)
     {
      // Operaciones MEDIA que se cerraron en la vela anterior: actualizan la racha de su lado.
      for(int p = ArraySize(pend) - 1; p >= 0; p--)
        {
         if(pend[p].exitIdx != i - 1) continue;
         const int ps = pend[p].side;
         mStreak[ps] = pend[p].res < 0 ? mStreak[ps] + 1 : 0;
         if(InpMediaSideLoss > 0 && mStreak[ps] >= InpMediaSideLoss) mBlocked[ps] = true;
        }
      for(; k < total && g_sig[k].i == i; k++)
        {
         const int  side = g_sig[k].side;
         const bool buy  = side == SIDE_BUY;
         const double c  = g_rates[i].close;
         string trendWhy = "", otherWhy = "";
         if(InpTrendFilter)
           {
            if(g_trend[i] == 0) otherWhy = "sin datos de tendencia";
            else if(buy && g_trend[i] < 0) trendWhy = "contra tendencia (" + TfName() + " bajista)";
            else if(!buy && g_trend[i] > 0) trendWhy = "contra tendencia (" + TfName() + " alcista)";
           }
         if(otherWhy == "" && InpBandFilter)
           {
            bool touched = false;
            for(int j = i; j > i - MathMax(1, InpBandBars) && j >= 0; j--)
              {
               if(!Valid(g_bbU[j])) continue;
               if(buy ? g_rates[j].low <= g_bbL[j] : g_rates[j].high >= g_bbU[j]) { touched = true; break; }
              }
            if(!touched) otherWhy = buy ? "no tocó la banda inferior" : "no tocó la banda superior";
           }
         if(otherWhy == "" && InpSlopeAB) otherWhy = SlopeWhy(i, buy);
         if(otherWhy == "" && InpRearm && !armed[side])
            otherWhy = "falta cruzar la media de Bollinger desde la última entrada";

         const double slD = StopDistance(i, buy, c);
         g_sig[k].slDist = slD;
         g_sig[k].result = 0;
         if(otherWhy != "")
           {
            g_sig[k].kind = KIND_GRAY;
            g_sig[k].why = trendWhy != "" ? trendWhy + "; " + otherWhy : otherWhy;
            g_sig[k].tp = 0;
           }
         else if(trendWhy == "")
           {
            g_sig[k].kind = KIND_A;
            g_sig[k].why = "";
            g_sig[k].tp = InpRR > 0 ? (buy ? c + slD * InpRR : c - slD * InpRR) : 0;
           }
         else
           {
            const double tp = Valid(g_bbM[i]) ? g_bbM[i] : 0;
            const string bWhy = TypeBWhy(i, buy, slD, tp);
            g_sig[k].tp = tp;
            if(bWhy == "") { g_sig[k].kind = KIND_B; g_sig[k].why = trendWhy; }
            else           { g_sig[k].kind = KIND_GRAY; g_sig[k].why = trendWhy + "; tipo B: " + bWhy; }
           }
         g_sig[k].okAB = g_sig[k].kind == KIND_A || (g_sig[k].kind == KIND_B && g_typeB);
         if(g_sig[k].okAB) { armed[side] = false; takenIdx[side] = i; }
         // Modo MEDIA: basta con que la media quede a favor (y el R:R mínimo, si se pide).
         g_sig[k].tpMid = Valid(g_bbM[i]) ? g_bbM[i] : 0;
         g_sig[k].resultMid = 0;
         g_sig[k].rMid = 0;
         const double rewMid = g_sig[k].tpMid > 0 ? (buy ? g_sig[k].tpMid - c : c - g_sig[k].tpMid) : 0;
         g_sig[k].medRaw = rewMid > 0 && rewMid >= slD * InpMediaMinRR;
         string mw = "";
         if(!g_sig[k].medRaw)
            mw = "el precio ya estaba al otro lado de la media" + (InpMediaMinRR > 0 ? " o con menos de " + DoubleToString(InpMediaMinRR, 1) + "R" : "");
         else if(InpMediaRearm && !mArmed[side])
            mw = "falta cerrar " + (buy ? "sobre" : "bajo") + " la media desde la última entrada";
         else if(mBlocked[side])
            mw = IntegerToString(mStreak[side]) + " pérdidas seguidas en " + (buy ? "compras" : "ventas") + ": en pausa hasta cerrar " + (buy ? "sobre" : "bajo") + " la media";
         else
           {
            if(InpSlopeFilter) mw = SlopeWhy(i, buy);
            if(mw == "" && InpMediaBandFilt) mw = BandWhy(i, buy);
           }
         g_sig[k].medWhy = mw;
         g_sig[k].medOk = mw == "";
         if(g_sig[k].medOk)
           {
            mArmed[side] = false;
            mTaken[side] = i;
            int ex; double r;
            g_sig[k].resultMid = MidTrade(i, buy, slD, g_sig[k].tpMid, ex, r);
            g_sig[k].rMid = r;
            if(ex >= 0)
              {
               const int m = ArraySize(pend);
               ArrayResize(pend, m + 1);
               pend[m].side = side; pend[m].exitIdx = ex; pend[m].res = g_sig[k].resultMid;
              }
           }
         g_sig[k].ok = g_media ? g_sig[k].medOk : g_sig[k].okAB;
        }
      // Tras una compra, el precio debe volver a la media (cerrar sobre ella) antes de otra compra; igual para ventas.
      if(Valid(g_bbM[i]))
        {
         if(!armed[SIDE_BUY]  && i > takenIdx[SIDE_BUY]  && g_rates[i].close > g_bbM[i]) armed[SIDE_BUY]  = true;
         if(!armed[SIDE_SELL] && i > takenIdx[SIDE_SELL] && g_rates[i].close < g_bbM[i]) armed[SIDE_SELL] = true;
         for(int s2 = 0; s2 < 2; s2++)
           {
            const bool crossed = s2 == SIDE_BUY ? g_rates[i].close > g_bbM[i] : g_rates[i].close < g_bbM[i];
            if(!crossed) continue;
            if(!mArmed[s2] && i > mTaken[s2]) mArmed[s2] = true;
            if(mBlocked[s2]) { mBlocked[s2] = false; mStreak[s2] = 0; }
           }
        }
     }
   g_medBlocked[0] = mBlocked[0];
   g_medBlocked[1] = mBlocked[1];
  }

// Recorre el historial tras cada señal A y B: ¿llegó antes al TP o al SL?
// Entrada al cierre de la vela de la señal, sin breakeven ni spread. Si una vela
// toca ambos, cuenta como SL (lo prudente).
// Desde el cierre de la vela i: 1 si llega antes al TP, -1 si al SL, 0 si ninguno aún.
int Outcome(const int i, const bool buy, const double slDist, const double tp)
  {
   const double c  = g_rates[i].close;
   const double sl = buy ? c - slDist : c + slDist;
   for(int j = i + 1; j < g_n; j++)
     {
      if(buy ? g_rates[j].low <= sl : g_rates[j].high >= sl) return -1;
      if(buy ? g_rates[j].high >= tp : g_rates[j].low <= tp) return 1;
     }
   return 0;
  }

// Operación a la media desde el cierre de la vela i: 1 gana, -1 pierde, 0 sigue abierta.
// Con InpTrailMid el objetivo es la media de cada vela (se mueve con el precio) y gana
// solo si sale a favor de la entrada; si no, el TP fijo es la media de la vela de la señal.
// Si una vela toca SL y objetivo, cuenta como SL. exitIdx: vela de salida; r: resultado en R.
int MidTrade(const int i, const bool buy, const double slDist, const double tpMid, int &exitIdx, double &r)
  {
   exitIdx = -1;
   r = 0;
   if(slDist <= 0) return 0;
   const double c   = g_rates[i].close;
   const double dir = buy ? 1.0 : -1.0;
   const double sl  = c - dir * slDist;
   for(int j = i + 1; j < g_n; j++)
     {
      if(buy ? g_rates[j].low <= sl : g_rates[j].high >= sl) { exitIdx = j; r = -1; return -1; }
      double px;
      if(InpTrailMid)
        {
         const double m = g_bbM[j];   // media de esa vela (la que se toca en vivo)
         if(!Valid(m) || !(buy ? g_rates[j].high >= m : g_rates[j].low <= m)) continue;
         px = buy ? MathMax(m, g_rates[j].open) : MathMin(m, g_rates[j].open);
        }
      else
        {
         if(tpMid <= 0 || !(buy ? g_rates[j].high >= tpMid : g_rates[j].low <= tpMid)) continue;
         px = tpMid;
        }
      exitIdx = j;
      r = dir * (px - c) / slDist;
      return r > 0 ? 1 : -1;
     }
   return 0;
  }

int OutcomeTarget(const int k, const bool mid)
  {
   const bool buy = g_sig[k].side == SIDE_BUY;
   if(mid) { int ex; double r; return MidTrade(g_sig[k].i, buy, g_sig[k].slDist, g_sig[k].tpMid, ex, r); }
   return Outcome(g_sig[k].i, buy, g_sig[k].slDist, g_sig[k].tp);
  }

void ComputeStats()
  {
   int n[3] = {0, 0, 0}, win[3] = {0, 0, 0}, loss[3] = {0, 0, 0};
   // MEDIA filtrada (resultado ya simulado en Classify) frente a MEDIA sin filtros.
   int mn = 0, mwin = 0, mloss = 0, rn = 0, rwin = 0, rloss = 0;
   double mR = 0, rR = 0;
   const int total = ArraySize(g_sig);
   for(int k = 0; k < total; k++)
     {
      if(!g_sig[k].medRaw || g_sig[k].i >= g_n - 1) continue;
      int ex; double r;
      const int res = MidTrade(g_sig[k].i, g_sig[k].side == SIDE_BUY, g_sig[k].slDist, g_sig[k].tpMid, ex, r);
      rn++; rR += r;
      if(res > 0) rwin++;
      if(res < 0) rloss++;
      if(!g_sig[k].medOk) continue;
      mn++; mR += g_sig[k].rMid;
      if(g_sig[k].resultMid > 0) mwin++;
      if(g_sig[k].resultMid < 0) mloss++;
     }
   for(int k = 0; k < total; k++)
     {
      const int kind = g_sig[k].kind;
      if(kind == KIND_GRAY || g_sig[k].tp <= 0) continue;
      const int  i   = g_sig[k].i;
      if(i >= g_n - 1) continue;                     // vela aún abierta
      const int res = OutcomeTarget(k, kind == KIND_B);
      g_sig[k].result = res;
      n[kind]++;
      if(res > 0) win[kind]++;
      if(res < 0) loss[kind]++;
     }
   string txt = "Historial (" + IntegerToString(g_n) + " velas, sin BE)  ";
   if(g_media)
     {
      // Con MEDIA activo se compara con y sin filtros (lo de A/B no aplica).
      txt += "MEDIA filtrada: " + StatText(mn, mwin, mloss, "media") + NetR(mn, mR);
      txt += "  |  sin filtros: " + StatText(rn, rwin, rloss, "media") + NetR(rn, rR);
     }
   else
     {
      txt += "A 1:" + DoubleToString(InpRR, 0) + ": " + StatText(n[KIND_A], win[KIND_A], loss[KIND_A], "TP");
      txt += "  |  B a la media: " + StatText(n[KIND_B], win[KIND_B], loss[KIND_B], "media");
      txt += "  |  MEDIA: " + StatText(mn, mwin, mloss, "media") + NetR(mn, mR);
     }
   g_stats = txt;
  }

string NetR(const int n, const double r)
  {
   if(n == 0) return "";
   return ", neto " + (r >= 0 ? "+" : "") + DoubleToString(r, 1) + "R";
  }

string StatText(const int n, const int win, const int loss, const string winName)
  {
   if(n == 0) return "sin señales";
   const int closed = win + loss;
   string t = IntegerToString(n) + " → " + IntegerToString(win) + " " + winName + ", " + IntegerToString(loss) + " SL";
   if(n - closed > 0) t += ", " + IntegerToString(n - closed) + " abiertas";
   if(closed > 0) t += " (" + DoubleToString(100.0 * win / closed, 0) + "%)";
   return t;
  }

string TfName()
  {
   string n = EnumToString(InpTrendTF);
   StringReplace(n, "PERIOD_", "");
   return n;
  }

bool Recalc()
  {
   ArraySetAsSeries(g_rates, false);
   const int got = CopyRates(_Symbol, _Period, 0, MathMax(InpBars, 100), g_rates);
   if(got <= 0) return false;
   g_n = got;
   const int cnt = ArraySize(g_src);
   for(int s = 0; s < cnt; s++)
     {
      if(g_src[s].key == "RSI") CalcRSI(InpRsiPeriod, g_src[s].val);
      else if(g_src[s].key == "STOCH1") CalcStoch(InpSt1K, InpSt1Smooth, InpSt1D, g_src[s].val, g_src[s].d);
      else if(g_src[s].key == "STOCH2") CalcStoch(InpSt2K, InpSt2Smooth, InpSt2D, g_src[s].val, g_src[s].d);
      else if(g_src[s].key == "STOCH3") CalcStoch(InpSt3K, InpSt3Smooth, InpSt3D, g_src[s].val, g_src[s].d);
     }
   CalcContext();
   CalcTrend();
   ComputeSignals();
   Classify();
   ComputeStats();
   return true;
  }

// Índice en g_sig de la señal del lado `side` en la vela `i`, o -1.
int SignalAt(const int i, const int side)
  {
   for(int k = ArraySize(g_sig) - 1; k >= 0; k--)
      if(g_sig[k].i == i && g_sig[k].side == side) return k;
   return -1;
  }

//+------------------------------------------------------------------+
//| Flechas                                                           |
//+------------------------------------------------------------------+
void DrawArrows()
  {
   // Se redibuja solo si el conjunto de señales cambió.
   string sigKey = "";
   const int total = ArraySize(g_sig);
   for(int k = 0; k < total; k++)
      sigKey += IntegerToString((long)g_sig[k].time) + (g_sig[k].side == SIDE_BUY ? "b" : "s") + IntegerToString(g_sig[k].kind) + (g_sig[k].ok ? "1" : "0") + (g_media ? "m" : "");
   if(sigKey == g_drawnSig) return;
   g_drawnSig = sigKey;

   ObjectsDeleteAll(0, PFX + "A_");
   const int start = (InpArrowsShown > 0) ? MathMax(0, total - InpArrowsShown) : 0;
   for(int k = start; k < total; k++)
     {
      const OtSignal s = g_sig[k];
      if(!InpShowFiltered && (g_media ? !s.medOk : s.kind == KIND_GRAY)) continue;
      const bool buy = s.side == SIDE_BUY;
      const string name = PFX + "A_" + IntegerToString((long)s.time) + (buy ? "_B" : "_S");
      const double price = buy ? g_rates[s.i].low : g_rates[s.i].high;
      if(!ObjectCreate(0, name, OBJ_ARROW, 0, s.time, price)) continue;
      ObjectSetInteger(0, name, OBJPROP_ARROWCODE, buy ? 233 : 234);
      ObjectSetInteger(0, name, OBJPROP_ANCHOR, buy ? ANCHOR_TOP : ANCHOR_BOTTOM);
      color col;
      if(g_media) col = s.medOk ? InpMediaColor : InpFilteredColor;
      else        col = s.kind == KIND_A ? (buy ? InpBuyColor : InpSellColor) : s.kind == KIND_B ? InpTypeBColor : InpFilteredColor;
      ObjectSetInteger(0, name, OBJPROP_COLOR, col);
      ObjectSetInteger(0, name, OBJPROP_WIDTH, s.ok || (!g_media && s.kind == KIND_A) ? 2 : 1);
      ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
      ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
      string tip = (buy ? "BUY " : "SELL ") + TimeToString(s.time);
      if(g_media)
        {
         if(s.medOk) tip += "  —  modo MEDIA, TP en la media" + (s.resultMid > 0 ? "  →  ganó " : s.resultMid < 0 ? "  →  perdió " : "  →  sin resolver")
                         + (s.resultMid != 0 ? DoubleToString(s.rMid, 2) + "R" : "");
         else tip += "  —  modo MEDIA, descartada: " + s.medWhy;
         ObjectSetString(0, name, OBJPROP_TOOLTIP, tip);
         continue;
        }
      if(s.kind == KIND_A) tip += "  —  tipo A (1:" + DoubleToString(InpRR, 0) + ")";
      else if(s.kind == KIND_B) tip += "  —  tipo B, TP en la media" + (g_typeB ? "" : " (tipo B apagado)") + " — " + s.why;
      else tip += "  —  descartada: " + s.why;
      if(s.kind != KIND_GRAY) tip += s.result > 0 ? "  →  llegó al TP" : s.result < 0 ? "  →  tocó el SL" : "  →  sin resolver";
      ObjectSetString(0, name, OBJPROP_TOOLTIP, tip);
     }
   ChartRedraw();
  }

//+------------------------------------------------------------------+
//| Panel: botón OPERACIÓN ON/OFF + lote, abajo a la izquierda        |
//+------------------------------------------------------------------+
void MakeObj(const string name, const ENUM_OBJECT type, const int x, const int y, const int w, const int h)
  {
   if(ObjectFind(0, name) < 0) ObjectCreate(0, name, type, 0, 0, 0);
   ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_LOWER);
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, name, OBJPROP_XSIZE, w);
   ObjectSetInteger(0, name, OBJPROP_YSIZE, h);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_HIDDEN, true);
   ObjectSetInteger(0, name, OBJPROP_ZORDER, 100);
   ObjectSetString(0, name, OBJPROP_FONT, "Consolas");
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 9);
  }

void BuildPanel()
  {
   // Una sola línea abajo a la izquierda: OPERACIÓN, TIPO B, MODO MEDIA y lote.
   // En las esquinas inferiores el punto de anclaje de botones y casillas es
   // su esquina superior izquierda, así que la distancia Y incluye la altura.
   const int m = 6, h = 18, y = m + h;
   int x = m;
   MakeObj(PFX + "BTN",   OBJ_BUTTON, x, y, 74, h);  x += 74 + 3;
   MakeObj(PFX + "BTNB",  OBJ_BUTTON, x, y, 70, h);  x += 70 + 3;
   MakeObj(PFX + "BTNM",  OBJ_BUTTON, x, y, 70, h);  x += 70 + 8;
   MakeObj(PFX + "LOTDN", OBJ_BUTTON, x, y, 16, h);  x += 16 + 1;
   MakeObj(PFX + "LOT",   OBJ_EDIT,   x, y, 40, h);  x += 40 + 1;
   MakeObj(PFX + "LOTUP", OBJ_BUTTON, x, y, 16, h);
   const string small[3] = { "BTN", "BTNB", "BTNM" };
   for(int b = 0; b < 3; b++) ObjectSetInteger(0, PFX + small[b], OBJPROP_FONTSIZE, 7);
   const string steps[2] = { "LOTDN", "LOTUP" };
   for(int b = 0; b < 2; b++)
     {
      const string nm = PFX + steps[b];
      ObjectSetString(0, nm, OBJPROP_TEXT, b == 0 ? "-" : "+");
      ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 9);
      ObjectSetInteger(0, nm, OBJPROP_COLOR, clrWhite);
      ObjectSetInteger(0, nm, OBJPROP_BGCOLOR, C'45,45,45');
      ObjectSetInteger(0, nm, OBJPROP_BORDER_COLOR, C'80,80,80');
      ObjectSetString(0, nm, OBJPROP_TOOLTIP, b == 0 ? "Bajar lote 0.01" : "Subir lote 0.01");
     }
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_FONTSIZE, 8);
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_ALIGN, ALIGN_CENTER);
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_COLOR, clrWhite);
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_BGCOLOR, C'20,20,20');
   ObjectSetInteger(0, PFX + "LOT", OBJPROP_BORDER_COLOR, C'80,80,80');
   ObjectSetString(0, PFX + "LOT", OBJPROP_TOOLTIP, "Lote");
   // Historial y última señal: letra chica, arriba a la izquierda.
   const string texts[2] = { "STATS", "INFO" };
   for(int b = 0; b < 2; b++)
     {
      const string nm = PFX + texts[b];
      MakeObj(nm, OBJ_LABEL, m, 20 + b * 11, 0, 0);
      ObjectSetInteger(0, nm, OBJPROP_CORNER, CORNER_LEFT_UPPER);
      ObjectSetInteger(0, nm, OBJPROP_ANCHOR, ANCHOR_LEFT_UPPER);
      ObjectSetInteger(0, nm, OBJPROP_FONTSIZE, 6);
      ObjectSetInteger(0, nm, OBJPROP_COLOR, b == 0 ? C'150,150,150' : clrSilver);
     }
   ObjectDelete(0, PFX + "LOTLBL");
   UpdatePanel();
  }

int CountPositions(const int side)
  {
   int c = 0;
   for(int k = PositionsTotal() - 1; k >= 0; k--)
     {
      const ulong t = PositionGetTicket(k);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != g_magic) continue;
      const long type = PositionGetInteger(POSITION_TYPE);
      if(side < 0 || (side == SIDE_BUY && type == POSITION_TYPE_BUY) || (side == SIDE_SELL && type == POSITION_TYPE_SELL)) c++;
     }
   return c;
  }

void UpdatePanel()
  {
   const string btn = PFX + "BTN";
   ObjectSetString(0, btn, OBJPROP_TEXT, g_on ? "OPERACIÓN ON" : "OPERACIÓN OFF");
   ObjectSetInteger(0, btn, OBJPROP_BGCOLOR, g_on ? C'0,140,70' : C'110,30,30');
   ObjectSetInteger(0, btn, OBJPROP_BORDER_COLOR, g_on ? C'0,230,118' : C'200,60,60');
   ObjectSetInteger(0, btn, OBJPROP_COLOR, clrWhite);
   ObjectSetInteger(0, btn, OBJPROP_STATE, false);
   ObjectSetString(0, PFX + "LOT", OBJPROP_TEXT, DoubleToString(g_lot, LotDigits()));
   const string bb = PFX + "BTNB";
   ObjectSetString(0, bb, OBJPROP_TEXT, g_media ? "TIPO B —" : g_typeB ? "TIPO B ON" : "TIPO B OFF");
   ObjectSetInteger(0, bb, OBJPROP_BGCOLOR, !g_media && g_typeB ? C'150,95,0' : C'50,50,50');
   ObjectSetInteger(0, bb, OBJPROP_BORDER_COLOR, !g_media && g_typeB ? InpTypeBColor : C'90,90,90');
   ObjectSetInteger(0, bb, OBJPROP_COLOR, g_media ? C'120,120,120' : clrWhite);
   const string bm = PFX + "BTNM";
   ObjectSetString(0, bm, OBJPROP_TEXT, g_media ? "MEDIA ON" : "MEDIA OFF");
   ObjectSetInteger(0, bm, OBJPROP_BGCOLOR, g_media ? C'0,95,140' : C'50,50,50');
   ObjectSetInteger(0, bm, OBJPROP_BORDER_COLOR, g_media ? InpMediaColor : C'90,90,90');
   ObjectSetInteger(0, bm, OBJPROP_COLOR, clrWhite);
   ObjectSetInteger(0, bm, OBJPROP_STATE, false);
   ObjectSetString(0, bm, OBJPROP_TOOLTIP, "Opera las señales con TP en la media de Bollinger, sin reglas A/B; filtros propios: rearme, pausa por lado, pendiente y bandas");
   ObjectSetInteger(0, bb, OBJPROP_STATE, false);
   ObjectSetString(0, bb, OBJPROP_TOOLTIP, "Operar señales contra la tendencia de " + TfName() + " con TP en la media de Bollinger y lote al " + DoubleToString(InpTypeBLotPct, 0) + "%");
   ObjectSetString(0, PFX + "STATS", OBJPROP_TEXT, g_stats);

   string info = "Última señal: " + g_lastSigText + "  |  Posiciones: " + IntegerToString(CountPositions(-1));
   if(g_on && Paused()) info += "  |  En pausa hasta mañana: " + IntegerToString(PauseLimit()) + " pérdidas seguidas";
   if(g_media && g_medBlocked[SIDE_BUY])  info += "  |  Compras en pausa hasta cerrar sobre la media";
   if(g_media && g_medBlocked[SIDE_SELL]) info += "  |  Ventas en pausa hasta cerrar bajo la media";
   if(g_on && (!TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !MQLInfoInteger(MQL_TRADE_ALLOWED)))
      info += "  |  ¡Trading algorítmico desactivado!";
   ObjectSetString(0, PFX + "INFO", OBJPROP_TEXT, info);
   ChartRedraw();
  }

//+------------------------------------------------------------------+
//| Lote                                                              |
//+------------------------------------------------------------------+
int LotDigits()
  {
   const double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   int d = 0;
   double s = step;
   while(d < 8 && MathAbs(s - MathRound(s)) > 1e-9) { s *= 10; d++; }
   return d;
  }

double NormalizeLot(double lot)
  {
   const double mn = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   const double mx = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   const double st = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   if(st > 0) lot = MathRound(lot / st) * st;
   lot = MathMax(mn, MathMin(mx, lot));
   return NormalizeDouble(lot, LotDigits());
  }

//+------------------------------------------------------------------+
//| Operaciones                                                       |
//+------------------------------------------------------------------+
void ClosePositions(const int side)
  {
   for(int k = PositionsTotal() - 1; k >= 0; k--)
     {
      const ulong t = PositionGetTicket(k);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != g_magic) continue;
      const long type = PositionGetInteger(POSITION_TYPE);
      if((side == SIDE_BUY && type == POSITION_TYPE_BUY) || (side == SIDE_SELL && type == POSITION_TYPE_SELL))
         if(!g_trade.PositionClose(t))
            PrintFormat("OpenTerminal: no se pudo cerrar #%I64u: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
     }
  }

// Pérdidas seguidas de hoy (servidor) de este gráfico, contando desde la última operación cerrada.
int ConsecLossesToday()
  {
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   dt.hour = 0; dt.min = 0; dt.sec = 0;
   if(!HistorySelect(StructToTime(dt), TimeCurrent() + 60)) return 0;
   int streak = 0;
   const int deals = HistoryDealsTotal();
   for(int k = 0; k < deals; k++)
     {
      const ulong t = HistoryDealGetTicket(k);
      if(t == 0) continue;
      if(HistoryDealGetString(t, DEAL_SYMBOL) != _Symbol || HistoryDealGetInteger(t, DEAL_MAGIC) != g_magic) continue;
      const long entry = HistoryDealGetInteger(t, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY) continue;
      const double pnl = HistoryDealGetDouble(t, DEAL_PROFIT) + HistoryDealGetDouble(t, DEAL_SWAP) + HistoryDealGetDouble(t, DEAL_COMMISSION);
      streak = pnl < 0 ? streak + 1 : 0;
     }
   return streak;
  }

int  PauseLimit() { return g_media ? InpMediaMaxLoss : InpMaxConsecLoss; }
bool Paused() { return PauseLimit() > 0 && ConsecLossesToday() >= PauseLimit(); }

// Distancia del stop loss para una entrada en `price` desde la señal de la vela `i`.
double StopDistance(const int i, const bool buy, const double price)
  {
   const double atr = Valid(g_atr[i]) ? g_atr[i] : 0;
   double d = 0;
   if(InpSLMode == OT_SL_FIXED) d = InpSLDist;
   else if(InpSLMode == OT_SL_ATR) d = atr * InpAtrMult;
   else
     {
      // Detrás del mínimo (compra) o máximo (venta) de las últimas velas, con un margen.
      double ext = buy ? DBL_MAX : -DBL_MAX;
      for(int j = i; j > i - MathMax(1, InpSwingBars) && j >= 0; j--)
         ext = buy ? MathMin(ext, g_rates[j].low) : MathMax(ext, g_rates[j].high);
      const double level = buy ? ext - InpSwingBuffer * atr : ext + InpSwingBuffer * atr;
      d = buy ? price - level : level - price;
     }
   if(InpSLMode != OT_SL_FIXED) d = MathMax(d, InpMinSLAtr * atr);
   // Lo que exige el bróker como distancia mínima.
   const double minStop = (SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL) + 1) * _Point;
   return MathMax(d, minStop);
  }

void OnSignal(const int k)
  {
   const int  side = g_sig[k].side;
   const int  i    = g_sig[k].i;
   const bool buy  = side == SIDE_BUY;
   g_lastSigText = (buy ? "BUY " : "SELL ") + ((g_media ? "(M) " : g_sig[k].kind == KIND_B ? "(B) " : "")) + TimeToString(g_sig[k].time, TIME_DATE | TIME_MINUTES);
   if(InpAlert && !MQLInfoInteger(MQL_TESTER))
      Alert("OpenTerminal ", _Symbol, " ", EnumToString(_Period), ": señal ", buy ? "BUY" : "SELL", g_media ? " (modo MEDIA)" : g_sig[k].kind == KIND_B ? " (tipo B, TP en la media)" : "");

   if(!g_on) { UpdatePanel(); return; }

   if(InpExitOnOpposite) ClosePositions(buy ? SIDE_SELL : SIDE_BUY);

   const bool allowed = InpDirection == OT_DIR_BOTH || (buy && InpDirection == OT_DIR_LONG) || (!buy && InpDirection == OT_DIR_SHORT);
   if(!allowed || (InpOnePosition && CountPositions(side) > 0)) { UpdatePanel(); return; }
   if(Paused())
     {
      Print("OpenTerminal ", _Symbol, ": señal ignorada, pausa por ", PauseLimit(), " pérdidas seguidas hoy");
      UpdatePanel();
      return;
     }

   const bool   isMed = g_media;
   const bool   isB   = !isMed && g_sig[k].kind == KIND_B;
   const double lot   = NormalizeLot(isMed ? g_lot * InpMediaLotPct / 100.0 : isB ? g_lot * InpTypeBLotPct / 100.0 : g_lot);
   const double price = buy ? SymbolInfoDouble(_Symbol, SYMBOL_ASK) : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   const double dir   = buy ? 1.0 : -1.0;
   const double slD   = StopDistance(i, buy, price);
   const double sl    = NormalizeDouble(price - dir * slD, _Digits);
   double tp = 0;
   string cmt;
   if(isMed)
     {
      tp = NormalizeDouble(g_sig[k].tpMid, _Digits);
      const double reward = buy ? tp - price : price - tp;
      if(reward <= 0 || reward < slD * InpMediaMinRR)
        {
         PrintFormat("OpenTerminal %s: modo MEDIA, señal ignorada: la media ya no queda a favor (%.2fR)", _Symbol, reward / slD);
         UpdatePanel();
         return;
        }
      cmt = "OpenTerminal M " + (buy ? "BUY" : "SELL") + " media";
     }
   else if(isB)
     {
      // TP en la media de Bollinger de la vela de la señal; se comprueba otra vez con el precio real.
      tp = NormalizeDouble(g_sig[k].tp, _Digits);
      const double reward = buy ? tp - price : price - tp;
      if(reward < slD * InpTypeBMinRR)
        {
         PrintFormat("OpenTerminal %s: tipo B ignorada, hasta la media solo hay %.2fR", _Symbol, reward / slD);
         UpdatePanel();
         return;
        }
      cmt = "OpenTerminal B " + (buy ? "BUY" : "SELL") + " media";
     }
   else
     {
      const double tpD = InpRR > 0 ? slD * InpRR : 0;
      tp  = tpD > 0 ? NormalizeDouble(price + dir * tpD, _Digits) : 0;
      cmt = "OpenTerminal A " + (buy ? "BUY" : "SELL") + " 1:" + DoubleToString(InpRR, 1);
     }

   const bool ok = buy ? g_trade.Buy(lot, _Symbol, 0, sl, tp, cmt)
                       : g_trade.Sell(lot, _Symbol, 0, sl, tp, cmt);
   if(!ok)
      PrintFormat("OpenTerminal: orden %s %.2f falló: %d %s", buy ? "BUY" : "SELL", lot, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
   UpdatePanel();
  }

// Breakeven: cuando el precio avanza InpBETriggerR veces el riesgo inicial, el SL pasa a la entrada.
// El riesgo inicial es la distancia entrada-SL mientras el SL sigue en contra; una vez movido
// (SL en la entrada o mejor) la posición ya no se toca.
void ManageBreakEven()
  {
   if(!InpBreakEven || InpBETriggerR <= 0) return;
   const double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   const double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   const double minDist = (MathMax(SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL),
                                   SymbolInfoInteger(_Symbol, SYMBOL_TRADE_FREEZE_LEVEL)) + 1) * _Point;
   for(int k = PositionsTotal() - 1; k >= 0; k--)
     {
      const ulong t = PositionGetTicket(k);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != g_magic) continue;
      const bool   buy  = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      const double open = PositionGetDouble(POSITION_PRICE_OPEN);
      const double sl   = PositionGetDouble(POSITION_SL);
      const double tp   = PositionGetDouble(POSITION_TP);
      if(sl <= 0) continue;
      const string pc = PositionGetString(POSITION_COMMENT);
      if(StringFind(pc, "OpenTerminal B") == 0) continue;                    // tipo B: objetivo corto, sin breakeven
      if(StringFind(pc, "OpenTerminal M") == 0 && !InpMediaBE) continue;   // MEDIA: breakeven opcional
      const double risk = buy ? open - sl : sl - open;
      if(risk <= 0) continue;                                  // ya está en breakeven o mejor
      const double price = buy ? bid : ask;                    // precio al que se cerraría
      const double gain  = buy ? price - open : open - price;
      if(gain < risk * InpBETriggerR) continue;
      const double newSL = NormalizeDouble(buy ? open + InpBEOffsetPts * _Point : open - InpBEOffsetPts * _Point, _Digits);
      // El bróker exige una distancia mínima entre el precio y el SL.
      if(buy ? price - newSL < minDist : newSL - price < minDist) continue;
      if(g_trade.PositionModify(t, newSL, tp))
         PrintFormat("OpenTerminal: #%I64u a breakeven (SL %s)", t, DoubleToString(newSL, _Digits));
      else
         PrintFormat("OpenTerminal: no se pudo mover #%I64u a breakeven: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
     }
  }

// MEDIA y tipo B: se cierra a mercado apenas el precio toca la media de Bollinger
// de la vela en curso (la línea que se ve en el gráfico). El TP del bróker queda
// de respaldo, por si el EA se desconecta: la media de la última vela cerrada,
// alejada InpMidBackupAtr x ATR a favor, y se mueve una vez por vela.
void ManageMidTP()
  {
   if(!InpTrailMid || g_n < 2 || !Valid(g_bbM[g_n - 1]) || !Valid(g_bbM[g_n - 2])) return;
   const double live   = g_bbM[g_n - 1];
   const double closed = g_bbM[g_n - 2];
   const double atr    = Valid(g_atr[g_n - 2]) ? g_atr[g_n - 2] : 0;
   const double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   const double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   const double minDist = (MathMax(SymbolInfoInteger(_Symbol, SYMBOL_TRADE_STOPS_LEVEL),
                                   SymbolInfoInteger(_Symbol, SYMBOL_TRADE_FREEZE_LEVEL)) + 1) * _Point;
   for(int k = PositionsTotal() - 1; k >= 0; k--)
     {
      const ulong t = PositionGetTicket(k);
      if(t == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol || PositionGetInteger(POSITION_MAGIC) != g_magic) continue;
      const string pc = PositionGetString(POSITION_COMMENT);
      if(StringFind(pc, "OpenTerminal B") != 0 && StringFind(pc, "OpenTerminal M") != 0) continue;
      const bool   buy   = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      const double tp    = PositionGetDouble(POSITION_TP);
      const double sl    = PositionGetDouble(POSITION_SL);
      const double price = buy ? bid : ask;                    // precio al que se cerraría
      if(buy ? price >= live : price <= live)
        {
         if(g_trade.PositionClose(t))
            PrintFormat("OpenTerminal: #%I64u cerrada en la media %s (precio %s)", t, DoubleToString(live, _Digits), DoubleToString(price, _Digits));
         else if(g_trade.ResultRetcode() != TRADE_RETCODE_POSITION_CLOSED)
            PrintFormat("OpenTerminal: no se pudo cerrar #%I64u en la media: %d %s", t, g_trade.ResultRetcode(), g_trade.ResultRetcodeDescription());
         continue;
        }
      // Abierta en la vela en curso: conserva el TP de la entrada hasta que esta vela cierre.
      if((datetime)PositionGetInteger(POSITION_TIME) >= g_rates[g_n - 1].time) continue;
      const double backup = NormalizeDouble(buy ? closed + InpMidBackupAtr * atr : closed - InpMidBackupAtr * atr, _Digits);
      if(MathAbs(tp - backup) < _Point / 2) continue;
      if(buy ? backup - price < minDist : price - backup < minDist) continue;
      if(g_trade.PositionModify(t, sl, backup))
         PrintFormat("OpenTerminal: #%I64u TP de respaldo %s (media %s)", t, DoubleToString(backup, _Digits), DoubleToString(closed, _Digits));
     }
  }

// Actúa una sola vez por vela y lado, y solo con señales que pasan los filtros.
void CheckBar(const int i)
  {
   if(i < 0 || i >= g_n) return;
   const datetime t = g_rates[i].time;
   for(int side = 0; side < 2; side++)
     {
      if(g_handled[side] == t) continue;
      const int k = SignalAt(i, side);
      if(k < 0 || !g_sig[k].ok) continue;
      g_handled[side] = t;
      OnSignal(k);
     }
  }

//+------------------------------------------------------------------+
//| Ciclo de vida                                                     |
//+------------------------------------------------------------------+
void AddSource(const string key, const string label, const bool hasD, const double os, const double ob)
  {
   const int m = ArraySize(g_src);
   ArrayResize(g_src, m + 1);
   g_src[m].key = key;
   g_src[m].label = label;
   g_src[m].hasD = hasD;
   g_src[m].os = os;
   g_src[m].ob = ob;
  }

string StochLabel(const string k, const int a, const int b, const int c)
  { return k + "(" + IntegerToString(a) + "," + IntegerToString(b) + "," + IntegerToString(c) + ")"; }

long AutoMagic()
  {
   // Estable entre reinicios: depende del símbolo y del marco temporal.
   long h = 0;
   const string s = _Symbol;
   for(int k = 0; k < StringLen(s); k++) h = (h * 31 + StringGetCharacter(s, k)) % 100000;
   return 770000000 + h * 1000 + (PeriodSeconds(_Period) / 60) % 1000;
  }

int OnInit()
  {
   ArrayResize(g_src, 0);
   if(InpUseRSI) AddSource("RSI", "RSI(" + IntegerToString(InpRsiPeriod) + ")", false, InpRsiOversold, InpRsiOverbought);
   if(InpUseSt1) AddSource("STOCH1", StochLabel("STOCH1", InpSt1K, InpSt1Smooth, InpSt1D), true, InpSt1OS, InpSt1OB);
   if(InpUseSt2) AddSource("STOCH2", StochLabel("STOCH2", InpSt2K, InpSt2Smooth, InpSt2D), true, InpSt2OS, InpSt2OB);
   if(InpUseSt3) AddSource("STOCH3", StochLabel("STOCH3", InpSt3K, InpSt3Smooth, InpSt3D), true, InpSt3OS, InpSt3OB);

   // Igual que en OpenTerminal: un estocástico de confirmación que no vota se ignora.
   g_conf = -1;
   const string confKey = InpConfirm == OT_CONFIRM_STOCH1 ? "STOCH1" : InpConfirm == OT_CONFIRM_STOCH2 ? "STOCH2"
                        : InpConfirm == OT_CONFIRM_STOCH3 ? "STOCH3" : "";
   for(int s = 0; s < ArraySize(g_src); s++)
      if(g_src[s].key == confKey && g_src[s].hasD) g_conf = s;

   g_magic = InpMagic != 0 ? InpMagic : AutoMagic();
   g_trade.SetExpertMagicNumber(g_magic);
   g_trade.SetDeviationInPoints(InpSlippage);
   g_trade.SetTypeFillingBySymbol(_Symbol);

   // Estado guardado de este gráfico (sobrevive a cambios de marco y reinicios).
   g_on  = GlobalVariableCheck(GvName("on"))  ? GlobalVariableGet(GvName("on")) > 0.5 : false;
   g_lot = GlobalVariableCheck(GvName("lot")) ? GlobalVariableGet(GvName("lot")) : InpLot;
   g_typeB = GlobalVariableCheck(GvName("typeB")) ? GlobalVariableGet(GvName("typeB")) > 0.5 : InpTypeB;
   g_media = GlobalVariableCheck(GvName("media")) ? GlobalVariableGet(GvName("media")) > 0.5 : InpMedia;
   if(MQLInfoInteger(MQL_TESTER)) { g_on = true; g_lot = InpLot; g_typeB = InpTypeB; g_media = InpMedia; }
   g_lot = NormalizeLot(g_lot);

   // Las señales que ya existen al arrancar no se operan: solo las nuevas.
   g_drawnSig = "";
   g_lastBar = iTime(_Symbol, _Period, 0);
   g_handled[0] = g_handled[1] = 0;
   if(Recalc())
     {
      if(g_n > 0) g_handled[0] = g_handled[1] = g_rates[g_n - 1].time;
      DrawArrows();
      const int total = ArraySize(g_sig);
      int best = -1;
      for(int k = 0; k < total; k++) if(g_sig[k].ok) best = k;
      if(best >= 0)
         g_lastSigText = (g_sig[best].side == SIDE_BUY ? "BUY " : "SELL ") + (g_media ? "(M) " : g_sig[best].kind == KIND_B ? "(B) " : "")
                       + TimeToString(g_sig[best].time, TIME_DATE | TIME_MINUTES);
     }
   if(!MQLInfoInteger(MQL_TESTER)) BuildPanel();
   EventSetTimer(1);
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason)
  {
   EventKillTimer();
   ObjectsDeleteAll(0, PFX);
   if(reason == REASON_REMOVE)
     {
      GlobalVariableDel(GvName("on"));
      GlobalVariableDel(GvName("lot"));
      GlobalVariableDel(GvName("typeB"));
      GlobalVariableDel(GvName("media"));
     }
   ChartRedraw();
  }

void Evaluate()
  {
   if(!Recalc() || g_n < 2) return;
   DrawArrows();
   ManageMidTP();
   const datetime cur = g_rates[g_n - 1].time;
   // En modo MEDIA se entra apenas aparece la señal en la vela abierta; si recién
   // aparece en el último tick, se toma al cerrar (g_handled evita repetir).
   const bool openBar = InpTradeOpenBar || (g_media && InpMediaOpenBar);
   if(openBar)
      CheckBar(g_n - 1);                // la señal puede aparecer y desaparecer dentro de la vela
   if(cur != g_lastBar && (!openBar || g_media))
      CheckBar(g_n - 2);                // vela recién cerrada: señal definitiva
   g_lastBar = cur;
  }

void OnTick()  { ManageBreakEven(); Evaluate(); }
void OnTimer() { if(!MQLInfoInteger(MQL_TESTER)) UpdatePanel(); }

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
  {
   if(id == CHARTEVENT_OBJECT_CLICK && sparam == PFX + "BTN")
     {
      g_on = !g_on;
      GlobalVariableSet(GvName("on"), g_on ? 1 : 0);
      Print("OpenTerminal ", _Symbol, " ", EnumToString(_Period), ": operación ", g_on ? "ON" : "OFF");
      UpdatePanel();
     }
   else if(id == CHARTEVENT_OBJECT_CLICK && sparam == PFX + "BTNM")
     {
      g_media = !g_media;
      GlobalVariableSet(GvName("media"), g_media ? 1 : 0);
      Print("OpenTerminal ", _Symbol, " ", EnumToString(_Period), ": modo MEDIA ", g_media ? "ON" : "OFF");
      if(Recalc()) DrawArrows();
      UpdatePanel();
     }
   else if(id == CHARTEVENT_OBJECT_CLICK && sparam == PFX + "BTNB")
     {
      ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
      if(g_media) { UpdatePanel(); return; }      // en modo MEDIA las reglas A/B no se usan
      g_typeB = !g_typeB;
      GlobalVariableSet(GvName("typeB"), g_typeB ? 1 : 0);
      Print("OpenTerminal ", _Symbol, " ", EnumToString(_Period), ": tipo B ", g_typeB ? "ON" : "OFF");
      // Cambia qué señales se operan (y con ello la regla de una entrada por movimiento).
      if(Recalc()) DrawArrows();
      UpdatePanel();
     }
   else if(id == CHARTEVENT_OBJECT_CLICK && (sparam == PFX + "LOTUP" || sparam == PFX + "LOTDN"))
     {
      // Paso de 0.01 (o el paso mínimo del bróker si es mayor); nunca por debajo del lote mínimo.
      const double step = MathMax(0.01, SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP));
      const double next = g_lot + (sparam == PFX + "LOTUP" ? step : -step);
      g_lot = NormalizeLot(MathMax(next, 0.0));
      GlobalVariableSet(GvName("lot"), g_lot);
      ObjectSetInteger(0, sparam, OBJPROP_STATE, false);
      UpdatePanel();
     }
   else if(id == CHARTEVENT_OBJECT_ENDEDIT && sparam == PFX + "LOT")
     {
      string txt = ObjectGetString(0, PFX + "LOT", OBJPROP_TEXT);
      StringReplace(txt, ",", ".");
      const double v = StringToDouble(txt);
      if(v > 0) g_lot = NormalizeLot(v);
      GlobalVariableSet(GvName("lot"), g_lot);
      UpdatePanel();
     }
  }
//+------------------------------------------------------------------+
