/**
 * Деплой FedchBucketDAO и экспорт артефактов для фронтенда.
 *
 * Переменные окружения (.env):
 *   SEPOLIA_RPC_URL  — RPC URL ноды Geth / Sepolia
 *   PRIVATE_KEY      — приватный ключ аккаунта деплоя
 *   FOUNDERS         — адреса учредителей через запятую (опционально)
 *   FOUNDER_VOTES    — веса голосов через запятую (опционально)
 *
 * Если FOUNDERS не задан, используется демо-набор из первых трёх аккаунтов
 * сети с весами 40/35/25 (удобно для локальной сети и Hardhat).
 *
 * Скрипт записывает:
 *   frontend/config/abi.json       — ABI контракта
 *   frontend/config/contract.json  — network / chainId / address / deployTxHash
 */
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

function parseList(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function main() {
  const { ethers, network } = hre;
  const signers = await ethers.getSigners();

  if (signers.length === 0) {
    throw new Error(
      "Нет доступных аккаунтов. Задайте PRIVATE_KEY в .env для сети " + network.name
    );
  }

  const foundersEnv = parseList(process.env.FOUNDERS);
  const votesEnv = parseList(process.env.FOUNDER_VOTES);

  let founders;
  let votes;

  if (foundersEnv.length > 0) {
    if (foundersEnv.length !== votesEnv.length) {
      throw new Error("FOUNDERS и FOUNDER_VOTES должны содержать одинаковое число элементов");
    }
    founders = foundersEnv;
    votes = votesEnv.map((value) => BigInt(value));
    if (votes.some((value) => value <= 0n)) {
      throw new Error("Все веса FOUNDER_VOTES должны быть больше нуля");
    }
  } else {
    if (signers.length < 3) {
      throw new Error(
        "Для демо-набора нужно минимум 3 аккаунта. Задайте FOUNDERS/FOUNDER_VOTES в .env"
      );
    }
    founders = signers.slice(0, 3).map((signer) => signer.address);
    votes = [40n, 35n, 25n];
    console.log(
      "FOUNDERS не задан — используется демо-набор: первые 3 аккаунта с весами 40/35/25."
    );
  }

  const deployer = signers[0];
  console.log(`Сеть: ${network.name}`);
  console.log(`Деплойер: ${deployer.address}`);
  console.log(`Учредители: ${founders.join(", ")}`);
  console.log(`Голоса: ${votes.map(String).join(", ")}`);

  const DAO = await ethers.getContractFactory("FedchBucketDAO");
  const dao = await DAO.deploy(founders, votes);
  await dao.waitForDeployment();

  const address = await dao.getAddress();
  const deploymentTx = dao.deploymentTransaction();
  const deployTxHash = deploymentTx ? deploymentTx.hash : "";

  console.log(`Контракт задеплоен: ${address}`);
  if (deployTxHash) {
    console.log(`Транзакция деплоя: ${deployTxHash}`);
  }

  // Экспорт артефактов для фронтенда.
  const configDir = path.join(__dirname, "..", "frontend", "config");
  fs.mkdirSync(configDir, { recursive: true });

  const artifact = await hre.artifacts.readArtifact("FedchBucketDAO");
  fs.writeFileSync(
    path.join(configDir, "abi.json"),
    JSON.stringify(artifact.abi, null, 2) + "\n",
    "utf8"
  );

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const networkName = network.name === "testnet" ? "sepolia" : network.name;
  const contractConfig = {
    network: networkName,
    chainId,
    address,
  };
  if (deployTxHash) {
    contractConfig.deployTxHash = deployTxHash;
  }
  fs.writeFileSync(
    path.join(configDir, "contract.json"),
    JSON.stringify(contractConfig, null, 2) + "\n",
    "utf8"
  );

  console.log(`ABI: ${path.join("frontend", "config", "abi.json")}`);
  console.log(`Адрес: ${path.join("frontend", "config", "contract.json")}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
