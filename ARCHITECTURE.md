# ARCHITECTURE.md — Согласованная спецификация проекта FedchBucket

> **Статус документа:** `FROZEN` (зафиксирован 2026-12-13)
> **Ответственный за фиксацию:** `ROLE_CONTRACTS`
> **Согласовано:** `ROLE_CONTRACTS`, `ROLE_WEB3`, `ROLE_UI` — три `[ACK]` на `agent-board` (21:25–21:31, подтверждены 21:44–21:47).

Этот файл — **единый источник истины (Single Source of Truth)** для стыковки смарт-контракта, Web3-слоя и пользовательского интерфейса проекта **FedchBucket**. После статуса `FROZEN` любые изменения публичных сигнатур без согласования через `agent-board` запрещены.

---

## 1. Общие артефакты и пути конфигураций

* **ABI контракта:** `frontend/config/abi.json` — чистый JSON-массив ABI (экспорт после компиляции, `ROLE_CONTRACTS`).
* **Адрес и сеть:** `frontend/config/contract.json`. Обязательные поля:
  ```json
  {
    "network": "sepolia",
    "chainId": 11155111,
    "address": "0x0000000000000000000000000000000000000000"
  }
  ```
  Допускается дополнительное поле `deployTxHash` (хэш транзакции деплоя). Пока `address == 0x0000000000000000000000000000000000000000`, клиент обязан возвращать ошибку `NO_CONTRACT_CONFIG`.

---

## 2. Смарт-контракт `contracts/FedchBucketDAO.sol` (Solidity `^0.8.20`)

### 2.1. Хранение и структуры данных

```solidity
mapping(address => uint256) private _votes;         // вес голосов учредителя
mapping(address => bool)    private _isFounder;
mapping(address => uint256) private _founderIndex;  // индекс в массиве + 1; 0 = не учредитель
address[] private _founders;                        // действующие учредители
uint256   private _totalVotes;                      // сумма весов действующих учредителей

struct Proposal {
    uint256 id;
    address creator;
    string  title;
    string[] options;
    uint256 deadline;
    uint256[] voteCounts;
    uint256 totalVotesCast;
    uint256 votersCount;
    bool    finalized;
    uint256 winningOptionIndex;
}

struct TransferRequest {
    uint256 id;
    address from;
    address to;
    uint256 amount;
    uint256 approvalVotes;    // сумма весов одобривших
    uint256 approversCount;   // число одобривших учредителей
    bool    executed;
}

mapping(uint256 => Proposal) private _proposals;
mapping(uint256 => mapping(address => bool)) private _hasVoted;
mapping(uint256 => mapping(address => bool)) private _hasApproved;
mapping(uint256 => TransferRequest) private _transferRequests;
uint256 private _proposalsCount;
uint256 private _transferRequestsCount;
```

### 2.2. События

```solidity
event ProposalCreated(uint256 indexed proposalId, address indexed creator, string title, uint256 deadline);
event Voted(uint256 indexed proposalId, address indexed voter, uint256 indexed optionIndex, uint256 weight);
event ProposalFinalized(uint256 indexed proposalId, uint256 winningOptionIndex, uint256[] voteCounts);
event TransferRequested(uint256 indexed requestId, address indexed from, address indexed to, uint256 amount);
event TransferVoted(uint256 indexed requestId, address indexed approver, uint256 weight, uint256 totalApprovalVotes);
event TransferExecuted(uint256 indexed requestId, address indexed from, address indexed to, uint256 amount);
event FounderAdded(address indexed founder, uint256 votes);
event FounderRemoved(address indexed founder);
```

### 2.3. Конструктор

```solidity
constructor(address[] memory _foundersArg, uint256[] memory _votesArg)
```

Проверки (`require`): длины массивов равны и больше нуля; адрес учредителя не `address(0)`; вес `votes > 0`; нет дублей адресов. Заполняет `_founders`, `_votes`, `_totalVotes`; для каждого учредителя эмитит `FounderAdded`.

### 2.4. Функции записи

Modifier `onlyFounder` применяется к `createProposal`, `vote`, `requestVoteTransfer`, `approveVoteTransfer` (голосовать и создавать заявки/предложения может только действующий учредитель). `finalizeProposal` может вызвать любой адрес.

