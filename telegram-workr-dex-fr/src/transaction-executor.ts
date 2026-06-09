import { ethers } from "ethers";

export type TransactionConfig = {
  maxRetries: number;
  retryDelayMs: number;
  confirmationBlocks: number;
  timeoutMs: number;
};

export type TransactionResult = {
  txHash: string;
  receipt: ethers.TransactionReceipt | null;
  confirmations: number;
  gasUsed?: string;
  effectiveGasPrice?: string;
};

/**
 * Execute a transaction with retry logic and confirmation polling
 */
export async function executeTransactionWithConfirmation(
  wallet: ethers.Wallet,
  tx: ethers.TransactionRequest,
  config: TransactionConfig
): Promise<TransactionResult> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        console.log(`[TxExecutor] Retry attempt ${attempt}/${config.maxRetries}...`);
        await new Promise((resolve) => setTimeout(resolve, config.retryDelayMs * attempt));
      }

      // Validate transaction before sending
      validateTransaction(wallet, tx);

      // Send transaction
      const txResponse = await sendTransactionWithValidation(wallet, tx);
      console.log("[TxExecutor] Transaction sent:", txResponse.hash);
      
      // Update result early with hash in case confirmation fails
      if (!lastError) {
         // This helps the caller get the hash even if wait() throws
      }

      // Wait for confirmation
      const receipt = await waitForConfirmation(
        txResponse,
        config.confirmationBlocks,
        config.timeoutMs
      );

      if (receipt) {
        // Check if transaction actually succeeded (status === 1)
        if (receipt.status === 0) {
          const revertReason = await getRevertReason(wallet.provider!, txResponse.hash);
          throw new Error(`Transaction reverted: ${revertReason || txResponse.hash}`);
        }
        const currentBlock = await wallet.provider!.getBlockNumber();
        const confirmations = currentBlock - receipt.blockNumber;
        return {
          txHash: txResponse.hash,
          receipt,
          confirmations,
          gasUsed: receipt.gasUsed.toString(),
          effectiveGasPrice: receipt.gasPrice?.toString(),
        };
      } else {
        // Transaction was sent but not confirmed in time — return hash anyway
        return {
          txHash: txResponse.hash,
          receipt: null,
          confirmations: 0,
        };
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      console.error(`[TxExecutor] Attempt ${attempt} failed:`, lastError.message);

      if (isNonRetryableError(lastError)) {
        console.error("[TxExecutor] Non-retryable error, aborting");
        throw lastError;
      }
    }
  }

  throw lastError ?? new Error("Transaction failed after all retries");
}

/**
 * Attempt to get revert reason from a failed transaction
 */
async function getRevertReason(provider: ethers.Provider, txHash: string): Promise<string | null> {
  try {
    const tx = await provider.getTransaction(txHash);
    if (!tx) return null;
    const code = await provider.call({
      to: tx.to,
      from: tx.from,
      nonce: tx.nonce,
      gasLimit: tx.gasLimit,
      gasPrice: tx.gasPrice,
      data: tx.data,
      value: tx.value,
      blockTag: (await provider.getTransactionReceipt(txHash))?.blockNumber
    });
    return ethers.toUtf8String("0x" + code.slice(138));
  } catch {
    return null;
  }
}

/**
 * Validate transaction fields before sending
 */
function validateTransaction(wallet: ethers.Wallet, tx: ethers.TransactionRequest): void {
  if (!wallet.address) {
    throw new Error("Invalid wallet: no address");
  }
  if (!tx.to) {
    throw new Error("Invalid transaction: no recipient address");
  }
  if (!ethers.isAddress(tx.to as string)) {
    throw new Error(`Invalid transaction: invalid recipient address ${tx.to}`);
  }
  if (!tx.data) {
    throw new Error("Invalid transaction: no data");
  }
  console.log("[TxExecutor] Validation passed");
}

/**
 * Send transaction with gas estimation and validation
 */
