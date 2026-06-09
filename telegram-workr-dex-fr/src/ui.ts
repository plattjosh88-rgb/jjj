export const VERSION = "v3.0";

export const DIV = {
  thick:  "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
  thin:   "────────────────────────────────────",
  dotted: "· · · · · · · · · · · · · · · · · ·",
};

export function bootScreen(walletAddr?: string, isOwner?: boolean, status?: string): string {
  const walletLine = walletAddr
    ? `🔑 *WALLET*   \`${walletAddr.slice(0, 10)}...${walletAddr.slice(-8)}\``
    : `🔑 *WALLET*   ⚠️ Not Connected`;
  const accessBadge = isOwner
    ? "👑 OWNER — UNLIMITED FREE ACCESS"
    : status === "active"   ? "💎 PRO — ACTIVE"
    : status === "trialing" ? "🎁 FREE TRIAL ACTIVE"
    : "🔒 NO ACCESS — Subscribe to unlock";
  return [
    `🐍 *HYDRA FLASH LOAN ARBITRAGE ${VERSION}* ⚡`,
    `\`${DIV.thick}\``,
    `⛓️ *POLYGON MAINNET  ·  🏦 AAVE V3  ·  🔀 DEX ARBITRAGE*`,
    `\`${DIV.dotted}\``,
    walletLine,
    `🏷️ *ACCESS*   ${accessBadge}`,
    `🟢 *STATUS*   ALL SYSTEMS NOMINAL`,
    `\`${DIV.thick}\``,
    `_✨ Select a module from the control panel below:_`,
  ].join("\n");
}

export function trialBanner(daysLeft: number): string {
  const bar = "🟩".repeat(Math.max(1, daysLeft)) + "⬜".repeat(Math.max(0, 7 - daysLeft));
  return [`🎁 *FREE TRIAL ACTIVE*`, `\`${DIV.thin}\``, bar, `⏳ *${daysLeft} day${daysLeft !== 1 ? "s" : ""} remaining* — Upgrade to keep access`].join("\n");
}

export function paywallScreen(): string {
  return [
    `🔒 *HYDRA PRO — ACCESS REQUIRED* 🐍`,
    `\`${DIV.thick}\``,
    `This feature requires an active subscription.`,
    ``,
    `💎 *HYDRA PRO — $49 CAD/month*`,
    `\`${DIV.dotted}\``,
    `✅ 🔍 On-Chain DEX Arbitrage Scanner`,
    `✅ ⚡ Flash Loan Execution (Aave V3)`,
    `✅ 📡 On-Chain Status`,
    `✅ ⚙️ Capital Controls + Bribe %`,
    `✅ 🧪 Testnet Validation`,
    `✅ 📋 Execution Log`,
    `\`${DIV.dotted}\``,
    `🎁 *7-day free trial* — No card required`,
    `\`${DIV.thick}\``,
  ].join("\n");
}

export function statusPanel(opts: {
  chainId?: number | string;
  blockNumber?: number | string;
  gasGwei?: string;
  walletAddr?: string;
  usdcBalance?: string;
  contractUsdcBalance?: string;
  contractAddr: string;
  aaveAddr: string;
}): string {
  const walletLine      = opts.walletAddr ? `\`${opts.walletAddr.slice(0, 10)}...${opts.walletAddr.slice(-8)}\`` : "⚠️ Not Connected";
  const usdcLine        = opts.usdcBalance !== undefined ? `💰 *WALLET USDC.e*  ${parseFloat(opts.usdcBalance).toFixed(4)} USDC.e` : "";
  const contractBalLine = opts.contractUsdcBalance !== undefined ? `🏦 *CONTRACT USDC.e* ${parseFloat(opts.contractUsdcBalance).toFixed(4)} USDC.e` : "";
  return [
    `📡 *ON-CHAIN STATUS — POLYGON MAINNET*`,
    `\`${DIV.thick}\``,
    `🌐 *NETWORK*     Polygon Mainnet [Chain ${opts.chainId ?? 137}]`,
    `📦 *BLOCK*       #${opts.blockNumber ?? "..."}`,
    `⛽ *GAS PRICE*   ${opts.gasGwei ?? "0"} Gwei`,
    `\`${DIV.dotted}\``,
    `🔑 *WALLET*      ${walletLine}`,
    usdcLine,
    contractBalLine,
    `\`${DIV.dotted}\``,
    `⛓️ *CONTRACT*    \`${opts.contractAddr.slice(0, 10)}...${opts.contractAddr.slice(-8)}\``,
    `🏦 *AAVE V3*     \`${opts.aaveAddr.slice(0, 10)}...${opts.aaveAddr.slice(-8)}\``,
    `\`${DIV.thick}\``,
    `🟢 *RPC STATUS*  Connected`,
  ].filter(Boolean).join("\n");
}

