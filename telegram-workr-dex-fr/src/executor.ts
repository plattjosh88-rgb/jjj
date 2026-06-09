import { ethers } from "ethers";
import {
  POLYGON_FLASH_ARB_ADDRESS,
  USDC_E,
  getWorkingRpcProvider,
} from "./polygon.js";
import { insertExecutionLog } from "./db.js";
import { executeTransactionWithConfirmation } from "./transaction-executor.js";
import type { SwapStep } from "./types.js";

// ─── ABIs ────────────────────────────────────────────────────────────────────
const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
];

// ─── Types ────────────────────────────────────────────────────────────────────
export interface ExecuteArbitrageParams {
  privateKey:      string;
  opportunityId:   string;
  loanAsset:       string;
  loanAmount:      string;
  route:           SwapStep[];
  market:          string;
  source:          string;
  spreadPct:       number;
  estimatedProfit: number;
}

export interface FundContractParams {
  privateKey:  string;
  amountUsdc:  string;
}

// ─── Fund Contract ────────────────────────────────────────────────────────────
export async function fundContract(
  params: FundContractParams,
  onStep: (msg: string) => Promise<void>
): Promise<{ success: boolean; txHash?: string; error?: string }> {
  try {
    if (!params.privateKey || !/^0x[a-fA-F0-9]{64}$/.test(params.privateKey)) {
      throw new Error("Invalid private key format.");
    }

    const provider  = await getWorkingRpcProvider();
    const wallet    = new ethers.Wallet(params.privateKey, provider);
    const usdc      = new ethers.Contract(USDC_E, ERC20_ABI, wallet);
    const amountWei = ethers.parseUnits(params.amountUsdc, 6);

    await onStep(`🔑 Wallet: ${wallet.address.slice(0, 10)}...${wallet.address.slice(-8)}`);

    const balance: bigint = await usdc.balanceOf(wallet.address);
    const balanceHuman    = ethers.formatUnits(balance, 6);
    await onStep(`💰 USDC.e balance: ${parseFloat(balanceHuman).toFixed(4)}`);

    if (balance < amountWei) {
      throw new Error(`Insufficient USDC.e — have ${parseFloat(balanceHuman).toFixed(4)}, need ${params.amountUsdc}`);
    }

    await onStep(`📤 Sending ${params.amountUsdc} USDC.e → contract...`);

    const feeData = await provider.getFeeData();
    const tx = await (usdc as any).transfer(POLYGON_FLASH_ARB_ADDRESS, amountWei, {
      gasLimit: 100_000n,
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? BigInt(30_000_000_000),
      maxFeePerGas:         feeData.maxFeePerGas         ?? BigInt(100_000_000_000),
    });

    await onStep(`⏳ TX submitted: \`${tx.hash.slice(0, 12)}...\``);
    insertExecutionLog({ level: "info", message: `Fund TX submitted · ${params.amountUsdc} USDC.e · ${tx.hash}`, txHash: tx.hash });

    const receipt = await tx.wait(2);
    if (receipt?.status === 1) {
      insertExecutionLog({ level: "success", message: `Contract funded · ${params.amountUsdc} USDC.e · Block: ${receipt.blockNumber}`, txHash: tx.hash });
      return { success: true, txHash: tx.hash };
    }
    throw new Error("Transaction reverted on-chain");
  } catch (e: any) {
    const msg = e?.message ?? String(e);
    insertExecutionLog({ level: "error", message: `Fund failed · ${String(msg).slice(0, 200)}` });
    return { success: false, error: msg };
  }
}

// ─── Execute Arbitrage ────────────────────────────────────────────────────────
/**
 * UPDATED: Matches working transaction flow 0x017a42191a8ccfe23f3da9419e84980f8069350e3867883af85793ee864da499
 */
