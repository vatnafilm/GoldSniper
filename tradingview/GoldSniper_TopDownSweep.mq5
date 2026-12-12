//+------------------------------------------------------------------+
//| GoldSniper · Top-down Sweep (XAUUSD, M5 chart)                    |
//| The same rule as the GoldSniper website's "Top-down Sweep · 5m".  |
//|                                                                  |
//| BUY (SELL is the mirror image):                                  |
//|  1. Trend: last closed 1H candle: close > EMA20 > EMA50.          |
//|  2. Sweep: a 5m candle trades below the low of the last closed    |
//|     15m candle. The setup waits up to 24 5m candles (2 hours).    |
//|     A 5m close under the 1H EMA50 cancels it.                     |
//|  3. Entry: a 5m candle closes above the highest high of the 6     |
//|     candles before it (MSS), 07:00-20:00 UTC (London + New York). |
//|  4. SL: 0.10 under the lowest low since the sweep. Skipped if the |
//|     SL is under $10 or over $15 from the entry.                   |
//|  5. TP1 / TP2 / TP3 = 1.5R / 3R / 4.5R.                           |
//|                                                                  |
//| 1H and 15m candles are built from the M5 bars themselves, so the  |
//| indicator reads exactly what the website reads.                   |
//| It only draws and alerts: it never places orders.                 |
//| Not financial advice: test on a demo account first.               |
//+------------------------------------------------------------------+
#property copyright   "GoldSniper"
#property version     "1.00"
#property description "Top-down Sweep: 1H trend + 15m sweep + 5m MSS. Use on an M5 chart."
#property indicator_chart_window
#property indicator_buffers 5
#property indicator_plots   5

#property indicator_label1  "1H EMA20"
#property indicator_type1   DRAW_LINE
#property indicator_color1  clrGoldenrod
#property indicator_width1  1

#property indicator_label2  "1H EMA50"
#property indicator_type2   DRAW_LINE
#property indicator_color2  clrMediumSlateBlue
#property indicator_width2  2

#property indicator_label3  "Sweep level"
#property indicator_type3   DRAW_ARROW
#property indicator_color3  clrDimGray
#property indicator_width3  1

#property indicator_label4  "TDS BUY"
#property indicator_type4   DRAW_ARROW
#property indicator_color4  clrLime
#property indicator_width4  3

#property indicator_label5  "TDS SELL"
#property indicator_type5   DRAW_ARROW
#property indicator_color5  clrRed
#property indicator_width5  3

enum ENUM_TDS_SWEEP { SWEEP_15M = 15, SWEEP_1H = 60 };

input ENUM_TDS_SWEEP SweepCandle    = SWEEP_15M; // Sweep candle
input int            WaitBars       = 24;        // Wait for MSS (M5 candles)
input bool           LondonNyOnly   = true;      // Only 07:00-20:00 UTC
input double         MinSl          = 10.0;      // Smallest SL ($)
input double         MaxSl          = 15.0;      // Largest SL ($)
input double         Tp1R           = 1.5;       // TP1 (R)
input double         Tp2R           = 3.0;       // TP2 (R)
input double         Tp3R           = 4.5;       // TP3 (R)
input int            ServerUtcOffset = 0;        // Broker server time minus UTC, hours (Exness = 0)
input bool           DrawTradeLines = true;      // Draw entry, SL, TP lines
input int            LineBars       = 36;        // Line length (bars)
input bool           ShowSkipped    = true;      // Mark setups skipped for SL size
input bool           AlertPopup     = true;      // Pop-up alert on a new signal
input bool           AlertPush      = false;     // Push to the MT5 phone app
input int            MaxBars        = 20000;     // Bars to scan

double bE20[], bE50[], bZone[], bBuy[], bSell[];
datetime lastBar = 0;
datetime lastAlert = 0;
const string PFX = "TDS_";

//+------------------------------------------------------------------+
int OnInit()
{
   SetIndexBuffer(0, bE20, INDICATOR_DATA);
   SetIndexBuffer(1, bE50, INDICATOR_DATA);
   SetIndexBuffer(2, bZone, INDICATOR_DATA);
   SetIndexBuffer(3, bBuy, INDICATOR_DATA);
   SetIndexBuffer(4, bSell, INDICATOR_DATA);
   for(int p = 0; p < 5; p++)
      PlotIndexSetDouble(p, PLOT_EMPTY_VALUE, EMPTY_VALUE);
   PlotIndexSetInteger(2, PLOT_ARROW, 159); // small dot
   PlotIndexSetInteger(3, PLOT_ARROW, 233); // up arrow
   PlotIndexSetInteger(4, PLOT_ARROW, 234); // down arrow
   PlotIndexSetInteger(3, PLOT_ARROW_SHIFT, 12);
   PlotIndexSetInteger(4, PLOT_ARROW_SHIFT, -12);
   IndicatorSetString(INDICATOR_SHORTNAME, "GoldSniper TDS");
   IndicatorSetInteger(INDICATOR_DIGITS, _Digits);
   lastBar = 0;
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   ObjectsDeleteAll(0, PFX);
   Comment("");
}