export function capitalPanel(settings: {
  maxFlashLoanAmount?: string;
  slippageTolerance?: string;
  minProfitThreshold?: string;
  bribePercent?: string;
}): string {
  return [
    `⚙️ *CAPITAL CONTROLS*`,
    `\`${DIV.thick}\``,
    `⚡ *MAX FLASH LOAN*     ${settings.maxFlashLoanAmount ?? "50000"} USDC.e`,
    `📉 *SLIPPAGE TOLERANCE* ${settings.slippageTolerance ?? "0.50"}%`,
    `🎯 *MIN PROFIT*         ${settings.minProfitThreshold ?? "10"} USDC.e`,
    `🔥 *BLOCK BRIBE*        ${settings.bribePercent ?? "30"}% of est. profit`,
    `\`${DIV.thin}\``,
    `_Bribe % converts estimated profit into a priority gas tip_`,
    `_to guarantee next-block inclusion on Polygon Mainnet._`,
    `\`${DIV.thick}\``,
    `_Tap a button below to edit a value:_`,
  ].join("\n");
}

export function scanHeader(scanNum: number, count: number, minProfit: number): string {
  const numStr = String(scanNum).padStart(4, "0");
  return [
    `🔍 *MARKET SCAN #${numStr} COMPLETE* ✅`,
    `\`${DIV.thick}\``,
    `📊 *${count} opportunities* found above $${minProfit} USDC.e`,
    `\`${DIV.thin}\``,
    `_Showing top results — tap ⚡ SNIP to execute:_`,
  ].join("\n");
}

export function scanEmpty(scanNum: number, total: number, minProfit: number): string {
  const numStr = String(scanNum).padStart(4, "0");
  return [
    `🔍 *SCAN #${numStr} COMPLETE*`,
    `\`${DIV.thick}\``,
    `📭 *No opportunities* above $${minProfit} USDC.e`,
    `📊 Total markets scanned: ${total}`,
    `\`${DIV.thin}\``,
    `_Lower your min profit threshold or try again shortly._`,
  ].join("\n");
}

export function opportunityCard(opts: {
  index: number;
  source: string;
  market: string;
  tokenPair: string;
  spreadPct: number;
  estimatedProfit: number;
  buyPrice: number;
  sellPrice: number;
  profitable?: boolean;
  loanAmount?: string;
}): string {
  const isLive        = opts.profitable !== false;
  const liveBadge     = isLive ? "🟢 *LIVE*" : "🟡 *NEAR*";
  const spreadEmoji   = opts.spreadPct > 0.5 ? "🔥" : opts.spreadPct > 0.2 ? "🟢" : "🟡";
  const profitEmoji   = opts.estimatedProfit > 100 ? "💎" : "💰";
  const loanStr       = opts.loanAmount ? `${parseFloat(opts.loanAmount).toLocaleString()} USDC.e` : "—";

  return [
    `🔀 *OPP #${opts.index} — DEX ARB* ${liveBadge}`,
    `\`${DIV.thin}\``,
    `🎯 *Route:*        ${opts.market}`,
    `🔄 *Pair:*         ${opts.tokenPair}`,
    `💵 *Flash Loan:*   ${loanStr}`,
    `${spreadEmoji} *Spread:*       ${opts.spreadPct.toFixed(4)}%`,
    `${profitEmoji} *Est. Profit:* $${opts.estimatedProfit.toFixed(2)} USDC.e`,
    `📉 *Buy:* ${opts.buyPrice.toFixed(4)}   📈 *Sell:* ${opts.sellPrice.toFixed(4)}`,
    `\`${DIV.thin}\``,
  ].join("\n");
}

export function execConfirm(opts: {
  market: string;
  source: string;
  amount: string;
  spreadPct: number;
  estimatedProfit: number;
  walletAddr: string;
  contractAddr: string;
  legs?: number;
}): string {
  return [
    `⚡ *FLASH ARB EXECUTING...* 🔀`,
    `\`${DIV.thick}\``,
    `🎯 *Route:*    ${opts.market}`,
    `💰 *Loan:*     ${parseFloat(opts.amount).toLocaleString()} USDC.e`,
    `🔥 *Spread:*   ${opts.spreadPct.toFixed(4)}%`,
    `💎 *Est Profit:* $${opts.estimatedProfit.toFixed(4)} USDC.e`,
    `🔢 *Legs:*     ${opts.legs ?? 2} swap steps`,
    `\`${DIV.dotted}\``,
    `🔑 *Wallet:*   \`${opts.walletAddr.slice(0, 10)}...${opts.walletAddr.slice(-8)}\``,
    `⛓️ *Contract:* \`${opts.contractAddr.slice(0, 10)}...${opts.contractAddr.slice(-8)}\``,
    `\`${DIV.thick}\``,
    `⏳ _Submitting executeArbitrage() to Polygon Mainnet..._`,
  ].join("\n");
}