async function sendTransactionWithValidation(
  wallet: ethers.Wallet,
  tx: ethers.TransactionRequest
): Promise<ethers.ContractTransactionResponse> {
  try {
    if (!tx.gasLimit) {
      console.log("[TxExecutor] Estimating gas...");
      const gasEstimate = await wallet.provider?.estimateGas(tx);
      if (gasEstimate) {
        tx.gasLimit = (gasEstimate * BigInt(120)) / BigInt(100);
        console.log("[TxExecutor] Gas limit set to:", tx.gasLimit.toString());
      }
    }

    if (tx.gasLimit) {
      const gasLimitBig = typeof tx.gasLimit === "bigint" ? tx.gasLimit : BigInt(tx.gasLimit);
      if (gasLimitBig > BigInt(10000000)) {
        throw new Error("Gas limit too high (>10M), likely invalid transaction");
      }
    }

    const response = await wallet.sendTransaction(tx);
    return response as ethers.ContractTransactionResponse;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("insufficient funds")) {
      throw new Error("Insufficient balance for transaction + gas");
    }
    if (message.includes("nonce")) {
      throw new Error("Nonce conflict - wallet has pending transactions");
    }
    if (message.includes("gas")) {
      throw new Error("Gas estimation failed - transaction likely invalid");
    }
    throw error;
  }
}

/**
 * Wait for transaction confirmation with polling
 */
async function waitForConfirmation(
  txResponse: ethers.ContractTransactionResponse,
  confirmationBlocks: number,
  timeoutMs: number
): Promise<ethers.TransactionReceipt | null> {
  const startTime = Date.now();
  console.log(
    `[TxExecutor] Waiting for ${confirmationBlocks} confirmations (timeout: ${timeoutMs}ms)...`
  );

  while (Date.now() - startTime < timeoutMs) {
    try {
      const receipt = await txResponse.wait(confirmationBlocks);
      if (receipt) {
        console.log("[TxExecutor] Transaction confirmed with receipt:", receipt.hash);
        return receipt;
      }
    } catch (error) {
      console.warn(
        "[TxExecutor] Wait error (retrying):",
        error instanceof Error ? error.message : String(error)
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }

  console.error("[TxExecutor] Confirmation timeout reached");
  return null;
}

/**
 * Determine if an error should be retried
 */
function isNonRetryableError(error: Error): boolean {
  const message = error.message.toLowerCase();
  const nonRetryable = [
    "invalid private key",
    "invalid address",
    "insufficient balance",
    "transaction reverted",
    "reverted",
    "invalid transaction",
    "gas limit too high",
  ];
  return nonRetryable.some((msg) => message.includes(msg));
}

/**
 * Check if a transaction is confirmed on-chain
 */
export async function isTransactionConfirmed(
  provider: ethers.Provider,
  txHash: string,
  confirmationBlocks: number = 3
): Promise<boolean> {
  try {
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) return false;
    const currentBlock = await provider.getBlockNumber();
    const confirmations = currentBlock - receipt.blockNumber;
    return confirmations >= confirmationBlocks && receipt.status === 1;
  } catch (error) {
    console.error("[TxExecutor] Error checking confirmation:", error);
    return false;
  }
}

/**
 * Get transaction details and status
 */
export async function getTransactionStatus(
  provider: ethers.Provider,
  txHash: string
): Promise<{
  status: "pending" | "confirmed" | "failed" | "not_found";
  receipt: ethers.TransactionReceipt | null;
  confirmations: number;
}> {
  try {
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) {
      return { status: "pending", receipt: null, confirmations: 0 };
    }
    const currentBlock = await provider.getBlockNumber();
    const confirmations = currentBlock - receipt.blockNumber;
    return {
      status: receipt.status === 1 ? "confirmed" : "failed",
      receipt,
      confirmations,
    };
  } catch (error) {
    console.error("[TxExecutor] Error getting transaction status:", error);
    return { status: "not_found", receipt: null, confirmations: 0 };
  }
}