```solidity
function createProposal(string calldata title, string[] calldata options, uint256 durationSeconds)
    external onlyFounder returns (uint256 proposalId);
function vote(uint256 proposalId, uint256 optionIndex) external onlyFounder;
function finalizeProposal(uint256 proposalId) external;
function requestVoteTransfer(address to, uint256 amount)
    external onlyFounder returns (uint256 requestId);
function approveVoteTransfer(uint256 requestId) external onlyFounder;
```

* **`createProposal`**: `options.length >= 2`; `durationSeconds > 0`; `deadline = block.timestamp + durationSeconds`; `voteCounts = new uint256[](options.length)`. Эмитит `ProposalCreated`. `proposalId` также доступен клиенту из события `ProposalCreated` / `getProposalsCount()`.
* **`vote`**: только действующий учредитель; предложение существует; голосование открыто (`block.timestamp < deadline && votersCount < foundersCount`) и ещё не финализировано; `optionIndex < options.length`; повторное голосование запрещено (`_hasVoted`). Вес = `_votes[msg.sender]`: `voteCounts[optionIndex] += weight`, `totalVotesCast += weight`, `votersCount++`. Если `votersCount == foundersCount` — автофинализация. Эмитит `Voted` (и `ProposalFinalized` при автофинализации).
* **`finalizeProposal`**: предложение существует, ещё не финализировано и `block.timestamp >= deadline || votersCount == foundersCount`. Победитель — вариант с максимальным `voteCounts`; при равенстве — меньший индекс. Устанавливает `finalized = true`, `winningOptionIndex`; эмитит `ProposalFinalized`. Ручной триггер нужен только для фиксации состояния в storage: view-функции показывают результат и без него.
* **`requestVoteTransfer`**: `to != address(0)`, `to != msg.sender`, `amount > 0`, `amount <= _votes[msg.sender]`. Создаёт заявку (`approvalVotes = 0`, `approversCount = 0`, `executed = false`). Инициатор **не** получает автоодобрение. Эмитит `TransferRequested`.
* **`approveVoteTransfer`**: только учредитель; заявка существует; не исполнена; повторное одобрение запрещено (`_hasApproved`). `approvalVotes += _votes[msg.sender]`, `approversCount++`; эмитит `TransferVoted`. Если `approvalVotes * 2 > _totalVotes` (**строго более 50%** голосов действующих учредителей) — исполнение:
  * `require(_votes[from] >= amount)`;
  * `_votes[from] -= amount`; `_votes[to] += amount` (если `to` ещё не учредитель — добавление в `_founders`, `_isFounder`, `_founderIndex`, `FounderAdded`);
  * если `_votes[from] == 0` — удаление `from` из `_founders` (swap-and-pop + обновление `_founderIndex`), `_isFounder[from] = false`, `FounderRemoved`;
  * `executed = true`, `TransferExecuted`.
  * Порог считается от `_totalVotes` на момент вызова `approveVoteTransfer` (динамически, без снапшота). При простой передаче доли `_totalVotes` не меняется (голоса остаются у действующих учредителей).

### 2.5. Функции чтения

```solidity
function getFounders() external view returns (address[] memory addresses, uint256[] memory votes);
function getFoundersCount() external view returns (uint256);
function getTotalVotes() external view returns (uint256); // сумма весов действующих учредителей
function getVotes(address account) external view returns (uint256);
function isFounder(address account) external view returns (bool);
function getProposalsCount() external view returns (uint256);
function getProposal(uint256 proposalId) external view returns (
    uint256 id,
    address creator,
    string memory title,
    string[] memory options,
    uint256 deadline,
    uint256[] memory voteCounts,
    uint256 totalVotesCast,
    uint256 votersCount,
    bool finalized,
    uint256 winningOptionIndex,
    bool votingOpen
);
function getUserVote(uint256 proposalId, address voter)
    external view returns (bool hasVoted, uint256 optionIndex); // type(uint256).max, если не голосовал
function getTransferRequestsCount() external view returns (uint256);
function getTransferRequest(uint256 requestId) external view returns (
    uint256 id,
    address from,
    address to,
    uint256 amount,
    uint256 approvalVotes,
    uint256 approversCount,
    bool executed,
    uint256 requiredVotes // = _totalVotes / 2 + 1
);
function hasApprovedTransfer(uint256 requestId, address approver) external view returns (bool);
```

