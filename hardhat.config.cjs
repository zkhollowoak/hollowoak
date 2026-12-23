// Hardhat is only used as a local chain. Contracts are compiled by scripts/build-contracts.mjs.
module.exports = {
  solidity: '0.8.28',
  networks: { hardhat: { chainId: 31337, hardfork: 'cancun' } },
};
