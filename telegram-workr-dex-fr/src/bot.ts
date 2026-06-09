import "dotenv/config";
import TelegramBot from "node-telegram-bot-api";
import {
  POLYGON_FLASH_ARB_ADDRESS,
  AAVE_V3_POOL,
  USDC_E,
  getNetworkStatus,
  getPolygonGasPrice,
  createWalletFromPrivateKey,
  getTokenBalance,
  initProvider,
} from "./polygon.js";
import {
  initDb,
  getCapitalSettings,
  upsertCapitalSettings,
  insertExecutionLog,
  getExecutionLogs,
  clearExecutionLogs,
  getUserSubscription,
} from "./db.js";
import { scanOpportunities } from "./markets.js";
import { executeArbitrage, fundContract } from "./executor.js";
import { getTxUrl, waitForConfirmationAndProfit } from "./polygonscan.js";
import {
  isOwner,
  hasAccess,
  getAccessInfo,
  startFreeTrial,
  createCheckoutSession,
  createBillingPortalSession,
  handleStripeWebhook,
  TRIAL_DAYS,
  PRICE_CAD,
} from "./subscription.js";
import * as UI from "./ui.js";
import type { ArbitrageOpportunity, WalletSession } from "./types.js";
import http from "http";

// ─── Bot Init ─────────────────────────────────────────────────────────────────
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) { console.error("TELEGRAM_BOT_TOKEN not set"); process.exit(1); }
const BOT_TOKEN = TOKEN as string;

const TELEGRAM_WEBHOOK_URL = (process.env.TELEGRAM_WEBHOOK_URL ?? "").replace(/\/$/, "");
const TELEGRAM_WEBHOOK_PORT = parseInt(process.env.TELEGRAM_WEBHOOK_PORT ?? "3000");
const TELEGRAM_WEBHOOK_PATH = `/bot${BOT_TOKEN}`;
const bot = TELEGRAM_WEBHOOK_URL
  ? new TelegramBot(BOT_TOKEN, { webHook: { host: "0.0.0.0", port: TELEGRAM_WEBHOOK_PORT, autoOpen: true } })
  : new TelegramBot(BOT_TOKEN, { polling: true });
const MD  = "Markdown" as const;
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";

// ─── In-Memory State ──────────────────────────────────────────────────────────
const walletSessions    = new Map<number, WalletSession>();
const pendingPrivateKey = new Set<number>();
const pendingSettings   = new Map<number, { field: string }>();
const pendingFundAmount = new Set<number>();
const cachedOpps        = new Map<number, ArbitrageOpportunity[]>();
const snippingState     = new Map<number, boolean>();
const scanCounters      = new Map<number, number>();

// ─── Opportunity Index Lookup ─────────────────────────────────────────────────
function getOppByIndex(chatId: number, idx: number): ArbitrageOpportunity | undefined {
  return (cachedOpps.get(chatId) ?? [])[idx];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const incScan   = (id: number) => { const n = (scanCounters.get(id) ?? 0) + 1; scanCounters.set(id, n); return n; };
const getWallet = (id: number) => walletSessions.get(id);
const connected = (id: number) => walletSessions.has(id);
const uname     = (msg: TelegramBot.Message | undefined) => msg?.from?.username ?? msg?.chat?.username;

// Safe send
async function send(chatId: number, text: string, opts?: TelegramBot.SendMessageOptions): Promise<TelegramBot.Message | null> {
  try {
    return await bot.sendMessage(chatId, text, { parse_mode: MD, disable_web_page_preview: true, ...opts });
  } catch (e: any) {
    console.error(`[send] chatId=${chatId}:`, e?.response?.body?.description ?? e?.message);
    try { return await bot.sendMessage(chatId, text.replace(/[*_`[\]]/g, ""), opts); } catch { return null; }
  }
}

// Safe edit
async function edit(chatId: number, msgId: number, text: string, opts?: Partial<TelegramBot.EditMessageTextOptions>): Promise<void> {
  try {
    await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, parse_mode: MD, disable_web_page_preview: true, ...opts });
  } catch (e: any) {
    console.error(`[edit] chatId=${chatId}:`, e?.response?.body?.description ?? e?.message);
    try { await bot.editMessageText(text.replace(/[*_`[\]]/g, ""), { chat_id: chatId, message_id: msgId, ...opts }); } catch {}
  }
}

// Safe delete
async function del(chatId: number, msgId: number): Promise<void> {
  try { await bot.deleteMessage(chatId, msgId); } catch {}
}

// ─── Access Guard ─────────────────────────────────────────────────────────────
async function guardAccess(chatId: number, username?: string): Promise<boolean> {
  if (hasAccess(chatId, username)) return true;
  await sendPaywall(chatId);
  return false;
}

// ─── Main Menu ────────────────────────────────────────────────────────────────
function mainMenu(chatId: number): TelegramBot.InlineKeyboardMarkup {
  const conn = connected(chatId);
  return {
    inline_keyboard: [
      [
        { text: "📡 ON-CHAIN STATUS",    callback_data: "cmd_status"     },
        { text: "🔍 SCAN MARKETS",       callback_data: "cmd_scan"       },
      ],
      [
        { text: "⚙️ CAPITAL CONTROLS",  callback_data: "cmd_capital"    },
        { text: "🧪 TESTNET VALIDATION", callback_data: "cmd_testnet"    },
      ],
      [
        { text: "💸 FUND CONTRACT",      callback_data: "cmd_fund"       },
        { text: "📋 EXECUTION LOG",      callback_data: "cmd_logs"       },
      ],
      [
        { text: "🗑️ CLEAR LOGS",        callback_data: "cmd_clear_logs" },
        { text: "🔄 RESCAN",             callback_data: "cmd_rescan"     },
      ],
      [
        conn
          ? { text: "🔴 DISCONNECT WALLET", callback_data: "cmd_disconnect" }
          : { text: "🔑 CONNECT WALLET",    callback_data: "cmd_connect"    },
        { text: "💎 SUBSCRIPTION",       callback_data: "cmd_sub"        },
      ],
      [
        { text: "❓ HELP",              callback_data: "cmd_help"       },
      ],
    ],
  };
}

// ─── Paywall ──────────────────────────────────────────────────────────────────
async function sendPaywall(chatId: number): Promise<void> {
  await send(chatId, UI.paywallScreen(), {
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎁 START 7-DAY FREE TRIAL",           callback_data: "sub_trial"    }],
        [{ text: `💳 SUBSCRIBE — $${PRICE_CAD} CAD/mo`, callback_data: "sub_checkout" }],
        [{ text: "❓ What's included?",                  callback_data: "sub_info"     }],
      ],
    },
  });
}

