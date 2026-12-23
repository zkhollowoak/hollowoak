// A private copy of Robinhood Chain mainnet for rehearsals. Nothing sent here reaches the real chain.
module.exports = {
  solidity: '0.8.28',
  networks: {
    hardhat: {
      chainId: 4663, hardfork: 'cancun', chains: { 4663: { hardforkHistory: { cancun: 0 } } },
      forking: { url: process.env.RPC_URL ?? 'https://rpc.mainnet.chain.robinhood.com' },
    },
  },
};