export function execSuccess(opts: {
  txHash: string;
  market: string;
  amount: string;
  estimatedProfit: number;
  txUrl: string;
}): string {
  return [
    `✅ *FLASH ARB EXECUTED SUCCESSFULLY!* 🎉`,
    `\`${DIV.thick}\``,
    `🎯 *Route:*    ${opts.market}`,
    `💰 *Loan:*     ${parseFloat(opts.amount).toLocaleString()} USDC.e`,
    `💎 *Est Profit:* $${opts.estimatedProfit.toFixed(4)} USDC.e`,
    `\`${DIV.dotted}\``,
    `🔗 *TX Hash:*  \`${opts.txHash.slice(0, 10)}...${opts.txHash.slice(-8)}\``,
    `🌐 [View on PolygonScan](${opts.txUrl})`,
    `\`${DIV.thick}\``,
    `🟢 _Transaction confirmed on Polygon Mainnet_`,
  ].join("\n");
}

export function testnetRow(label: string, pass: boolean, msg: string): string {
  const icon = pass ? "✅" : "❌";
  return `${icon} *${label}*\n   ${msg}`;
}

export function formatLogEntry(
  log: { level: string; message: string; createdAt?: string; txHash?: string | null },
  txUrl?: string
): string {
  const icon   = log.level === "success" ? "✅" : log.level === "error" ? "❌" : log.level === "warn" ? "⚠️" : "ℹ️";
  const time   = log.createdAt ? new Date(log.createdAt).toLocaleTimeString("en-CA", { hour12: false }) : "";
  const txLink = txUrl ? ` [TX](${txUrl})` : "";
  return `${icon} \`${time}\` ${log.message}${txLink}`;
}

export function subscriptionPanel(opts: {
  status: string;
  daysLeft?: number;
  expiresAt?: string;
  isOwner?: boolean;
}): string {
  let statusLine: string;
  let accessLine: string;
  if (opts.isOwner) {
    statusLine = "👑 OWNER — PERMANENT FREE ACCESS";
    accessLine = "✅ All features unlocked forever";
  } else if (opts.status === "active") {
    statusLine = "💎 PRO — ACTIVE";
    accessLine = `✅ Full access · ${opts.daysLeft ?? "?"} days remaining`;
  } else if (opts.status === "trialing") {
    statusLine = `🎁 FREE TRIAL — ${opts.daysLeft ?? 0} days left`;
    accessLine = "✅ Full access during trial";
  } else if (opts.status === "past_due") {
    statusLine = "⚠️ PAST DUE — Payment failed";
    accessLine = "❌ Access suspended — update payment method";
  } else if (opts.status === "canceled") {
    statusLine = "❌ CANCELED";
    accessLine = "❌ Access ended — resubscribe to continue";
  } else {
    statusLine = "🔒 NO SUBSCRIPTION";
    accessLine = "❌ Subscribe to unlock all features";
  }
  return [
    `💎 *HYDRA PRO — SUBSCRIPTION STATUS*`,
    `\`${DIV.thick}\``,
    `🏷️ *Status:*  ${statusLine}`,
    `🔓 *Access:*  ${accessLine}`,
    `\`${DIV.dotted}\``,
    `💰 *Plan:*    $49 CAD / month`,
    `🎁 *Trial:*   7 days free, one per account`,
    `\`${DIV.thick}\``,
  ].join("\n");
}

export function helpPanel(contractAddr: string, aaveAddr: string, usdcAddr: string): string {
  return [
    `❓ *HYDRA BOT — COMMAND REFERENCE* 🐍`,
    `\`${DIV.thick}\``,
    `📋 *COMMANDS*`,
    `/start — 🐍 Open the HYDRA dashboard`,
    `/menu — 🏠 Main menu`,
    `/status — 📡 On-chain status`,
    `/scan — 🔍 Scan DEX arbitrage opportunities`,
    `/capital — ⚙️ Capital controls`,
    `/testnet — 🧪 Testnet dry-run validation`,
    `/logs — 📋 Execution log`,
    `/fund — 💸 Fund contract with USDC.e`,
    `/connect — 🔑 Connect wallet`,
    `/disconnect — 🔴 Disconnect wallet`,
    `/subscription — 💎 Subscription status`,
    `/subscribe — 💳 Subscribe / start trial`,
    `/help — ❓ This help panel`,
    `\`${DIV.dotted}\``,
    `⛓️ *CONTRACT*  \`${contractAddr.slice(0, 10)}...${contractAddr.slice(-8)}\``,
    `🏦 *AAVE V3*   \`${aaveAddr.slice(0, 10)}...${aaveAddr.slice(-8)}\``,
    `💰 *USDC.e*    \`${usdcAddr.slice(0, 10)}...${usdcAddr.slice(-8)}\``,
    `\`${DIV.thick}\``,
    `_⚡ Flash loan DEX arbitrage on Polygon Mainnet_`,
  ].join("\n");
}