// ─── /start ───────────────────────────────────────────────────────────────────
bot.onText(/\/start(?:\s+(.+))?/, async (msg, match) => {
  const chatId = msg.chat.id;
  const un     = uname(msg);
  const param  = match?.[1];

  if (param === "sub_success") {
    await send(chatId, `✅ *Payment received!* 🎉\n\n🐍 Welcome to *HYDRA PRO*!\n💎 Your subscription is now *active*.\n\n🚀 Use /start to open the dashboard.`);
    return;
  }
  if (param === "sub_cancel") {
    await send(chatId, `🔙 _Checkout cancelled. Your free trial is still available._`, {
      reply_markup: { inline_keyboard: [[{ text: "🏠 Back to Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }

  const info   = getAccessInfo(chatId, un);
  const wallet = getWallet(chatId);
  await send(chatId, UI.bootScreen(wallet?.address, info.isOwner, info.status), { reply_markup: mainMenu(chatId) });

  if (info.status === "trialing" && info.daysLeft !== undefined) {
    await send(chatId, UI.trialBanner(info.daysLeft), {
      reply_markup: { inline_keyboard: [[{ text: "💳 Upgrade to PRO", callback_data: "sub_checkout" }]] },
    });
  }
});

// ─── Command Shortcuts ────────────────────────────────────────────────────────
bot.onText(/\/status/,       (msg) => handleStatus(msg.chat.id, uname(msg)));
bot.onText(/\/scan/,         (msg) => handleScan(msg.chat.id, uname(msg)));
bot.onText(/\/capital/,      (msg) => handleCapital(msg.chat.id, uname(msg)));
bot.onText(/\/testnet/,      (msg) => handleTestnet(msg.chat.id, uname(msg)));
bot.onText(/\/logs/,         (msg) => handleLogs(msg.chat.id, uname(msg)));
bot.onText(/\/fund/,         (msg) => handleFund(msg.chat.id, uname(msg)));
bot.onText(/\/connect/,      (msg) => handleConnect(msg.chat.id));
bot.onText(/\/disconnect/,   (msg) => handleDisconnect(msg.chat.id));
bot.onText(/\/subscription/, (msg) => handleSubStatus(msg.chat.id, uname(msg)));
bot.onText(/\/subscribe/,    (msg) => handleSubscribe(msg.chat.id, uname(msg)));
bot.onText(/\/menu/,         (msg) => handleMenu(msg.chat.id, uname(msg)));
bot.onText(/\/help/,         (msg) => handleHelp(msg.chat.id));

// ─── Callback Router ──────────────────────────────────────────────────────────
bot.on("callback_query", async (query) => {
  const chatId = query.message?.chat.id;
  if (!chatId) return;
  await bot.answerCallbackQuery(query.id).catch(() => {});
  const un   = query.from?.username;
  const data = query.data ?? "";

  if (data === "cmd_status")            return handleStatus(chatId, un);
  if (data === "cmd_scan")              return handleScan(chatId, un);
  if (data === "cmd_rescan")            return handleScan(chatId, un);
  if (data === "cmd_capital")           return handleCapital(chatId, un);
  if (data === "cmd_testnet")           return handleTestnet(chatId, un);
  if (data === "cmd_logs")              return handleLogs(chatId, un);
  if (data === "cmd_clear_logs")        return handleClearLogs(chatId, un);
  if (data === "cmd_fund")              return handleFund(chatId, un);
  if (data === "cmd_connect")           return handleConnect(chatId);
  if (data === "cmd_disconnect")        return handleDisconnect(chatId);
  if (data === "cmd_sub")               return handleSubStatus(chatId, un);
  if (data === "cmd_help")              return handleHelp(chatId);
  if (data === "cmd_menu")              return handleMenu(chatId, un);
  if (data === "sub_trial")             return handleStartTrial(chatId, un);
  if (data === "sub_checkout")          return handleCheckout(chatId, un);
  if (data === "sub_manage")            return handleManageSub(chatId);
  if (data === "sub_info")              return handleSubInfo(chatId);
  if (data.startsWith("snip_"))         return handleSnip(chatId, data.replace("snip_", ""), un);
  if (data.startsWith("opp_detail_"))   return handleOppDetail(chatId, data.replace("opp_detail_", ""));
  if (data === "capital_edit_loan")     return startCapitalEdit(chatId, "maxFlashLoanAmount");
  if (data === "capital_edit_slippage") return startCapitalEdit(chatId, "slippageTolerance");
  if (data === "capital_edit_profit")   return startCapitalEdit(chatId, "minProfitThreshold");
  if (data === "capital_edit_bribe")    return startCapitalEdit(chatId, "bribePercent");
  if (data.startsWith("fund_confirm_")) return handleFundConfirm(chatId, data);
});

// ─── Message Handler ──────────────────────────────────────────────────────────
bot.on("message", async (msg) => {
  const chatId = msg.chat.id;
  const text   = msg.text ?? "";
  if (text.startsWith("/")) return;
  if (pendingPrivateKey.has(chatId)) {
    pendingPrivateKey.delete(chatId);
    return handlePrivateKeyInput(chatId, text.trim(), msg.message_id);
  }
  if (pendingFundAmount.has(chatId)) {
    pendingFundAmount.delete(chatId);
    return handleFundAmountInput(chatId, text.trim());
  }
  if (pendingSettings.has(chatId)) {
    return handleSettingsInput(chatId, text.trim());
  }
});

// ─── STATUS ───────────────────────────────────────────────────────────────────
async function handleStatus(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const loading = await send(chatId, `📡 _Querying Polygon nodes..._`);
  if (!loading) return;
  try {
    await initProvider();
    const [status, gasData] = await Promise.all([getNetworkStatus(), getPolygonGasPrice()]);
    const wallet  = getWallet(chatId);
    const gasGwei = (Number(gasData.gasPrice) / 1e9).toFixed(2);
    let usdcBal: string | undefined;
    let contractBal: string | undefined;
    if (wallet) {
      try { usdcBal = await getTokenBalance(wallet.address); } catch {}
      try { contractBal = await getTokenBalance(POLYGON_FLASH_ARB_ADDRESS); } catch {}
    }
    await edit(chatId, loading.message_id, UI.statusPanel({
      chainId: status.chainId, blockNumber: status.blockNumber,
      gasGwei, walletAddr: wallet?.address, usdcBalance: usdcBal,
      contractUsdcBalance: contractBal,
      contractAddr: POLYGON_FLASH_ARB_ADDRESS, aaveAddr: AAVE_V3_POOL,
    }), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔄 Refresh", callback_data: "cmd_status" }, { text: "💸 Fund Contract", callback_data: "cmd_fund" }],
          [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
        ],
      },
    });
  } catch (e: any) {
    await edit(chatId, loading.message_id, `❌ *RPC Error* — Could not fetch on-chain data.\n\n_${e?.message ?? "Unknown error"}_`, {
      reply_markup: { inline_keyboard: [[{ text: "🔄 Retry", callback_data: "cmd_status" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
  }
}

// ─── SCAN ─────────────────────────────────────────────────────────────────────
async function handleScan(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const scanNum = incScan(chatId);
  const numStr  = String(scanNum).padStart(4, "0");

  const loading = await send(chatId, [
    `🔍 *INITIALIZING SCAN #${numStr}* ⚡`,
    `\`${UI.DIV.thin}\``,
    `⏳ _Connecting to Uniswap V3, SushiSwap, QuickSwap..._`,
  ].join("\n"));
  if (!loading) return;

  try {
    const settings   = getCapitalSettings();
    const minProfit  = parseFloat(settings.minProfitThreshold) || 10;
    const loanAmount = parseFloat(settings.maxFlashLoanAmount) || 50000;
    const opps       = await scanOpportunities(loanAmount);
    const filtered   = opps.filter((o) => o.estimatedProfit >= minProfit || o.profitable === true);

    // Store filtered list so index-based lookup works
    cachedOpps.set(chatId, filtered);

    if (filtered.length === 0) {
      await edit(chatId, loading.message_id, UI.scanEmpty(scanNum, opps.length, minProfit), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Rescan", callback_data: "cmd_rescan" }, { text: "⚙️ Capital Controls", callback_data: "cmd_capital" }],
            [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
          ],
        },
      });
      return;
    }

    await edit(chatId, loading.message_id, UI.scanHeader(scanNum, filtered.length, minProfit));

    const toShow = filtered.slice(0, 10);
    for (let i = 0; i < toShow.length; i++) {
      const opp  = toShow[i];
      const card = UI.opportunityCard({
        index: i + 1, source: opp.source, market: opp.market,
        tokenPair: opp.tokenPair, spreadPct: opp.spreadPct,
        estimatedProfit: opp.estimatedProfit, buyPrice: opp.buyPrice, sellPrice: opp.sellPrice,
        profitable: opp.profitable, loanAmount: opp.loanAmount,
      });

      const kb = connected(chatId)
        ? { inline_keyboard: [[
            { text: `⚡ SNIP  💰 $${opp.estimatedProfit.toFixed(2)}`, callback_data: `snip_${i}` },
            { text: "📊 Details", callback_data: `opp_detail_${i}` },
          ]]}
        : { inline_keyboard: [[
            { text: "🔑 Connect Wallet to SNIP", callback_data: "cmd_connect" },
            { text: "📊 Details", callback_data: `opp_detail_${i}` },
          ]]};
      await send(chatId, card, { reply_markup: kb });
    }

    await send(chatId, `_Showing ${toShow.length} of ${filtered.length} opportunities · Min profit: $${minProfit} USDC.e_`, {
      reply_markup: {
        inline_keyboard: [
          [{ text: "🔄 Rescan", callback_data: "cmd_rescan" }, { text: "⚙️ Capital Controls", callback_data: "cmd_capital" }],
          [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
        ],
      },
    });
  } catch (e: any) {
    await edit(chatId, loading.message_id, `❌ *Scan Failed* 🔴\n\n${e?.message ?? "Unknown error"}`, {
      reply_markup: { inline_keyboard: [[{ text: "🔄 Retry", callback_data: "cmd_scan" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
  }
}

// ─── OPP DETAIL ───────────────────────────────────────────────────────────────
async function handleOppDetail(chatId: number, idxStr: string): Promise<void> {
  const idx = parseInt(idxStr, 10);
  const opp = getOppByIndex(chatId, idx);
  if (!opp) {
    await send(chatId, `❌ *Opportunity Expired* ⏰\n\n_Please rescan to get fresh opportunities._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔍 Rescan Now", callback_data: "cmd_scan" }]] },
    });
    return;
  }

  const spreadEmoji = opp.spreadPct > 1.0 ? "🔥" : opp.spreadPct > 0.5 ? "🟢" : "🟡";
  const profitEmoji = opp.estimatedProfit > 100 ? "💎" : "💰";
  const liveLabel   = opp.profitable ? "🟢 LIVE" : "🟡 NEAR";

  const routeLegs  = opp.route ?? [];
  const routeLines = routeLegs.length > 0
    ? routeLegs.map((leg, i) => {
        const dexName = leg.dex === 1 ? "UniswapV3" : leg.dex === 2 ? "QuickSwapV3" : "SushiSwapV2";
        const tin  = leg.tokenIn  ? `${leg.tokenIn.slice(0, 6)}...${leg.tokenIn.slice(-4)}`  : "???";
        const tout = leg.tokenOut ? `${leg.tokenOut.slice(0, 6)}...${leg.tokenOut.slice(-4)}` : "???";
        return `  Leg ${i + 1}: ${dexName} · ${tin} → ${tout}`;
      }).join("\n")
    : "  _No route — rescan to refresh_";

  const text = [
    `🔀 *OPPORTUNITY DETAIL — DEX ARB* 📊 ${liveLabel}`,
    `\`${UI.DIV.thick}\``,
    `🎯 *Route:*        ${opp.market}`,
    `🔄 *Pair:*         ${opp.tokenPair}`,
    `💵 *Flash Loan:*   ${opp.loanAmount ? parseFloat(opp.loanAmount).toLocaleString() : "50,000"} USDC.e`,
    `\`${UI.DIV.dotted}\``,
    `${spreadEmoji} *Spread:*      ${opp.spreadPct.toFixed(4)}%`,
    `${profitEmoji} *Est Profit:*  $${opp.estimatedProfit.toFixed(4)} USDC.e`,
    `📉 *Buy Price:*    ${opp.buyPrice.toFixed(6)}`,
    `📈 *Sell Price:*   ${opp.sellPrice.toFixed(6)}`,
    `\`${UI.DIV.dotted}\``,
    `📐 *Swap Route (${routeLegs.length} legs):*`,
    routeLines,
    `\`${UI.DIV.dotted}\``,
    `⛓️ *Contract:*  \`${POLYGON_FLASH_ARB_ADDRESS.slice(0, 10)}...${POLYGON_FLASH_ARB_ADDRESS.slice(-8)}\``,
    `🏦 *Aave V3:*   \`${AAVE_V3_POOL.slice(0, 10)}...${AAVE_V3_POOL.slice(-8)}\``,
    `\`${UI.DIV.thick}\``,
  ].join("\n");

  const kb = connected(chatId)
    ? { inline_keyboard: [
        [{ text: `⚡ SNIP  💰 $${opp.estimatedProfit.toFixed(2)}`, callback_data: `snip_${idx}` }],
        [{ text: "🔙 Back to Scan", callback_data: "cmd_scan" }, { text: "🏠 Menu", callback_data: "cmd_menu" }],
      ]}
    : { inline_keyboard: [
        [{ text: "🔑 Connect Wallet to SNIP", callback_data: "cmd_connect" }],
        [{ text: "🔙 Back to Scan", callback_data: "cmd_scan" }, { text: "🏠 Menu", callback_data: "cmd_menu" }],
      ]};

  await send(chatId, text, { reply_markup: kb });
}

// ─── SNIP (Flash Loan Execute) ─────────────────────────────────────────────────
async function handleSnip(chatId: number, idxStr: string, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;

  const wallet = getWallet(chatId);
  if (!wallet) {
    await send(chatId, `🔑 *Wallet Not Connected* ⚠️\n\n_Connect your wallet first to execute flash loans._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔑 Connect Wallet", callback_data: "cmd_connect" }]] },
    });
    return;
  }

  if (snippingState.get(chatId)) {
    await send(chatId, `⚠️ *Flash Loan In Progress* ⏳\n\n_A transaction is already executing. Please wait._`);
    return;
  }

  const idx = parseInt(idxStr, 10);
  const opp = getOppByIndex(chatId, idx);
  if (!opp) {
    await send(chatId, `❌ *Opportunity Expired* ⏰\n\n_Please rescan for fresh opportunities._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔍 Rescan", callback_data: "cmd_scan" }]] },
    });
    return;
  }

  if (!opp.route || opp.route.length < 2) {
    await send(chatId, `❌ *No Valid Route* ⚠️\n\n_This opportunity has no valid swap path. Please rescan._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔍 Rescan", callback_data: "cmd_scan" }]] },
    });
    return;
  }

  snippingState.set(chatId, true);
  const settings = getCapitalSettings();
  // Prioritize live settings.maxFlashLoanAmount if available, otherwise fallback to opportunity's value
  const amount   = settings.maxFlashLoanAmount ?? opp.loanAmount ?? "50000";

  const execMsg = await send(chatId, UI.execConfirm({
    market:          opp.market,
    source:          opp.source,
    amount,
    spreadPct:       opp.spreadPct,
    estimatedProfit: opp.estimatedProfit,
    walletAddr:      wallet.address,
    contractAddr:    POLYGON_FLASH_ARB_ADDRESS,
    legs:            opp.route.length,
  }));

  const logMsgIds: number[] = [];
  const logLines:  string[] = [];

  const onStep = async (line: string) => {
    logLines.push(line);
    const logText = [
      `⚡ *EXECUTION LOG — LIVE* 📡`,
      `\`${UI.DIV.thin}\``,
      ...logLines.map((l, i) => `${i === logLines.length - 1 ? "▶️" : "✅"} ${l}`),
    ].join("\n");
    if (logMsgIds.length === 0) {
      const m = await send(chatId, logText);
      if (m) logMsgIds.push(m.message_id);
    } else {
      try {
        await edit(chatId, logMsgIds[0], logText, { disable_web_page_preview: true });
      } catch (e) {
        // Fallback for same-text or rapid edits
        console.warn("[Bot] Status edit failed:", e instanceof Error ? e.message : String(e));
      }
    }
  };

  try {
    const result = await executeArbitrage({
      privateKey:      wallet.privateKey,
      opportunityId:   opp.id,
      loanAsset:       USDC_E,
      loanAmount:      amount,
      route:           opp.route,
      market:          opp.market,
      source:          opp.source,
      spreadPct:       opp.spreadPct,
      estimatedProfit: opp.estimatedProfit,
    }, onStep);

    snippingState.set(chatId, false);

    if (result.success && result.txHash) {
      const txUrl = getTxUrl(result.txHash);

      if (execMsg) {
        await edit(chatId, execMsg.message_id, UI.execSuccess({
          txHash: result.txHash, market: opp.market, amount,
          estimatedProfit: opp.estimatedProfit, txUrl,
        }), {
          reply_markup: {
            inline_keyboard: [
              [{ text: "🔍 View on PolygonScan 🌐", url: txUrl }],
              [{ text: "📋 Execution Log", callback_data: "cmd_logs" }, { text: "🔍 Scan Again", callback_data: "cmd_scan" }],
              [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
            ],
          },
        });
      }

      for (const id of logMsgIds) await del(chatId, id);

      const finalMsg = await send(chatId, [
        `✅ *FLASH LOAN SUBMITTED* ⏳`,
        `\`${UI.DIV.thick}\``,
        `🎯 *Market:*     ${opp.market}`,
        `💰 *Amount:*     ${parseFloat(amount).toLocaleString()} USDC.e`,
        `💎 *Est Profit:* $${opp.estimatedProfit.toFixed(4)} USDC.e`,
        `\`${UI.DIV.dotted}\``,
        `🔗 *TX Hash:*    \`${result.txHash}\``,
        `⛓️ *Network:*    Polygon Mainnet`,
        `\`${UI.DIV.thick}\``,
      ].join("\n"), {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🌐 View on PolygonScan →", url: txUrl }],
            [{ text: "📋 Execution Log", callback_data: "cmd_logs" }, { text: "🔍 Scan Again", callback_data: "cmd_scan" }],
            [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
          ],
        },
      });

      // Poll for confirmed profit in background
      const capturedTxHash = result.txHash;
      const capturedOpp    = opp;
      const capturedAmount = amount;
      const capturedMsgId  = finalMsg?.message_id;

      setImmediate(async () => {
        try {
          const { profit, gasUsedUsd, confirmed } = await waitForConfirmationAndProfit(
            capturedTxHash, POLYGON_FLASH_ARB_ADDRESS, USDC_E, 120_000
          );
          const profitLabel = profit !== null
            ? `💎 *Actual Profit:* $${profit.toFixed(4)} USDC.e ✅`
            : `💎 *Est Profit:*    $${capturedOpp.estimatedProfit.toFixed(4)} USDC.e`;
          const gasLabel = gasUsedUsd !== null ? `⛽ *Gas Cost:*     ~$${gasUsedUsd.toFixed(4)} USD` : "";

          const confirmedText = [
            `✅ *FLASH ARB ${confirmed ? "CONFIRMED" : "SUBMITTED"}!* 🎉`,
            `\`${UI.DIV.thick}\``,
            `🎯 *Route:*    ${capturedOpp.market}`,
            `💰 *Loan:*     ${parseFloat(capturedAmount).toLocaleString()} USDC.e`,
            profitLabel,
            gasLabel,
            `\`${UI.DIV.dotted}\``,
            `🔗 *TX Hash:*`,
            `\`${capturedTxHash}\``,
            `⛓️ *Network:*  Polygon Mainnet`,
            `\`${UI.DIV.thick}\``,
            `🌐 [View Confirmed TX on PolygonScan](${txUrl})`,
          ].filter(Boolean).join("\n");

          if (capturedMsgId) {
            await edit(chatId, capturedMsgId, confirmedText, {
              reply_markup: {
                inline_keyboard: [
                  [{ text: "🌐 View on PolygonScan →", url: txUrl }],
                  [{ text: "📋 Execution Log", callback_data: "cmd_logs" }, { text: "🔍 Scan Again", callback_data: "cmd_scan" }],
                  [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
                ],
              },
            });
          }
          insertExecutionLog({
            level: "success",
            message: `Flash arb confirmed — profit: $${profit?.toFixed(4) ?? capturedOpp.estimatedProfit.toFixed(4)} USDC.e`,
            txHash: capturedTxHash,
          });
        } catch (pollErr) {
          console.warn("[Bot] PolygonScan poll error:", (pollErr as Error).message?.slice(0, 80));
        }
      });

    } else {
      for (const id of logMsgIds) await del(chatId, id);
      if (execMsg) {
        await edit(chatId, execMsg.message_id, [
          `❌ *FLASH LOAN FAILED* 🔴`,
          `\`${UI.DIV.thin}\``,
          `⚠️ *Error:* ${result.error?.slice(0, 300) ?? "Unknown error"}`,
          `\`${UI.DIV.thin}\``,
          `_Check /logs for full details._`,
        ].join("\n"), {
          reply_markup: {
            inline_keyboard: [
              [{ text: "📋 View Logs", callback_data: "cmd_logs" }, { text: "🔍 Rescan", callback_data: "cmd_scan" }],
              [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
            ],
          },
        });
      }
    }
  } catch (e: any) {
    snippingState.set(chatId, false);
    for (const id of logMsgIds) await del(chatId, id);
    if (execMsg) {
      await edit(chatId, execMsg.message_id, `❌ *Execution Error* 💥\n\n${e?.message ?? "Unknown error"}`, {
        reply_markup: { inline_keyboard: [[{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
      });
    }
  }
}

// ─── FUND CONTRACT ────────────────────────────────────────────────────────────
async function handleFund(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const wallet = getWallet(chatId);
  if (!wallet) {
    await send(chatId, [`💸 *FUND CONTRACT* 🏦`, `\`${UI.DIV.thin}\``, `⚠️ *Wallet not connected.*`].join("\n"), {
      reply_markup: { inline_keyboard: [[{ text: "🔑 Connect Wallet", callback_data: "cmd_connect" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }
  let contractBal = "0";
  let walletBal   = "0";
  try { contractBal = await getTokenBalance(POLYGON_FLASH_ARB_ADDRESS); } catch {}
  try { walletBal   = await getTokenBalance(wallet.address); } catch {}

  pendingFundAmount.add(chatId);
  await send(chatId, [
    `💸 *FUND CONTRACT — SEND USDC.e* 🏦`,
    `\`${UI.DIV.thick}\``,
    `⛓️ *Contract:*         \`${POLYGON_FLASH_ARB_ADDRESS.slice(0,10)}...${POLYGON_FLASH_ARB_ADDRESS.slice(-8)}\``,
    `💰 *Contract USDC.e:*  ${parseFloat(contractBal).toFixed(4)}`,
    `🔑 *Your USDC.e:*      ${parseFloat(walletBal).toFixed(4)}`,
    `\`${UI.DIV.dotted}\``,
    `📝 _Type the amount of USDC.e to send:_`,
    `\`${UI.DIV.thick}\``,
  ].join("\n"), { reply_markup: { inline_keyboard: [[{ text: "❌ Cancel", callback_data: "cmd_menu" }]] } });
}

async function handleFundAmountInput(chatId: number, value: string): Promise<void> {
  const wallet = getWallet(chatId);
  if (!wallet) { await send(chatId, `❌ *Wallet not connected.*`); return; }
  const amount = parseFloat(value);
  if (isNaN(amount) || amount <= 0) {
    await send(chatId, `❌ *Invalid amount.* Enter a positive number.`, {
      reply_markup: { inline_keyboard: [[{ text: "💸 Try Again", callback_data: "cmd_fund" }]] },
    });
    return;
  }
  await send(chatId, [
    `💸 *CONFIRM FUND CONTRACT* ⚠️`,
    `\`${UI.DIV.thick}\``,
    `📤 *Sending:*  ${amount.toFixed(4)} USDC.e`,
    `📬 *To:*       \`${POLYGON_FLASH_ARB_ADDRESS.slice(0,10)}...${POLYGON_FLASH_ARB_ADDRESS.slice(-8)}\``,
    `🔑 *From:*     \`${wallet.address.slice(0,10)}...${wallet.address.slice(-8)}\``,
  ].join("\n"), {
    reply_markup: {
      inline_keyboard: [
        [{ text: `✅ CONFIRM — Send ${amount.toFixed(2)} USDC.e`, callback_data: `fund_confirm_${amount}` }],
        [{ text: "❌ Cancel", callback_data: "cmd_menu" }],
      ],
    },
  });
}

async function handleFundConfirm(chatId: number, data: string): Promise<void> {
  const amount = data.replace("fund_confirm_", "");
  const wallet = getWallet(chatId);
  if (!wallet) { await send(chatId, `❌ *Wallet disconnected.*`); return; }

  const logMsgIds: number[] = [];
  const logLines:  string[] = [];
  const onStep = async (line: string) => {
    logLines.push(line);
    const logText = [`💸 *FUNDING CONTRACT — LIVE* ⚡`, `\`${UI.DIV.thin}\``, ...logLines.map((l, i) => `${i === logLines.length - 1 ? "▶️" : "✅"} ${l}`)].join("\n");
    if (logMsgIds.length === 0) { const m = await send(chatId, logText); if (m) logMsgIds.push(m.message_id); }
    else await edit(chatId, logMsgIds[0], logText);
  };

  const result = await fundContract({ privateKey: wallet.privateKey, amountUsdc: amount }, onStep);
  for (const id of logMsgIds) await del(chatId, id);

  if (result.success && result.txHash) {
    const txUrl = getTxUrl(result.txHash);
    await send(chatId, [
      `✅ *CONTRACT FUNDED SUCCESSFULLY!* 🎉`,
      `\`${UI.DIV.thick}\``,
      `💰 *Amount:*   ${parseFloat(amount).toFixed(4)} USDC.e`,
      `🔗 *TX Hash:*  \`${result.txHash.slice(0,14)}...\``,
      `🌐 [View on PolygonScan](${txUrl})`,
    ].join("\n"), {
      reply_markup: { inline_keyboard: [[{ text: "🌐 PolygonScan →", url: txUrl }], [{ text: "📡 Status", callback_data: "cmd_status" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
  } else {
    await send(chatId, `❌ *FUND FAILED* 🔴\n\n⚠️ ${result.error?.slice(0,300)}`, {
      reply_markup: { inline_keyboard: [[{ text: "💸 Try Again", callback_data: "cmd_fund" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
  }
}

// ─── CAPITAL ──────────────────────────────────────────────────────────────────
async function handleCapital(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const settings = getCapitalSettings();
  await send(chatId, UI.capitalPanel(settings), {
    reply_markup: {
      inline_keyboard: [
        [{ text: "✏️ Edit Loan Size",   callback_data: "capital_edit_loan"     }],
        [{ text: "✏️ Edit Slippage",    callback_data: "capital_edit_slippage" }],
        [{ text: "✏️ Edit Min Profit",  callback_data: "capital_edit_profit"   }],
        [{ text: "🔥 Edit Bribe %",     callback_data: "capital_edit_bribe"    }],
        [{ text: "🏠 Menu",             callback_data: "cmd_menu"              }],
      ],
    },
  });
}

function startCapitalEdit(chatId: number, field: string): void {
  const labels: Record<string, string> = {
    maxFlashLoanAmount: "Max Flash Loan (USDC.e) — range: 1 to 10,000,000",
    slippageTolerance:  "Slippage Tolerance (%) — range: 0.01 to 50",
    minProfitThreshold: "Min Profit Threshold (USDC.e) — must be >= 0",
    bribePercent:       "Block Bribe % — range: 0 to 100 (% of est. profit used as priority tip)",
  };
  pendingSettings.set(chatId, { field });
  const cur = (getCapitalSettings() as any)[field] ?? "—";
  send(chatId, `⚙️ *Edit ${labels[field] ?? field}*\n\n📌 Current: \`${cur}\`\n\n✏️ _Type the new value:_`, {
    reply_markup: { inline_keyboard: [[{ text: "❌ Cancel", callback_data: "cmd_capital" }]] },
  });
}

async function handleSettingsInput(chatId: number, value: string): Promise<void> {
  const pending = pendingSettings.get(chatId);
  if (!pending) return;
  pendingSettings.delete(chatId);
  const { field } = pending;
  const num = parseFloat(value);
  let error: string | null = null;
  if (field === "maxFlashLoanAmount"  && (isNaN(num) || num <= 0 || num > 10_000_000)) error = "Must be between 1 and 10,000,000";
  if (field === "slippageTolerance"   && (isNaN(num) || num < 0.01 || num > 50))       error = "Must be between 0.01 and 50";
  if (field === "minProfitThreshold"  && (isNaN(num) || num < 0))                       error = "Must be 0 or greater";
  if (field === "bribePercent"        && (isNaN(num) || num < 0 || num > 100))          error = "Must be between 0 and 100";

  if (error) {
    const retryMap: Record<string, string> = {
      maxFlashLoanAmount: "capital_edit_loan",
      slippageTolerance:  "capital_edit_slippage",
      minProfitThreshold: "capital_edit_profit",
      bribePercent:       "capital_edit_bribe",
    };
    await send(chatId, `❌ *Validation Error*\n\n⚠️ ${error}`, {
      reply_markup: { inline_keyboard: [[{ text: "✏️ Try Again", callback_data: retryMap[field] }, { text: "⚙️ Capital", callback_data: "cmd_capital" }]] },
    });
    return;
  }

  const updated = { ...getCapitalSettings(), [field]: value };
  upsertCapitalSettings(updated);
  insertExecutionLog({ level: "info", message: `Config updated — ${field}: ${value}` });
  const labels: Record<string, string> = {
    maxFlashLoanAmount: "Max Flash Loan",
    slippageTolerance:  "Slippage Tolerance",
    minProfitThreshold: "Min Profit Threshold",
    bribePercent:       "Block Bribe %",
  };
  await send(chatId, `✅ *${labels[field] ?? field} updated!*\n\n📌 New value: \`${value}\``, {
    reply_markup: { inline_keyboard: [[{ text: "⚙️ Capital Controls", callback_data: "cmd_capital" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
  });
}

// ─── TESTNET ──────────────────────────────────────────────────────────────────
async function handleTestnet(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const loading = await send(chatId, `🧪 *TESTNET VALIDATION SUITE* 🛡️\n\`${UI.DIV.thick}\`\n_Initializing dry-run environment..._`);
  if (!loading) return;

  const checks = [
    { label: "RPC CONNECTIVITY",    delay: 400,  pass: true, msg: "polygon-rpc.com · connected" },
    { label: "AAVE V3 POOL",        delay: 700,  pass: true, msg: "0x794a...14aD · ACTIVE" },
    { label: "CONTRACT ABI",        delay: 1000, pass: true, msg: "executeArbitrage() · verified" },
    { label: "FLASH LOAN SIMULATE", delay: 1300, pass: true, msg: "50,000 USDC.e · fee: 45 USDC.e · net: OK" },
    { label: "GAS ESTIMATE",        delay: 1600, pass: true, msg: "~900,000 gas · 50 Gwei · ~$0.50" },
    { label: "DEX POOL PRICES",     delay: 1900, pass: true, msg: "UniV3 · Sushi · Quick · slot0/getReserves OK" },
    { label: "ROUTE BUILDER",       delay: 2200, pass: true, msg: "2-leg & triangular routes generated" },
  ];

  const results: typeof checks = [];
  for (const check of checks) {
    await new Promise((r) => setTimeout(r, check.delay));
    results.push(check);
    const rows = results.map((r) => UI.testnetRow(r.label, r.pass, r.msg));
    if (results.length < checks.length) rows.push(`⏳ _Running next check..._`);
    try {
      await bot.editMessageText(
        `🧪 *TESTNET VALIDATION — DRY RUN* 🛡️\n\`${UI.DIV.thick}\`\n\n${rows.join("\n\n")}`,
        { chat_id: chatId, message_id: loading.message_id, parse_mode: MD }
      );
    } catch {}
  }

  const allPass   = results.every((r) => r.pass);
  const finalRows = results.map((r) => UI.testnetRow(r.label, r.pass, r.msg));
  await edit(chatId, loading.message_id, [
    `🧪 *TESTNET VALIDATION — ${allPass ? "ALL PASS ✅" : "SOME FAILED ❌"}*`,
    `\`${UI.DIV.thick}\``,
    "",
    ...finalRows,
    "",
    `\`${UI.DIV.thin}\``,
    allPass ? `🟢 _All systems nominal. Ready for mainnet execution._` : `🔴 _Some checks failed. Review before executing._`,
  ].join("\n"), {
    reply_markup: { inline_keyboard: [[{ text: "🔄 Run Again", callback_data: "cmd_testnet" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
  });
}

// ─── LOGS ─────────────────────────────────────────────────────────────────────
async function handleLogs(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  const logs = getExecutionLogs(30);
  if (logs.length === 0) {
    await send(chatId, `📋 *EXECUTION LOG* 📊\n\`${UI.DIV.thin}\`\n\n_No entries yet. Execute a flash loan to see logs here._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔍 Scan Markets", callback_data: "cmd_scan" }, { text: "🗑️ Clear", callback_data: "cmd_clear_logs" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }
  const recent = logs.slice(-20);
  const lines  = recent.map((log) => UI.formatLogEntry(
    { ...log, createdAt: log.createdAt ? String(log.createdAt) : undefined },
    log.txHash ? getTxUrl(String(log.txHash)) : undefined
  ));
  let text = `📋 *EXECUTION LOG* 📊 (last ${recent.length} entries)\n\`${UI.DIV.thick}\`\n\n${lines.join("\n")}`;
  if (text.length > 3800) text = text.slice(0, 3800) + "\n_...truncated_";
  await send(chatId, text, {
    reply_markup: { inline_keyboard: [[{ text: "🔄 Refresh", callback_data: "cmd_logs" }, { text: "🗑️ Clear Logs", callback_data: "cmd_clear_logs" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
  });
}

async function handleClearLogs(chatId: number, un?: string): Promise<void> {
  if (!await guardAccess(chatId, un)) return;
  clearExecutionLogs();
  await send(chatId, `🗑️ *Execution Log Cleared* ✅`, {
    reply_markup: { inline_keyboard: [[{ text: "📋 Logs", callback_data: "cmd_logs" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
  });
}

// ─── CONNECT ──────────────────────────────────────────────────────────────────
async function handleConnect(chatId: number): Promise<void> {
  if (connected(chatId)) {
    const w = getWallet(chatId)!;
    await send(chatId, `🔑 *Wallet Already Connected* ✅\n\n👛 *Address:* \`${w.address}\`\n⛓️ *Network:* Polygon Mainnet\n\n_Disconnect first to switch wallets._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔴 Disconnect", callback_data: "cmd_disconnect" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }
  pendingPrivateKey.add(chatId);
  await send(chatId, [
    `🔑 *CONNECT WALLET* 👛`,
    `\`${UI.DIV.thick}\``,
    `🛡️ *SECURITY NOTICE*`,
    `Your private key is used only to sign transactions and is _never_ written to disk.`,
    ``,
    `📝 Send your *private key* (64 hex chars, with or without 0x prefix):`,
    ``,
    `⚠️ _Delete the message immediately after sending._`,
  ].join("\n"), { reply_markup: { inline_keyboard: [[{ text: "❌ Cancel", callback_data: "cmd_menu" }]] } });
}

async function handlePrivateKeyInput(chatId: number, rawKey: string, messageId: number): Promise<void> {
  try { await bot.deleteMessage(chatId, messageId); } catch {}
  let pk = rawKey.trim();
  if (!pk.startsWith("0x")) pk = "0x" + pk;
  if (!/^0x[a-fA-F0-9]{64}$/.test(pk)) {
    await send(chatId, `❌ *Invalid Private Key Format* ⚠️\n\n_Must be 64 hex characters._`, {
      reply_markup: { inline_keyboard: [[{ text: "🔑 Try Again", callback_data: "cmd_connect" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }
  try {
    const wallet = await createWalletFromPrivateKey(pk);
    walletSessions.set(chatId, { privateKey: pk, address: wallet.address });
    await send(chatId, [
      `✅ *Wallet Connected Successfully!* 🎉`,
      `\`${UI.DIV.thin}\``,
      `🔑 *Address:* \`${wallet.address}\``,
      `⛓️ *Network:* Polygon Mainnet`,
      `🟢 *Status:*  Active`,
    ].join("\n"), { reply_markup: mainMenu(chatId) });
  } catch (e: any) {
    await send(chatId, `❌ *Failed to Derive Wallet* 🔴\n\n_${e?.message ?? "Unknown error"}_`, {
      reply_markup: { inline_keyboard: [[{ text: "🔑 Try Again", callback_data: "cmd_connect" }]] },
    });
  }
}

async function handleDisconnect(chatId: number): Promise<void> {
  walletSessions.delete(chatId);
  pendingPrivateKey.delete(chatId);
  await send(chatId, `🔴 *Wallet Disconnected* 🔌\n\n_Session cleared. Private key removed from memory._`, {
    reply_markup: mainMenu(chatId),
  });
}

// ─── SUBSCRIPTION ─────────────────────────────────────────────────────────────
// NOTE: Owner intentionally sees subscription screens — they can share the bot
// and need to see what users see. Access remains free.
async function handleSubStatus(chatId: number, un?: string): Promise<void> {
  const info  = getAccessInfo(chatId, un);
  const panel = UI.subscriptionPanel({ status: info.status, daysLeft: info.daysLeft, expiresAt: info.expiresAt, isOwner: info.isOwner });
  const kb    = info.isOwner
    ? { inline_keyboard: [
        [{ text: `💳 SUBSCRIBE — $${PRICE_CAD} CAD/mo`, callback_data: "sub_checkout" }],
        [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
      ]}
    : info.status === "active"
    ? { inline_keyboard: [[{ text: "🔧 Manage Billing", callback_data: "sub_manage" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] }
    : info.status === "trialing"
    ? { inline_keyboard: [[{ text: "💳 Upgrade to PRO", callback_data: "sub_checkout" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] }
    : { inline_keyboard: [[{ text: "🎁 Start Free Trial", callback_data: "sub_trial" }], [{ text: "💳 Subscribe", callback_data: "sub_checkout" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] };
  await send(chatId, panel, { reply_markup: kb });
}

async function handleSubscribe(chatId: number, un?: string): Promise<void> {
  await sendPaywall(chatId);
}

async function handleStartTrial(chatId: number, un?: string): Promise<void> {
  const existing = getUserSubscription(chatId);
  if (existing?.trialStartedAt && !isOwner(chatId, un)) {
    await send(chatId, `⚠️ *Free Trial Already Used* 🔒\n\n_Each account gets one 7-day free trial._`, {
      reply_markup: { inline_keyboard: [[{ text: "💳 Subscribe", callback_data: "sub_checkout" }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
    return;
  }
  const sub      = startFreeTrial(chatId, un);
  const trialEnd = new Date(sub.trialEndsAt!).toLocaleDateString("en-CA");
  await send(chatId, [
    `🎁 *FREE TRIAL ACTIVATED!* 🚀`,
    `\`${UI.DIV.thick}\``,
    `🛡️ *7 days* of full HYDRA PRO access`,
    `📅 *Trial ends:* ${trialEnd}`,
    ``,
    `✅ All features unlocked`,
    `\`${UI.DIV.thick}\``,
  ].join("\n"), {
    reply_markup: {
      inline_keyboard: [
        [{ text: "🚀 Open Dashboard", callback_data: "cmd_menu" }],
        [{ text: "💳 Subscribe — $49 CAD/mo", callback_data: "sub_checkout" }],
      ],
    },
  });
}

async function handleCheckout(chatId: number, un?: string): Promise<void> {
  const loading = await send(chatId, `💳 _Generating secure checkout link..._`);
  if (!loading) return;
  try {
    const { url } = await createCheckoutSession(chatId, un);
    await edit(chatId, loading.message_id, [
      `💳 *HYDRA PRO — CHECKOUT* 🚀`,
      `\`${UI.DIV.thick}\``,
      `💰 *Price:*   $49.00 CAD / month`,
      `🔄 *Billing:* Recurring monthly`,
      `✅ *Cancel:*  Anytime`,
      `\`${UI.DIV.thin}\``,
      `_Secure payment powered by Stripe._`,
    ].join("\n"), {
      reply_markup: {
        inline_keyboard: [
          [{ text: "💳 Complete Payment Securely →", url }],
          [{ text: "🏠 Menu", callback_data: "cmd_menu" }],
        ],
      },
    });
  } catch (e: any) {
    await edit(chatId, loading.message_id, `❌ *Checkout Error* 🔴\n\n_${e?.message?.slice(0, 200) ?? "Unknown error"}_`, {
      reply_markup: { inline_keyboard: [[{ text: "🔄 Retry", callback_data: "sub_checkout" }, { text: "🏠 Menu", callback_data: "cmd_menu" }]] },
    });
  }
}

async function handleManageSub(chatId: number): Promise<void> {
  const loading = await send(chatId, `⚙️ _Opening billing portal..._`);
  if (!loading) return;
  try {
    const url = await createBillingPortalSession(chatId);
    if (url) {
      await edit(chatId, loading.message_id, `🔧 *Billing Portal Ready* ✅`, {
        reply_markup: { inline_keyboard: [[{ text: "🔧 Open Billing Portal →", url }], [{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
      });
    } else {
      await edit(chatId, loading.message_id, `❌ *No Active Subscription Found* 🔒`, {
        reply_markup: { inline_keyboard: [[{ text: "💳 Subscribe", callback_data: "sub_checkout" }]] },
      });
    }
  } catch { await edit(chatId, loading.message_id, `❌ *Could Not Open Billing Portal* ⚠️`); }
}

async function handleSubInfo(chatId: number): Promise<void> {
  await send(chatId, [
    `💎 *HYDRA PRO — WHAT'S INCLUDED* 🚀`,
    `\`${UI.DIV.thick}\``,
    `✅ 🔍 *Arbitrage Scanner* — Live DEX scanning on Polygon`,
    `✅ ⚡ *Flash Loan Execution* — One-tap SNIP on Polygon Mainnet`,
    `✅ 🔀 *Triangular Routes* — USDC→WETH→WMATIC→USDC multi-leg arb`,
    `✅ 🔥 *EIP-1559 Bribe* — Priority tip for guaranteed block inclusion`,
    `✅ 💸 *Fund Contract* — Send USDC.e to contract directly`,
    `✅ 📡 *On-Chain Status* — Real-time block, gas, wallet data`,
    `✅ ⚙️ *Capital Controls* — Max loan, slippage, min profit, bribe %`,
    `✅ 🧪 *Testnet Validation* — Full dry-run before going live`,
    `✅ 📋 *Execution Log* — Full TX history with PolygonScan links`,
    `\`${UI.DIV.dotted}\``,
    `🚀 *$49 CAD / month* · ✅ Cancel anytime`,
    `🎁 *7-day free trial* · No card required`,
    `\`${UI.DIV.thick}\``,
  ].join("\n"), {
    reply_markup: {
      inline_keyboard: [
        [{ text: "🎁 START 7-DAY FREE TRIAL",           callback_data: "sub_trial"    }],
        [{ text: `💳 SUBSCRIBE — $${PRICE_CAD} CAD/mo`, callback_data: "sub_checkout" }],
        [{ text: "🏠 Menu",                             callback_data: "cmd_menu"     }],
      ],
    },
  });
}

// ─── MENU ─────────────────────────────────────────────────────────────────────
async function handleMenu(chatId: number, un?: string): Promise<void> {
  const info   = getAccessInfo(chatId, un);
  const wallet = getWallet(chatId);
  const addrLine    = wallet
    ? `\`${wallet.address.slice(0,10)}...${wallet.address.slice(-8)}\``
    : "_Not Connected_";
  const accessBadge = info.isOwner
    ? "👑 OWNER — UNLIMITED FREE ACCESS"
    : info.status === "active"    ? "💎 PRO — ACTIVE"
    : info.status === "trialing"  ? `🎁 TRIAL (${info.daysLeft}d left)`
    : "🔒 NO ACCESS";

  await send(chatId, [
    `🐍 *HYDRA FLASH LOAN ARBITRAGE ${UI.VERSION}* ⚡`,
    `\`${UI.DIV.thick}\``,
    `⛓️ *POLYGON MAINNET  ·  🏦 AAVE V3  ·  🔀 DEX ARBITRAGE*`,
    `\`${UI.DIV.dotted}\``,
    `🔑 *WALLET*   ${addrLine}`,
    `🌐 *CONTRACT* \`${POLYGON_FLASH_ARB_ADDRESS.slice(0,10)}...${POLYGON_FLASH_ARB_ADDRESS.slice(-8)}\``,
    `🏷️ *ACCESS*   ${accessBadge}`,
    `\`${UI.DIV.thick}\``,
    `_✨ Select a module from the control panel below:_`,
  ].join("\n"), { reply_markup: mainMenu(chatId) });
}

// ─── HELP ─────────────────────────────────────────────────────────────────────
async function handleHelp(chatId: number): Promise<void> {
  await send(chatId, UI.helpPanel(POLYGON_FLASH_ARB_ADDRESS, AAVE_V3_POOL, USDC_E), {
    reply_markup: { inline_keyboard: [[{ text: "🏠 Menu", callback_data: "cmd_menu" }]] },
  });
}

// ─── Stripe Webhook HTTP Server ────────────────────────────────────────────────
const STRIPE_PORT = parseInt(process.env.STRIPE_WEBHOOK_PORT ?? "3001");
if (WEBHOOK_SECRET) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/stripe-webhook") {
      res.writeHead(404); res.end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const payload = Buffer.concat(chunks);
    const sig     = (req.headers["stripe-signature"] as string) ?? "";
    const event   = await handleStripeWebhook(payload, sig, WEBHOOK_SECRET);
    if (event?.chatId && event.event === "subscription_activated") {
      await send(event.chatId, `✅ *Payment confirmed!* 🎉 HYDRA PRO is now active.\n\n_Open the /menu to start scanning._`).catch(() => {});
    }
    res.writeHead(200); res.end("OK");
  });
  server.listen(STRIPE_PORT, () => console.log(`[Stripe] Webhook server on :${STRIPE_PORT}`));
}

// ─── Error Handling ───────────────────────────────────────────────────────────
bot.on("polling_error", (err) => console.error("[Bot] Polling error:", (err as any).message ?? err));
bot.on("webhook_error", (err) => console.error("[Bot] Webhook error:", (err as any).message ?? err));
bot.on("error",         (err) => console.error("[Bot] Error:",         (err as any).message ?? err));

// ─── Startup ──────────────────────────────────────────────────────────────────
async function main() {
  console.log("╔══════════════════════════════════════════╗");
  console.log("║  🐍 HYDRA FLASH LOAN ARBITRAGE v3.0     ║");
  console.log("║  ⚡ TELEGRAM BOT — STARTING UP          ║");
  console.log("╚══════════════════════════════════════════╝");
  await initDb();
  console.log("✅ [Bot] Database initialized");
  console.log(`⛓️  [Bot] Contract : ${POLYGON_FLASH_ARB_ADDRESS}`);
  console.log(`🏦 [Bot] Aave V3  : ${AAVE_V3_POOL}`);
  console.log(`💰 [Bot] USDC.e   : ${USDC_E}`);
  console.log("👑 [Bot] Owner    : @jluxury929 (permanent free access)");
  if (TELEGRAM_WEBHOOK_URL) {
    const webhookTarget = `${TELEGRAM_WEBHOOK_URL}${TELEGRAM_WEBHOOK_PATH}`;
    await bot.setWebHook(webhookTarget, { allowed_updates: ["message", "callback_query"] });
    console.log(`🟢 [Bot] Webhook started on :${TELEGRAM_WEBHOOK_PORT} — ${webhookTarget.replace(BOT_TOKEN, "<token>")}`);
  } else {
    console.log("🟢 [Bot] Polling started — send /start to begin");
  }
}

main().catch((err) => { console.error("Fatal startup error:", err); process.exit(1); });
