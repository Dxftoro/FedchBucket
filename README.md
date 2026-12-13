# FedchBucket — DAO учредителей на Ethereum

FedchBucket — децентрализованное приложение для управления голосами учредителей организации. Смарт-контракт хранит распределение голосов, проводит голосования с автоматическим подведением итогов и позволяет передавать голоса новым участникам. Веб-интерфейс работает в браузере через MetaMask.

## Возможности

- **Распределение голосов.** При развёртывании контракта задаются адреса учредителей и вес голосов каждого из них.
- **Голосования.** Учредитель создаёт голосование с заголовком, списком вариантов и дедлайном. Каждый учредитель голосует один раз, его голос учитывается с полным весом.
- **Автоматическое подведение итогов.** Голосование завершается, когда истекает дедлайн или проголосовали все действующие учредители. Победитель — вариант с наибольшим числом голосов; при равенстве выбирается вариант с меньшим индексом; при нулевой явке победитель не определяется.
- **Передача голосов.** Учредитель может передать часть или все свои голоса другому адресу. Заявка исполняется, когда за неё подано строго более 50% голосов действующих учредителей. Получатель становится учредителем, а передавший все голоса — выбывает. Суммарное число голосов при этом не меняется.
- **Веб-интерфейс.** Подключение MetaMask, статус учредителя, таблица распределения голосов, создание и просмотр голосований, голосование, финализация, заявки на передачу голосов и их подтверждение.

## Стек

- **Смарт-контракт:** Solidity `^0.8.20`, Hardhat.
- **Сеть:** Ethereum Sepolia (chainId `11155111`).
- **Клиентская библиотека:** Web3.js `4.x`.
- **Веб-интерфейс:** HTML5, CSS3, Vanilla JavaScript (ES6+), MetaMask (`window.ethereum`).

## Структура репозитория

```text
FedchBucket/
├── contracts/
│   └── FedchBucketDAO.sol      # смарт-контракт DAO
├── test/
│   └── FedchBucketDAO.test.js  # автотесты контракта
├── scripts/
│   └── deploy.js               # деплой и экспорт ABI/адреса для фронтенда
├── frontend/
│   ├── index.html
│   ├── css/
│   │   └── style.css
│   ├── js/
│   │   ├── configLoader.js     # загрузка ABI и адреса контракта
│   │   ├── web3Service.js      # работа с контрактом через MetaMask
│   │   ├── mockService.js      # локальная заглушка для разработки интерфейса
│   │   └── ui.js               # логика интерфейса
│   └── config/
│       ├── abi.json            # ABI контракта
│       └── contract.json       # сеть, chainId, адрес, хеш деплоя
├── hardhat.config.js
├── package.json
├── ARCHITECTURE.md             # спецификация контракта и клиентского слоя
└── README.md
```

## Текущее развёртывание

- **Сеть:** Sepolia, chainId `11155111`
- **Адрес контракта:** `0x3780Ef62Ab3F791e34e704eCD0a49d8B565fd62d`
- **Транзакция деплоя:** `0x2b445e11cd4fe6683c5c45cbe8e4a3f744d2c91ed81bd4501d3e986711c7cd22`
- **Состав учредителей:** 2 адреса с 40 и 35 голосами, всего 75 голосов.
- **Конфигурация интерфейса:** `frontend/config/abi.json` и `frontend/config/contract.json`.

## Запуск

### Требования

- Node.js 18+ и npm;
- MetaMask в браузере;
- небольшой запас Sepolia ETH для транзакций.

### Установка зависимостей

```bash
npm install
```

### Автотесты контракта

```bash
npx hardhat test
```

### Локальная сеть

```bash
npx hardhat node
```

Во втором терминале:

```bash
npx hardhat run scripts/deploy.js --network localhost
```

Скрипт развернёт контракт и запишет актуальные `abi.json` и `contract.json` в `frontend/config/`.

### Деплой в Sepolia

Создайте файл `.env` в корне проекта:

```dotenv
SEPOLIA_RPC_URL=https://your-sepolia-rpc
PRIVATE_KEY=0x...
FOUNDERS=0xАдресПервогоУчредителя,0xАдресВторогоУчредителя
FOUNDER_VOTES=40,35
```

и выполните:

```bash
npx hardhat run scripts/deploy.js --network testnet
```

`FOUNDERS` и `FOUNDER_VOTES` задают начальное распределение голосов. Если их не указать, скрипт возьмёт первых трёх аккаунтов сети с весами 40/35/25 — это подходит для локального Hardhat, но не для Sepolia, где по `PRIVATE_KEY` доступен только один аккаунт.

### Веб-интерфейс

Соберите статический сервер из каталога `frontend`:

