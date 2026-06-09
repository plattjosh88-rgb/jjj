export const POLYGON_FLASH_ARB_ABI = [
  {
    inputs: [
      { name: "loanAsset",  type: "address" },
      { name: "loanAmount", type: "uint256" },
      {
        name: "route",
        type: "tuple[]",
        components: [
          { name: "dex",          type: "uint8"   },
          { name: "tokenIn",      type: "address" },
          { name: "tokenOut",     type: "address" },
          { name: "fee",          type: "uint24"  },
          { name: "amountOutMin", type: "uint256" },
        ],
      },
    ],
    name: "executeArbitrage",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "assets",    type: "address[]" },
      { name: "amounts",   type: "uint256[]" },
      { name: "premiums",  type: "uint256[]" },
      { name: "initiator", type: "address"   },
      { name: "params",    type: "bytes"     },
    ],
    name: "executeOperation",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  { inputs: [{ name: "wallet", type: "address" }], name: "authorizedWallets", outputs: [{ name: "", type: "bool" }], stateMutability: "view",        type: "function" },
  { inputs: [],                                    name: "owner",              outputs: [{ name: "", type: "address" }], stateMutability: "view",        type: "function" },
  { inputs: [{ name: "w", type: "address" }, { name: "a", type: "bool" }], name: "setAuthorizedWallet", outputs: [], stateMutability: "nonpayable", type: "function" },
  { inputs: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }], name: "withdrawToken", outputs: [], stateMutability: "nonpayable", type: "function" },
  { inputs: [], name: "withdrawNative", outputs: [], stateMutability: "nonpayable", type: "function" },
  {
    anonymous: false,
    inputs: [
      { indexed: true,  name: "caller",     type: "address" },
      { indexed: true,  name: "loanAsset",  type: "address" },
      { indexed: false, name: "loanAmount", type: "uint256" },
      { indexed: false, name: "premium",    type: "uint256" },
      { indexed: false, name: "profit",     type: "uint256" },
    ],
    name: "ArbExecuted",
    type: "event",
  },
];

export const ERC20_ABI = [
  { inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], name: "approve",   outputs: [{ name: "", type: "bool" }],    stateMutability: "nonpayable", type: "function" },
  { inputs: [{ name: "account", type: "address" }],                                      name: "balanceOf", outputs: [{ name: "", type: "uint256" }], stateMutability: "view",        type: "function" },
  { inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }],      name: "transfer",  outputs: [{ name: "", type: "bool" }],    stateMutability: "nonpayable", type: "function" },
];

export const DEX = { UNISWAP_V3: 1, QUICKSWAP_V3: 2, SUSHISWAP_V2: 3 } as const;