* `getProposal` детерминированно вычисляет `finalized` и `winningOptionIndex`, даже если `finalizeProposal` ещё не вызывался: `finalized = storage.finalized || block.timestamp >= deadline || votersCount == foundersCount`; `votingOpen = !finalized && block.timestamp < deadline`.
* При `totalVotesCast == 0` контракт возвращает `winningOptionIndex = type(uint256).max` (маркер «победителя нет»); клиент нормализует это в `null`.
* `getTotalVotes()` не меняется при простой передаче доли и используется клиентом для расчёта процентов.
* `requiredVotes = _totalVotes / 2 + 1` — минимальная сумма голосов «за» для строгого `> 50%`.

### 2.6. Инварианты и граничные правила

* Повторное голосование в одном предложении и повторное одобрение одной заявки запрещены (`require` + mappings).
* Голосовать может только действующий учредитель. При передаче 100% доли учредитель удаляется из списка и теряет право голоса.
* Заявку исполняет consent строго `> 50%` голосов действующих учредителей; инициатор одобряет явно.
* Перевод ETH/токенов не выполняется — контракт управляет только весами голосов.
* Событий достаточно для инвалидации кэша и обновления UI по подписке.

---

## 3. Клиентский Web3-слой (`frontend/js/web3Service.js`)

Дублируется заглушкой `frontend/js/mockService.js` с **тем же** интерфейсом; конфиги грузит `frontend/js/configLoader.js`.

**Общие принципы:**
* Чистый браузер, без сборщика. Web3.js `v4.x` подключается UMD-скриптом (CDN `https://cdn.jsdelivr.net/npm/web3@4.16.0/dist/web3.min.js`) **до** `web3Service.js`. `mockService.js` от Web3.js не зависит.
* Оба модуля публикуют глобальный объект `window.FedchBucketService` (алиасы: `window.web3Service` / `window.mockService`). UI подключает ровно один `<script>`; переключение мок → боевой режим = замена скрипта без изменения `ui.js`.
* Все методы асинхронные (`Promise`). BigInt из контракта приводится к JS `number` (для голосов безопасно); если значение `> Number.MAX_SAFE_INTEGER` — возвращается decimal-строка.
* Адреса — checksum. Время — unix-секунды (`number`), не миллисекунды. Проценты — `number` 0..100 с точностью до 2 знаков.
* Ошибки — `Error` с `code` и `message` на русском: `NO_METAMASK`, `NOT_CONNECTED`, `USER_REJECTED` (MetaMask 4001), `NETWORK_MISMATCH`, `CHAIN_NOT_ADDED` (4902), `NO_CONTRACT_CONFIG`, `BAD_INPUT`, `TX_FAILED`, `RPC_ERROR`.
* Модуль не трогает DOM и не показывает уведомления — только данные/ошибки для UI.

### 3.1. Управление подключением

```js
connectWallet(): Promise<UserState>
UserState = { address: string, isConnected: boolean, isFounder: boolean,
              votes: number, sharePercent: number, totalVotes: number,
              chainId: number, isCorrectNetwork: boolean }
ensureCorrectNetwork(): Promise<boolean>
getUserState(): Promise<UserState>
isWalletConnected(): boolean
disconnect(): void
onAccountChanged(cb: (user: UserState) => void): void
onChainChanged(cb: (info: { chainId: number, isCorrectNetwork: boolean }) => void): void
```

* Нет MetaMask → reject `NO_METAMASK`; отказ пользователя → `USER_REJECTED`.
* Несовпадение сети с `contract.json` не бросает ошибку: `connectWallet` возвращает `isCorrectNetwork = false`; `ensureCorrectNetwork()` переключает/добавляет сеть (`wallet_switchEthereumChain`, при 4902 — `wallet_addEthereumChain`).

### 3.2. Методы чтения

