import { ethers } from "ethers";
import { getWorkingRpcProvider } from "./polygon.js";

export const POLYGONSCAN_BASE = "https://polygonscan.com";
export const POLYGONSCAN_API  = "https://api.polygonscan.com/api";

const API_KEY = process.env.POLYGONSCAN_API_KEY ?? "";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export function getTxUrl(txHash: string): string {
  const clean = txHash.startsWith("0x") ? txHash : `0x${txHash}`;
  return `${POLYGONSCAN_BASE}/tx/${clean}`;
}

export function getAddressUrl(address: string): string {
  return `${POLYGONSCAN_BASE}/address/${address}`;
}

async function fetchProfitFromEthersReceipt(
  txHash: string,
  contractAddress: string,
  usdceAddress: string
): Promise<{ profit: number | null; gasUsedUsd: number | null; confirmed: boolean }> {
  try {
    const provider      = await getWorkingRpcProvider();
    const cleanContract = contractAddress.toLowerCase();
    const cleanUsdc     = usdceAddress.toLowerCase();
    const cleanHash     = txHash.startsWith("0x") ? txHash : `0x${txHash}`;

    const receipt = await provider.getTransactionReceipt(cleanHash);
    if (!receipt) return { profit: null, gasUsedUsd: null, confirmed: false };

    const confirmed = receipt.status === 1;

    let netUnits = BigInt(0);
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== cleanUsdc) continue;
      if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
      const from = "0x" + log.topics[1].slice(-40).toLowerCase();
      const to   = "0x" + log.topics[2].slice(-40).toLowerCase();
      const val  = BigInt(log.data);
      if (to === cleanContract)   netUnits += val;
      else if (from === cleanContract) netUnits -= val;
    }

    const profit     = netUnits > 0n ? Number(ethers.formatUnits(netUnits, 6)) : null;
    const gasUsed    = receipt.gasUsed;
    const gasPrice   = receipt.gasPrice ?? BigInt(0);
    const gasMatic   = Number(ethers.formatEther(gasUsed * gasPrice));
    const gasUsedUsd = gasMatic * 0.50;

    console.log(`[PolygonScan] Receipt parsed — confirmed: ${confirmed}, profit: ${profit}`);
    return { profit, gasUsedUsd, confirmed };
  } catch (err) {
    console.warn("[PolygonScan] fetchProfitFromEthersReceipt failed:", (err as Error).message?.slice(0, 80));
    return { profit: null, gasUsedUsd: null, confirmed: false };
  }
}

export async function fetchActualProfit(
  txHash: string,
  contractAddress: string,
  usdceAddress: string
): Promise<{ profit: number | null; gasUsedUsd: number | null; confirmed: boolean }> {
  return fetchProfitFromEthersReceipt(txHash, contractAddress, usdceAddress);
}

export async function waitForConfirmationAndProfit(
  txHash: string,
  contractAddress: string,
  usdceAddress: string,
  maxWaitMs = 120_000
): Promise<{ profit: number | null; gasUsedUsd: number | null; confirmed: boolean }> {
  const deadline = Date.now() + maxWaitMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt++;
    const result = await fetchActualProfit(txHash, contractAddress, usdceAddress);
    if (result.confirmed) {
      console.log(`[PolygonScan] TX confirmed after ${attempt} attempt(s). Profit: ${result.profit}`);
      return result;
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }

  console.warn("[PolygonScan] TX confirmation timed out after", maxWaitMs / 1000, "s");
  return { profit: null, gasUsedUsd: null, confirmed: false };
}