//+------------------------------------------------------------------+
string Px(double v) { return DoubleToString(v, _Digits); }

void HLine(string name, datetime t1, datetime t2, double price, color c, ENUM_LINE_STYLE style, int width, string tip)
{
   ObjectCreate(0, name, OBJ_TREND, 0, t1, price, t2, price);
   ObjectSetInteger(0, name, OBJPROP_COLOR, c);
   ObjectSetInteger(0, name, OBJPROP_STYLE, style);
   ObjectSetInteger(0, name, OBJPROP_WIDTH, width);
   ObjectSetInteger(0, name, OBJPROP_RAY_RIGHT, false);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, name, OBJPROP_BACK, true);
   ObjectSetString(0, name, OBJPROP_TOOLTIP, tip);
}

void Text(string name, datetime t, double price, string txt, color c, ENUM_ANCHOR_POINT anchor, string tip)
{
   ObjectCreate(0, name, OBJ_TEXT, 0, t, price);
   ObjectSetString(0, name, OBJPROP_TEXT, txt);
   ObjectSetInteger(0, name, OBJPROP_COLOR, c);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 8);
   ObjectSetString(0, name, OBJPROP_FONT, "Arial Bold");
   ObjectSetInteger(0, name, OBJPROP_ANCHOR, anchor);
   ObjectSetInteger(0, name, OBJPROP_SELECTABLE, false);
   ObjectSetString(0, name, OBJPROP_TOOLTIP, tip);
}

