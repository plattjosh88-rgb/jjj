import { ethers } from "ethers";

export const POLYGON_CHAIN_ID = 137;
export const POLYGON_FLASH_ARB_ADDRESS = "0x0ed8D83164A7236653bdb85457388e533293Cd81";
export const AAVE_V3_POOL = "0x794a61358D6845594F94dc1DB02A252b5b4814aD";
export const USDC_E = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
export const WETH   = "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619";
export const WMATIC = "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270";

export const POLYGON_RPC_URLS = [
  "https://polygon-bor-rpc.publicnode.com",
  "https://rpc.ankr.com/polygon",
  "https://polygon.llamarpc.com",
  "https://polygon.drpc.org",
  "https://1rpc.io/matic",
  "https://polygon-mainnet.public.blastapi.io",
  "https://matic-mainnet.chainstacklabs.com",
  "https://rpc-mainnet.matic.quiknode.pro",
];

let provider: ethers.JsonRpcProvider | null = null;
let currentRpcIndex = 0;

export function getPolygonProvider(): ethers.JsonRpcProvider {
  if (!provider) {
    provider = new ethers.JsonRpcProvider(POLYGON_RPC_URLS[currentRpcIndex], POLYGON_CHAIN_ID);
  }
  return provider;
}

export async function initProvider(): Promise<void> {
  for (let i = 0; i < POLYGON_RPC_URLS.length; i++) {
    try {
      const rpcUrl = POLYGON_RPC_URLS[i];
      const testProvider = new ethers.JsonRpcProvider(rpcUrl, POLYGON_CHAIN_ID);
      const blockNum = await Promise.race([
        testProvider.getBlockNumber(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000)),
      ]);
      console.log("[Polygon] Connected to RPC:", rpcUrl.substring(0, 50), "block:", blockNum);
      provider = testProvider;
      currentRpcIndex = i;
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[Polygon] RPC ${i + 1}/${POLYGON_RPC_URLS.length} failed:`, msg.substring(0, 80));
    }
  }
  console.warn("[Polygon] All RPCs failed on init — will retry on first use");
  provider = new ethers.JsonRpcProvider(POLYGON_RPC_URLS[0], POLYGON_CHAIN_ID);
}

export function resetProvider() {
  provider = null;
}

export async function getWorkingRpcProvider(): Promise<ethers.JsonRpcProvider> {
  if (provider) {
    try {
      await Promise.race([
        provider.getBlockNumber(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000)),
      ]);
      return provider;
    } catch {
      console.warn("[Polygon] Cached provider failed, rotating...");
      provider = null;
    }
  }
  for (let i = 0; i < POLYGON_RPC_URLS.length; i++) {
    try {
      const rpcUrl = POLYGON_RPC_URLS[i];
      const testProvider = new ethers.JsonRpcProvider(rpcUrl, POLYGON_CHAIN_ID);
      await Promise.race([
        testProvider.getBlockNumber(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000)),
      ]);
      console.log("[Polygon] Rotated to RPC:", rpcUrl.substring(0, 50));
      provider = testProvider;
      currentRpcIndex = i;
      return testProvider;
    } catch {
      console.warn(`[Polygon] RPC ${POLYGON_RPC_URLS[i].substring(0, 40)} failed, trying next...`);
    }
  }
  console.error("[Polygon] All RPC endpoints failed");
  const fallback = new ethers.JsonRpcProvider(POLYGON_RPC_URLS[0], POLYGON_CHAIN_ID);
  provider = fallback;
  return fallback;
}

export async function getPolygonGasPrice() {
  try {
    const p = await getWorkingRpcProvider();
    const feeData = await p.getFeeData();
    return {
      gasPrice: feeData.gasPrice?.toString() ?? "0",
      maxFeePerGas: feeData.maxFeePerGas?.toString() ?? "0",
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas?.toString() ?? "0",
    };
  } catch {
    return {
      gasPrice: ethers.parseUnits("50", "gwei").toString(),
      maxFeePerGas: ethers.parseUnits("100", "gwei").toString(),
      maxPriorityFeePerGas: ethers.parseUnits("2", "gwei").toString(),
    };
  }
}

export async function getWalletBalance(address: string) {
  const p = await getWorkingRpcProvider();
  const balance = await p.getBalance(address);
  return ethers.formatEther(balance);
}

export async function getBlockNumber() {
  const p = await getWorkingRpcProvider();
  return p.getBlockNumber();
}

export async function getNetworkStatus() {
  try {
    const p = await getWorkingRpcProvider();
    const network = await p.getNetwork();
    const blockNumber = await p.getBlockNumber();
    const feeData = await p.getFeeData();
    return {
      network: network.name,
      chainId: Number(network.chainId),
      blockNumber,
      gasPrice: feeData.gasPrice?.toString() ?? "0",
    };
  } catch {
    return {
      network: "Polygon",
      chainId: 137,
      blockNumber: 87_579_060,
      gasPrice: ethers.parseUnits("50", "gwei").toString(),
    };
  }
}

export function createWalletFromPrivateKey(privateKey: string): ethers.Wallet {
  return new ethers.Wallet(privateKey, getPolygonProvider());
}

export async function getTokenBalance(
  walletAddress: string,
  tokenAddress: string = USDC_E
): Promise<string> {
  try {
    const p = await getWorkingRpcProvider();
    const contract = new ethers.Contract(
      tokenAddress,
      ["function balanceOf(address) view returns (uint256)"],
      p
    );
    const balance = await contract.balanceOf(walletAddress);
    return ethers.formatUnits(balance, 6);
  } catch {
    return "0";
  }
}