export async function executeArbitrage(
  input: ExecuteArbitrageParams,
  onStep?: (msg: string) => Promise<void>
): Promise<{ success: boolean; txHash?: string; error?: string }> {
  const step = async (msg: string) => {
    console.log("[Arb]", msg);
    if (onStep) await onStep(msg);
  };

  if (!input.privateKey || !/^0x[a-fA-F0-9]{64}$/.test(input.privateKey)) {
    return { success: false, error: "Invalid private key — must be 0x + 64 hex characters." };
  }
  if (!input.route || input.route.length < 2) {
    return { success: false, error: "Route must have at least 2 steps. Select a DEX opportunity." };
  }

  insertExecutionLog({
    level: "info",
    message: `Initiating flash arb — ${String(input.source).toUpperCase()} · ${input.market} · ${input.loanAmount} USDC`,
    opportunityId: input.opportunityId,
    market: input.market,
    source: input.source,
    spreadPct: String(input.spreadPct),
    estimatedProfit: String(input.estimatedProfit),
  });

  let txHash: string | undefined;

  try {
    const provider = await getWorkingRpcProvider();
    const wallet   = new ethers.Wallet(input.privateKey, provider);

    const walletAddr = wallet.address || "";
    const safeWalletAddr = walletAddr ? `${walletAddr.slice(0, 10)}...${walletAddr.slice(-8)}` : "Unknown";
    await step(`🔑 Wallet: ${safeWalletAddr}`);

    // ── Encode calldata ────────────────────────────────────────────────────
    const iface = new ethers.Interface([
      "function executeArbitrage(address loanAsset, uint256 loanAmount, tuple(uint8 dex, address tokenIn, address tokenOut, uint24 fee, uint256 amountOutMin)[] route) external",
    ]);

    const routeTuples = input.route.map((s) => [
      Number(s.dex),
      String(s.tokenIn),
      String(s.tokenOut),
      Number(s.fee),
      BigInt(0),
    ]);

    const txData = iface.encodeFunctionData("executeArbitrage", [
      input.loanAsset,
      ethers.parseUnits(String(input.loanAmount), 6),
      routeTuples,
    ]);

    // ── Fixed gas limit (MATCHING WORKING TX) ──────────────────────────────
    const gasLimit = 1050000n; 

    await step(`💰 Flash Loan: ${input.loanAmount} USDC.e from Aave V3`);

    // ── Gas Pricing (MATCHING WORKING TX) ──────────────────────────────────
    const feeData = await provider.getFeeData();
    
    // Exact bribe from working TX: 500 Gwei Priority Fee
    const maxPriorityFeePerGas = ethers.parseUnits("500", "gwei");
    
    // Generous Max Fee to ensure inclusion (2x base + priority)
    const baseFee = feeData.lastBaseFeePerGas ?? ethers.parseUnits("250", "gwei");
    const maxFeePerGas = (baseFee * 2n) + maxPriorityFeePerGas;

    const tipGwei = (Number(maxPriorityFeePerGas) / 1e9).toFixed(1);
    await step(`⛽ Gas: ${gasLimit.toString()} limit · ${tipGwei} Gwei bribe (Priority Fee)`);
    await step(`📡 Submitting to Polygon Mainnet...`);

    try {
      const result = await executeTransactionWithConfirmation(
        wallet,
        {
          to:                   POLYGON_FLASH_ARB_ADDRESS,
          from:                 wallet.address,
          data:                 txData,
          gasLimit,
          maxPriorityFeePerGas,
          maxFeePerGas,
          type:                 2, // EIP-1559
        },
        {
          maxRetries:         3,
          retryDelayMs:       1000,
          confirmationBlocks: 1, // Fast confirmation
          timeoutMs:          120_000,
        },
      );

      txHash = result.txHash;
      const safeTxHash = txHash ? `${String(txHash).slice(0, 14)}...` : "Unknown";
      await step(`✅ TX submitted: \`${safeTxHash}\`\n🔗 [View on PolygonScan](https://polygonscan.com/tx/${txHash})`);

      if (result.receipt) {
        insertExecutionLog({
          level: "success",
          message: `✓ Confirmed · Block ${result.receipt.blockNumber} · ${result.confirmations} confs · Gas ${result.gasUsed ?? "?"}`,
          txHash,
          opportunityId: input.opportunityId,
          market:        input.market,
          source:        input.source,
          spreadPct:     String(input.spreadPct),
          estimatedProfit: String(input.estimatedProfit),
        });
      }
      return { success: true, txHash };

    } catch (execErr) {
      const errMsg = execErr instanceof Error ? execErr.message : String(execErr);
      const safeErrMsg = String(errMsg).slice(0, 300);
      if (txHash) {
        insertExecutionLog({
          level: "error",
          message: `TX submitted but failed post-send: ${safeErrMsg}`,
          txHash,
        });
      } else {
        insertExecutionLog({
          level: "error",
          message: `Send failed: ${safeErrMsg}`,
          opportunityId: input.opportunityId,
        });
      }
      return { success: false, error: errMsg };
    }

  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[Arb] Outer error:", message);
    insertExecutionLog({
      level: "error",
      message: `Execution error · ${message}`,
      opportunityId: input.opportunityId,
    });
    return { success: false, error: message };
  }
}