//+------------------------------------------------------------------+
int OnCalculate(const int rates_total,
                const int prev_calculated,
                const datetime &time[],
                const double &open[],
                const double &high[],
                const double &low[],
                const double &close[],
                const long &tick_volume[],
                const long &volume[],
                const int &spread[])
{
   if(_Period != PERIOD_M5)
   {
      Comment("GoldSniper TDS: please open an M5 chart");
      return(rates_total);
   }
   if(rates_total < 200)
      return(0);
   ArraySetAsSeries(time, false);
   ArraySetAsSeries(high, false);
   ArraySetAsSeries(low, false);
   ArraySetAsSeries(close, false);

   // Work once per new bar, on closed bars only (the newest bar is still forming).
   if(prev_calculated > 0 && time[rates_total - 1] == lastBar)
      return(rates_total);
   lastBar = time[rates_total - 1];

   ArrayInitialize(bE20, EMPTY_VALUE);
   ArrayInitialize(bE50, EMPTY_VALUE);
   ArrayInitialize(bZone, EMPTY_VALUE);
   ArrayInitialize(bBuy, EMPTY_VALUE);
   ArrayInitialize(bSell, EMPTY_VALUE);
   ObjectsDeleteAll(0, PFX);

   const long   swSec = (long)SweepCandle * 60;
   const double k20 = 2.0 / 21.0;
   const double k50 = 2.0 / 51.0;
   int    hCount = 0;
   double hClose = 0, e20 = 0, e50 = 0;
   bool   haveCur = false, haveSw = false;
   double curH = 0, curL = 0, swH = 0, swL = 0;
   int    armDir = 0, armUntil = 0;
   double armExt = 0;
   int    lastSigBar = -1, lastSigDir = 0;
   double lastSigEntry = 0, lastSigStop = 0, lastSigRisk = 0;
   int    bias = 0;

   int last  = rates_total - 2;
   int start = MathMax(0, last - MaxBars);
   for(int i = start; i <= last; i++)
   {
      long tc = (long)time[i] + 300 - (long)ServerUtcOffset * 3600; // close time, UTC

      // 1H candle closes on the hour: update the hourly EMAs.
      if(tc % 3600 == 0)
      {
         hClose = close[i];
         e20 = (hCount == 0) ? close[i] : close[i] * k20 + e20 * (1 - k20);
         e50 = (hCount == 0) ? close[i] : close[i] * k50 + e50 * (1 - k50);
         hCount++;
      }
      // The sweep candle's high and low, kept once it has closed.
      curH = haveCur ? MathMax(curH, high[i]) : high[i];
      curL = haveCur ? MathMin(curL, low[i]) : low[i];
      haveCur = true;
      if(tc % swSec == 0)
      {
         swH = curH;
         swL = curL;
         haveSw = true;
         haveCur = false;
      }
      if(hCount > 0)
      {
         bE20[i] = e20;
         bE50[i] = e50;
      }
      if(i - start < 6 || hCount < 61 || !haveSw)
         continue;

      double H = -DBL_MAX, L = DBL_MAX;
      for(int j = i - 6; j < i; j++)
      {
         H = MathMax(H, high[j]);
         L = MathMin(L, low[j]);
      }
      bias = (hClose > e20 && e20 > e50) ? 1 : (hClose < e20 && e20 < e50) ? -1 : 0;
      if(bias == 0)
      {
         armDir = 0;
         continue;
      }
      double zone = bias > 0 ? swL : swH;
      bZone[i] = zone;
      if(armDir != 0 && (armDir != bias || i > armUntil))
         armDir = 0;
      bool touched = bias > 0 ? low[i] <= zone : high[i] >= zone;
      if(touched)
      {
         if(armDir == 0)
         {
            armDir = bias;
            armExt = bias > 0 ? low[i] : high[i];
            armUntil = i + WaitBars;
         }
         else
            armExt = bias > 0 ? MathMin(armExt, low[i]) : MathMax(armExt, high[i]);
         if(bias > 0 ? close[i] < e50 : close[i] > e50)
            armDir = 0; // closed beyond the 1H EMA50
      }
      else if(armDir != 0)
      {
         armExt = bias > 0 ? MathMin(armExt, low[i]) : MathMax(armExt, high[i]);
         if(bias > 0 ? close[i] > H : close[i] < L)
         {
            int h = (int)((tc / 3600) % 24);
            bool inHours = !LondonNyOnly || (h >= 7 && h < 20);
            if(inHours)
            {
               double entry = close[i];
               double stop  = armExt - bias * 0.1;
               double risk  = bias * (entry - stop);
               string side  = bias > 0 ? "BUY" : "SELL";
               if(risk >= MinSl && risk <= MaxSl)
               {
                  double tp1 = entry + bias * Tp1R * risk;
                  double tp2 = entry + bias * Tp2R * risk;
                  double tp3 = entry + bias * Tp3R * risk;
                  string tip = side + " TDS  Entry " + Px(entry) + "  SL " + Px(stop) + " ($" + DoubleToString(risk, 2) + ")  TP1 " + Px(tp1) + "  TP2 " + Px(tp2) + "  TP3 " + Px(tp3);
                  if(bias > 0) bBuy[i] = low[i];
                  else         bSell[i] = high[i];
                  string id = PFX + IntegerToString((long)time[i]);
                  Text(id + "_t", time[i], bias > 0 ? low[i] : high[i], side + " SL $" + DoubleToString(risk, 1), bias > 0 ? clrLime : clrRed, bias > 0 ? ANCHOR_UPPER : ANCHOR_LOWER, tip);
                  if(DrawTradeLines)
                  {
                     datetime t2 = time[i] + LineBars * 300;
                     HLine(id + "_e", time[i], t2, entry, clrDodgerBlue, STYLE_SOLID, 2, "Entry " + Px(entry));
                     HLine(id + "_s", time[i], t2, stop, clrRed, STYLE_DASH, 1, "SL " + Px(stop));
                     HLine(id + "_1", time[i], t2, tp1, clrLime, STYLE_DOT, 1, "TP1 " + Px(tp1));
                     HLine(id + "_2", time[i], t2, tp2, clrLime, STYLE_DOT, 1, "TP2 " + Px(tp2));
                     HLine(id + "_3", time[i], t2, tp3, clrLime, STYLE_DASH, 1, "TP3 " + Px(tp3));
                  }
                  lastSigBar = i;
                  lastSigDir = bias;
                  lastSigEntry = entry;
                  lastSigStop = stop;
                  lastSigRisk = risk;
               }
               else if(ShowSkipped)
                  Text(PFX + IntegerToString((long)time[i]) + "_k", time[i], bias > 0 ? low[i] : high[i], "skip SL $" + DoubleToString(risk, 1), clrGray, bias > 0 ? ANCHOR_UPPER : ANCHOR_LOWER, "SL outside $" + DoubleToString(MinSl, 0) + "-" + DoubleToString(MaxSl, 0));
            }
            armDir = 0;
         }
      }
   }

   // Status line, and an alert for a signal on the bar that just closed.
   string trend = bias > 0 ? "BUY trend" : bias < 0 ? "SELL trend" : "no trend";
   string wait  = armDir != 0 ? "  ·  swept, waiting for MSS" : "";
   Comment("GoldSniper TDS  ·  1H " + trend + wait);
   if(lastSigBar == last && time[last] != lastAlert && prev_calculated > 0)
   {
      lastAlert = time[last];
      string side = lastSigDir > 0 ? "BUY" : "SELL";
      string msg = _Symbol + " TDS " + side + "  Entry " + Px(lastSigEntry) + "  SL " + Px(lastSigStop) +
                   "  TP1 " + Px(lastSigEntry + lastSigDir * Tp1R * lastSigRisk) +
                   "  TP2 " + Px(lastSigEntry + lastSigDir * Tp2R * lastSigRisk) +
                   "  TP3 " + Px(lastSigEntry + lastSigDir * Tp3R * lastSigRisk);
      if(AlertPopup) Alert(msg);
      if(AlertPush)  SendNotification(msg);
   }
   return(rates_total);
}
//+------------------------------------------------------------------+
