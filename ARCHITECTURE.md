# ARCHITECTURE.md — Согласованная спецификация проекта FedchBucket

> **Статус документа:** `DRAFT (Ожидает согласования в Фазе 0)` -> *Изменить на `FROZEN` после получения 3x `[ACK]`*
> **Ответственный за фиксацию:** `ROLE_CONTRACTS`

Этот файл является **единым источником истины (Single Source of Truth)** для стыковки смарт-контракта, Web3-слоя и пользовательского интерфейса проекта **FedchBucket**. После фиксации статуса `FROZEN` любые изменения в публичных сигнатурах без согласования через `agent-board` запрещены.

---

## 1. Общие артефакты и пути конфигураций

* **Путь к скомпилированному ABI контракта:** `frontend/config/abi.json`
* **Путь к файлу с адресом задеплоенного контракта:** `frontend/config/contract.json`
* **Формат файла `contract.json`:**
  ```json
  {
    "network": "sepolia",
    "chainId": 11155111,
    "address": "0x0000000000000000000000000000000000000000"
  }
  ```

---

## 2. Спецификация смарт-контракта (`contracts/FedchBucketDAO.sol`)

*(Заполняется на основе согласованного `[RFC]` от `ROLE_CONTRACTS`)*

### 2.1. Структуры данных (`Structs`)
* Описать структуры `Founder`, `Proposal`, `TransferRequest` с точными типами полей (`uint256`, `address`, `string`, `bool`, массивы).

### 2.2. События (`Events`)
* Описать все эмитируемые события (с указанием `indexed` параметров) для отслеживания обновлений на фронтенде:
  * `ProposalCreated(...)`
  * `Voted(...)`
  * `ProposalFinalized(...)`
  * `TransferRequested(...)`
  * `TransferVoted(...)`
  * `TransferExecuted(...)`

### 2.3. Функции записи (Транзакции / State-changing methods)
* Указать точные сигнатуры, параметры и условия проверки (`require`):
  * `constructor(address[] memory _founders, uint256[] memory _votes)`
  * `createProposal(...)`
  * `vote(...)`
  * `finalizeProposal(...)` *(при необходимости ручного триггера по истечении времени)*
  * `requestVoteTransfer(...)`
  * `approveVoteTransfer(...)`

### 2.4. Функции чтения (`View` / `Pure` methods)
* Указать точные сигнатуры и возвращаемые типы для получения данных без газа:
  * `getFounders() external view returns (...)`
  * `getProposal(uint256 proposalId) external view returns (...)`
  * `getProposalsCount() external view returns (uint256)`
  * `getTransferRequest(uint256 requestId) external view returns (...)`
  * `getTransferRequestsCount() external view returns (uint256)`

---

## 3. Спецификация клиентского Web3-слоя (`frontend/js/web3Service.js`)

*(Заполняется на основе согласованного `[RFC]` от `ROLE_WEB3`. Этот же интерфейс обязана дублировать заглушка `frontend/js/mockService.js`)*

### 3.1. Управление подключением и кошельком
* `connectWallet(): Promise<{ address: string, votes: number, isFounder: boolean, totalVotes: number }>`
* `onAccountChanged(callback: (newAccountData) => void): void`

### 3.2. Методы чтения данных для UI (Форматы JSON-ответов)
* `getFoundersList(): Promise<Array<{ address: string, votes: number, sharePercent: number }>>`
* `getProposals(): Promise<Array<{ id: number, title: string, options: string[], voteCounts: number[], deadline: number, isFinalized: boolean, winningOptionIndex: number | null, userHasVoted: boolean }>>`
* `getTransferRequests(): Promise<Array<{ id: number, from: string, to: string, amount: number, approvalsCount: number, requiredVotes: number, isExecuted: boolean, userHasApproved: boolean }>>`

### 3.3. Методы отправки транзакций (Действия пользователя)
* `createProposal(title: string, options: string[], durationSeconds: number): Promise<string>` *(возвращает txHash)*
* `castVote(proposalId: number, optionIndex: number): Promise<string>`
* `createTransferRequest(toAddress: string, amount: number): Promise<string>`
* `approveTransferRequest(requestId: number): Promise<string>`

### 3.4. Подписка на события блокчейна
* `subscribeToEvents(onUpdateCallback: () => void): void`

---

## 4. Журнал согласования (Sign-off)

* **ROLE_CONTRACTS:** `[Ожидает ACK]`
* **ROLE_WEB3:** `[Ожидает ACK]`
* **ROLE_UI:** `[Ожидает ACK]`
