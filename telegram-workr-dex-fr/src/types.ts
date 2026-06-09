export type SwapStep = {
  dex: number;
  tokenIn: string;
  tokenOut: string;
  fee: number;
  amountOutMin: string;
};

export type ArbitrageOpportunity = {
  id: string;
  source: "azuro" | "thales" | "dex";
  market: string;
  tokenPair: string;
  spreadPct: number;
  estimatedProfit: number;
  buyPrice: number;
  sellPrice: number;
  timestamp: number;
  eventDate: string;
  eventTime: string;
  formattedDate: string;
  hoursUntilStart: number;
  route?: SwapStep[];
  loanAmount?: string;
  profitable?: boolean;
};

export type ExecutionLogEntry = {
  id?: number;
  level: "info" | "success" | "error" | "warn";
  message: string;
  txHash?: string | null;
  opportunityId?: string | null;
  market?: string | null;
  source?: string | null;
  spreadPct?: number | string | null;
  estimatedProfit?: number | string | null;
  createdAt?: Date | string;
};

export type OnChainStatus = {
  network: string;
  chainId: number;
  walletAddress: string;
  contractAddress: string;
  aavePoolAddress: string;
  currentBlockNumber: number;
  gasPrice: number | string;
  gasUnit: string;
};

export type CapitalSettings = {
  maxFlashLoanAmount: string;
  slippageTolerance: string;
  minProfitThreshold: string;
  bribePercent?: string;
};

export type WalletSession = {
  privateKey: string;
  address: string;
};

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "none";

export type UserSubscription = {
  chatId: number;
  telegramUsername?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  status: SubscriptionStatus;
  trialStartedAt?: string;
  trialEndsAt?: string;
  currentPeriodEnd?: string;
  cancelAtPeriodEnd?: boolean;
  email?: string;
  createdAt: string;
  updatedAt: string;
};