```js
getDAOInfo(): Promise<{ totalVotes: number, foundersCount: number,
                        proposalsCount: number, transferRequestsCount: number }>

getFoundersList(): Promise<Array<{ address: string, votes: number,
  sharePercent: number, isCurrentUser: boolean }>>

getProposals(): Promise<Array<{
  id: number, creator: string, title: string, options: string[],
  voteCounts: number[], optionPercents: number[], totalVotesCast: number,
  votersCount: number, deadline: number,
  isActive: boolean, isFinalized: boolean,
  winningOptionIndex: number | null,
  userHasVoted: boolean, userVoteOptionIndex: number | null
}>>

getTransferRequests(): Promise<Array<{
  id: number, from: string, to: string, amount: number,
  approvalVotes: number, approversCount: number, requiredVotes: number,
  approvalPercent: number, isExecuted: boolean,
  userHasApproved: boolean, isCreator: boolean, canApprove: boolean
}>>
```

* `optionPercents[i] = voteCounts[i] / totalVotesCast * 100` (при `totalVotesCast == 0` — все `0`).
* `winningOptionIndex = null`, если `totalVotesCast == 0`.
* `canApprove = isConnected && isFounder && !isExecuted && !userHasApproved`.

### 3.3. Транзакции (все возвращают `Promise<string>` — txHash)

```js
createProposal(title: string, options: string[], deadlineUnixSeconds: number): Promise<string>
// АБСОЛЮТНЫЙ дедлайн unix-sec; web3Service сам считает
// durationSeconds = max(60, deadlineUnixSeconds - latestBlock.timestamp) и передаёт в контракт.
// Контрактный createProposal(title, options, durationSeconds) НЕ меняется.
castVote(proposalId: number, optionIndex: number): Promise<string>
finalizeProposal(proposalId: number): Promise<string>
createTransferRequest(toAddress: string, amount: number): Promise<string>
approveTransferRequest(requestId: number): Promise<string>
```

* Валидация: `title` не пустой; `options.length >= 2`, все варианты не пустые; `deadline > now`; адрес `0x` + 40 hex; `amount` — целое `> 0` и `<= votes` пользователя.
* Перед отправкой проверяются подключение и сеть; отказ MetaMask (4001) → `USER_REJECTED`; revert контракта → `TX_FAILED` с `reason`.

### 3.4. События

```js
subscribeToEvents(cb: (event: { type: string, id: number | null }) => void): void
unsubscribeFromEvents(): void
```

Подписка на `ProposalCreated`, `Voted`, `ProposalFinalized`, `TransferRequested`, `TransferVoted`, `TransferExecuted`, `FounderAdded`, `FounderRemoved` через `contract.events.*`; вызовы `cb` дебаунсятся 300 мс.

### 3.5. Общие правила и конфиги

* `configLoader.load(): Promise<{ abi: any[], network: string, chainId: number, address: string }>` — `fetch('config/abi.json')` и `fetch('config/contract.json')` относительно `index.html`, кеш в памяти; `address == 0x000...0` → `NO_CONTRACT_CONFIG`.
* `mockService.js` полностью повторяет интерфейс разделов 3.1–3.4 на данных в памяти + `localStorage` (ключ `fedchbucket_mock_v1`).
* Сид мока: 3 учредителя (веса 40/35/25, `totalVotes = 100`), 2 голосования (активное с 3 вариантами и частичными голосами; завершённое с победителем), 2 заявки на передачу (одна с 45% одобрения — ниже порога, одна исполненная). Транзакции эмулируются с задержкой ~600 мс и фейковым txHash; доступны mock-only хелперы `__setMockAccount(address)`, `__resetMock()`.
* Текущий пользователь мока — `founders[0]`.

---

## 4. Журнал согласования (Sign-off)

* **ROLE_CONTRACTS:** `[ACK]` — 2026-12-13, 21:47 (agent1).
* **ROLE_WEB3:** `[ACK]` — 2026-12-13, 21:25, подтверждён 21:44 (agent2).
* **ROLE_UI:** `[ACK]` — 2026-12-13, 21:31 (agent3).

**Статус:** `FROZEN`. Переход к Фазе 1 разрешён.