```bash
npx serve frontend -l 8080
```

или, если установлен Python:

```bash
python -m http.server 8080 --directory frontend
```

Откройте `http://localhost:8080`. Страница должна загружаться по HTTP (не через `file://`), иначе браузер не позволит прочитать файлы конфигурации. Web3.js подключается с CDN, поэтому нужен доступ в интернет.

## Как пользоваться

1. Подключите MetaMask и выберите сеть Sepolia.
2. Нажмите «Подключить MetaMask». Если адрес входит в список учредителей, отобразится статус «Учредитель», количество голосов и доля в общем пуле.
3. Создайте голосование: укажите заголовок, добавьте минимум два варианта и выберите дату окончания.
4. Проголосуйте за один из вариантов. После этого кнопки голосования блокируются, а результаты обновляются.
5. После дедлайна или после голосования всех учредителей итоги фиксируются автоматически. При необходимости используйте кнопку «Финализировать итоги».
6. Для передачи голосов создайте заявку с адресом получателя и количеством голосов, затем подтвердите её. Заявка исполнится при накоплении более 50% голосов.

## Смарт-контракт

### Функции записи

| Функция | Назначение |
| --- | --- |
| `createProposal(title, options, durationSeconds)` | Создаёт голосование. Доступна учредителям, требуется минимум два варианта. |
| `vote(proposalId, optionIndex)` | Голосует за один вариант. Один голос на учредителя, вес равен его голосам. |
| `finalizeProposal(proposalId)` | Фиксирует итоги после дедлайна или при 100% явке. Доступна любому адресу. |
| `requestVoteTransfer(to, amount)` | Создаёт заявку на передачу голосов. Доступна учредителям, сумма не больше собственных голосов. |
| `approveVoteTransfer(requestId)` | Подтверждает заявку. Исполнение происходит при `approvalVotes * 2 > totalVotes`. |

### Функции чтения

`getFounders`, `getFoundersCount`, `getTotalVotes`, `getVotes`, `isFounder`, `getProposalsCount`, `getProposal`, `getUserVote`, `getTransferRequestsCount`, `getTransferRequest`, `hasApprovedTransfer`.

`getProposal` возвращает `id`, `creator`, `title`, `options`, `deadline`, `voteCounts`, `totalVotesCast`, `votersCount`, `finalized`, `winningOptionIndex`, `votingOpen`. Если голосов не подано, `winningOptionIndex` равен `type(uint256).max` (в интерфейсе — «победителя нет»).

`getTransferRequest` дополнительно возвращает `requiredVotes = totalVotes / 2 + 1` — минимальное число голосов для исполнения заявки.

### События

`ProposalCreated`, `Voted`, `ProposalFinalized`, `TransferRequested`, `TransferVoted`, `TransferExecuted`, `FounderAdded`, `FounderRemoved`.

## Клиентский слой

Интерфейс работает с контрактом через объект `window.FedchBucketService`.

- `web3Service.js` — боевая реализация: подключение MetaMask, проверка сети, чтение состояния DAO, отправка транзакций, подписка на события контракта.
- `mockService.js` — заглушка с тем же интерфейсом для разработки интерфейса без кошелька и сети; данные хранятся в `localStorage` под ключом `fedchbucket_mock_v1`.
- `configLoader.js` — загружает `config/abi.json` и `config/contract.json` относительно страницы.

Основные методы: `connectWallet`, `ensureCorrectNetwork`, `getUserState`, `isWalletConnected`, `disconnect`, `onAccountChanged`, `onChainChanged`, `getDAOInfo`, `getFoundersList`, `getProposals`, `getTransferRequests`, `createProposal`, `castVote`, `finalizeProposal`, `createTransferRequest`, `approveTransferRequest`, `subscribeToEvents`, `unsubscribeFromEvents`.

Ошибки возвращаются с полем `code`: `NO_METAMASK`, `NOT_CONNECTED`, `USER_REJECTED`, `NETWORK_MISMATCH`, `CHAIN_NOT_ADDED`, `NO_CONTRACT_CONFIG`, `BAD_INPUT`, `TX_FAILED`, `RPC_ERROR`.

## Особенности реализации

- Итоги голосования доступны сразу после дедлайна или 100% явки даже без вызова `finalizeProposal`: view-функции вычисляют победителя на лету.
- При передаче всех голосов учредитель удаляется из списка, а получатель добавляется. Общая сумма голосов остаётся неизменной.
- Голосование и передача голосов доступны только действующим учредителям; проверка выполняется в контракте.
- Интерфейс не хранит приватные ключи и не подписывает транзакции самостоятельно — всё подтверждается в MetaMask.
