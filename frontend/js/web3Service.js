/*!
 * FedchBucket — web3Service.js
 * Боевой клиентский слой между dApp и смарт-контрактом FedchBucketDAO.
 *
 * Интерфейс зафиксирован в ARCHITECTURE.md §3.1–3.5 (FROZEN) и полностью
 * дублируется мок-заглушкой frontend/js/mockService.js.
 *
 * Требования к странице:
 *   <script src="https://cdn.jsdelivr.net/npm/web3@4.16.0/dist/web3.min.js"></script>
 *   <script src="js/configLoader.js"></script>
 *   <script src="js/web3Service.js"></script>
 *
 * Использование: window.FedchBucketService (алиас: window.web3Service).
 */
(function (global) {
  'use strict';

  var ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
  var ZERO_ADDRESS = /^0x0{40}$/i;
  var MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

  var EVENT_NAMES = [
    'ProposalCreated',
    'Voted',
    'ProposalFinalized',
    'TransferRequested',
    'TransferVoted',
    'TransferExecuted',
    'FounderAdded',
    'FounderRemoved'
  ];

  // События, после которых мог измениться вес голосов текущего адреса.
  var WEIGHT_EVENT_NAMES = ['TransferExecuted', 'FounderAdded', 'FounderRemoved'];

  var KNOWN_CHAINS = {
    11155111: {
      chainName: 'Sepolia',
      rpcUrls: ['https://rpc.sepolia.org'],
      blockExplorerUrls: ['https://sepolia.etherscan.io'],
      nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }
    },
    1337: {
      chainName: 'Local Geth',
      rpcUrls: ['http://127.0.0.1:8545'],
      blockExplorerUrls: [],
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }
    },
    31337: {
      chainName: 'Hardhat Local',
      rpcUrls: ['http://127.0.0.1:8545'],
      blockExplorerUrls: [],
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }
    }
  };

  /* ------------------------------------------------------------------ */
  /* Состояние                                                           */
  /* ------------------------------------------------------------------ */

  var state = {
    web3: null,
    contract: null,
    config: null,
    account: null,
    chainId: null,

    providerBound: false,
    accountListeners: [],
    chainListeners: [],
    eventListeners: [],

    eventsBound: false,
    subscriptions: [],
    pollTimer: null,
    lastBlock: null,
    debounceTimer: null,
    pendingEvent: null
  };

  /* ------------------------------------------------------------------ */
  /* Ошибки и утилиты                                                    */
  /* ------------------------------------------------------------------ */

  function fbError(code, message) {
    var error = new Error(message);
    error.name = 'FedchBucketError';
    error.code = code;
    return error;
  }

  function isAddress(value) {
    return typeof value === 'string' && ADDRESS_RE.test(value) && !ZERO_ADDRESS.test(value);
  }

  function sameAddress(a, b) {
    return String(a || '').toLowerCase() === String(b || '').toLowerCase();
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function percent(part, total) {
    var p = Number(part);
    var t = Number(total);
    if (!t || t <= 0) return 0;
    return round2((p / t) * 100);
  }

  /**
   * Приводит значение из контракта к JS number.
   * Если значение больше Number.MAX_SAFE_INTEGER — возвращает decimal-строку.
   */
  function toNumber(value) {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'number') return value;

    if (typeof value === 'bigint') {
      return value > MAX_SAFE || value < -MAX_SAFE ? value.toString() : Number(value);
    }

    var text = String(value);
    if (/^-?\d+$/.test(text)) {
      try {
        var big = BigInt(text);
        return big > MAX_SAFE || big < -MAX_SAFE ? text : Number(text);
      } catch (error) {
        return 0;
      }
    }

    var parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function toInt(value) {
    var number = Number(value);
    return Number.isFinite(number) && Math.floor(number) === number ? number : null;
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  /**
   * Web3 v4 возвращает результат и массивом, и объектом с именованными полями.
   * Достаём по имени, иначе по индексу.
   */
  function pick(values, name, index) {
    if (values === null || values === undefined) return undefined;
    if (values[name] !== undefined) return values[name];
    return values[index];
  }

  function getEthereum() {
    if (!global.ethereum) {
      throw fbError(
        'NO_METAMASK',
        'MetaMask не установлен. Установите расширение MetaMask и перезагрузите страницу.'
      );
    }
    return global.ethereum;
  }

  function createWeb3() {
    if (state.web3) return state.web3;
    if (typeof global.Web3 !== 'function') {
      throw fbError(
        'RPC_ERROR',
        'Библиотека Web3.js не загружена. Подключите web3.min.js (v4.x) до web3Service.js.'
      );
    }
    state.web3 = new global.Web3(getEthereum());
    return state.web3;
  }

  function checksum(address) {
    if (!address) return address;
    if (state.web3 && state.web3.utils && typeof state.web3.utils.toChecksumAddress === 'function') {
      try {
        return state.web3.utils.toChecksumAddress(address);
      } catch (error) {
        return address;
      }
    }
    return address;
  }

  /* ------------------------------------------------------------------ */
  /* Маппинг ошибок                                                      */
  /* ------------------------------------------------------------------ */

  function extractReason(error) {
    if (!error) return '';

    var chunks = [];
    if (typeof error.reason === 'string') chunks.push(error.reason);
    if (error.data && typeof error.data.message === 'string') chunks.push(error.data.message);
    if (error.data && error.data.data && typeof error.data.data.reason === 'string') {
      chunks.push(error.data.data.reason);
    }
    if (typeof error.message === 'string') chunks.push(error.message);

    var message = chunks.join(' ').trim();
    if (!message) return '';

    var quoted = message.match(/reverted with reason string ['"]([^'"]+)['"]/i);
    if (quoted) return quoted[1].trim().slice(0, 300);

    var reverted = message.match(/reverted[^:]*:\s*(.+)$/i);
    if (reverted) return reverted[1].trim().slice(0, 300);

    return message.slice(0, 300);
  }

  function isUserRejection(error) {
    var code = Number(error && error.code);
    if (code === 4001) return true;
    return /user denied|user rejected|rejected by user|отклон/i.test(String(error && error.message ? error.message : ''));
  }

  function mapError(error) {
    if (error && error.name === 'FedchBucketError') return error;

    if (isUserRejection(error)) {
      return fbError('USER_REJECTED', 'Вы отклонили запрос в MetaMask.');
    }

    var code = Number(error && error.code);
    if (code === 4902) {
      return fbError('CHAIN_NOT_ADDED', 'Сеть не добавлена в MetaMask. Добавьте её вручную или через кнопку переключения сети.');
    }
    if (code === -32002) {
      return fbError('RPC_ERROR', 'В MetaMask уже открыт запрос. Завершите его и повторите попытку.');
    }

    // Типичная ошибка web3.js, когда по адресу контракта в текущей сети нет кода
    // (неверная сеть или устаревший адрес в config/contract.json).
    var raw = String(error && error.message ? error.message : '');
    if (/returned values aren't valid|could not decode|abi decoding|invalid abi/i.test(raw)) {
      var expected = state.config && state.config.chainId ? state.config.chainId : 'из config/contract.json';
      return fbError(
        'RPC_ERROR',
        'Не удалось прочитать данные контракта. Убедитесь, что MetaMask подключён к сети chainId=' +
          expected + ' и адрес контракта в config/contract.json актуален.'
      );
    }

    return fbError('RPC_ERROR', extractReason(error) || 'Ошибка обращения к блокчейну.');
  }

  function mapTxError(error) {
    if (error && error.name === 'FedchBucketError') return error;

    if (isUserRejection(error)) {
      return fbError('USER_REJECTED', 'Вы отклонили подпись транзакции в MetaMask.');
    }

    return fbError('TX_FAILED', extractReason(error) || 'Транзакция не выполнена.');
  }

  async function guard(handler) {
    try {
      return await handler();
    } catch (error) {
      throw mapError(error);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Конфигурация и контракт                                             */
  /* ------------------------------------------------------------------ */

  async function fallbackLoadConfig() {
    if (!global.fetch) {
      throw fbError('RPC_ERROR', 'configLoader.js не подключен, а fetch недоступен.');
    }

    var base = global.document && global.document.baseURI ? global.document.baseURI : 'http://localhost/';
    var abiResponse = await global.fetch(new URL('config/abi.json', base).href, { cache: 'no-cache' });
    var contractResponse = await global.fetch(new URL('config/contract.json', base).href, { cache: 'no-cache' });
    var abi = await abiResponse.json();
    var contract = await contractResponse.json();

    return {
      abi: Array.isArray(abi) ? abi : abi.abi,
      network: String(contract.network || ''),
      chainId: Number(contract.chainId),
      address: String(contract.address || ''),
      deployTxHash: contract.deployTxHash || null
    };
  }

  async function loadConfig() {
    if (state.config) return state.config;

    var config;
    if (global.configLoader && typeof global.configLoader.load === 'function') {
      config = await global.configLoader.load();
    } else {
      config = await fallbackLoadConfig();
    }

    if (!config || !Array.isArray(config.abi) || !config.abi.length) {
      throw fbError('NO_CONTRACT_CONFIG', 'ABI контракта не найден: frontend/config/abi.json пуст или имеет неверный формат.');
    }
    if (!isAddress(config.address)) {
      throw fbError('NO_CONTRACT_CONFIG', 'Контракт ещё не задеплоен: проверьте frontend/config/contract.json.');
    }
    if (!Number.isFinite(Number(config.chainId)) || Number(config.chainId) <= 0) {
      throw fbError('NO_CONTRACT_CONFIG', 'frontend/config/contract.json не содержит корректного chainId.');
    }

    state.config = config;
    return config;
  }

  async function ensureContract() {
    if (state.contract) return state.contract;

    var ethereum = getEthereum();
    var web3 = createWeb3();
    var config = await loadConfig();

    if (!config.address || !isAddress(config.address)) {
      throw fbError('NO_CONTRACT_CONFIG', 'Контракт ещё не задеплоен: проверьте frontend/config/contract.json.');
    }

    state.contract = new web3.eth.Contract(config.abi, config.address);
    return state.contract;
  }

  /**
   * web3.eth.getChainId() в v4 может вернуть number, bigint или hex-строку.
   */
  function parseChainId(value) {
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;

    var text = String(value === null || value === undefined ? '' : value).trim();
    if (/^0x[0-9a-f]+$/i.test(text)) return parseInt(text, 16);

    var parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  async function currentChainId() {
    var web3 = createWeb3();
    var chainId = parseChainId(await web3.eth.getChainId());
    if (!Number.isFinite(chainId) || chainId <= 0) {
      throw fbError('RPC_ERROR', 'Не удалось определить chainId сети из провайдера.');
    }
    return chainId;
  }

  function isCorrectChain(chainId) {
    if (!state.config) return false;
    return Number(state.config.chainId) === Number(chainId);
  }

  function requireConnection() {
    if (!state.account) {
      throw fbError('NOT_CONNECTED', 'Кошелек не подключен. Нажмите «Подключить MetaMask».');
    }
  }

  async function requireCorrectNetwork() {
    var chainId = await currentChainId();
    state.chainId = chainId;
    if (!isCorrectChain(chainId)) {
      throw fbError(
        'NETWORK_MISMATCH',
        'Кошелек подключен к сети chainId=' + chainId + ', а контракт развернут в сети chainId=' +
          state.config.chainId + '. Переключите сеть.'
      );
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Построение JSON-ответов                                             */
  /* ------------------------------------------------------------------ */

  async function buildUserState() {
    if (!state.account) {
      throw fbError('NOT_CONNECTED', 'Кошелек не подключен. Нажмите «Подключить MetaMask».');
    }

    await loadConfig();

    // Всегда читаем сеть из провайдера: событие chainChanged может быть
    // пропущено, а UserState обязан отражать текущее состояние кошелька.
    var chainId = await currentChainId();
    state.chainId = chainId;

    // Несовпадение сети — не ошибка (ARCHITECTURE.md §3.1): контракта в этой
    // сети нет, поэтому чтение из него даст «Returned values aren't valid».
    // Возвращаем пустое состояние с isCorrectNetwork = false, UI покажет баннер.
    if (!isCorrectChain(chainId)) {
      return {
        address: checksum(state.account),
        isConnected: true,
        isFounder: false,
        votes: 0,
        sharePercent: 0,
        totalVotes: 0,
        chainId: Number(chainId),
        isCorrectNetwork: false
      };
    }

    var contract = await ensureContract();

    var results = await Promise.all([
      contract.methods.isFounder(state.account).call(),
      contract.methods.getVotes(state.account).call(),
      contract.methods.getTotalVotes().call()
    ]);

    var isFounder = !!results[0];
    var votes = toNumber(results[1]);
    var totalVotes = toNumber(results[2]);

    return {
      address: checksum(state.account),
      isConnected: true,
      isFounder: isFounder,
      votes: votes,
      sharePercent: percent(votes, totalVotes),
      totalVotes: totalVotes,
      chainId: Number(chainId),
      isCorrectNetwork: isCorrectChain(chainId)
    };
  }

  function buildProposalView(raw, userVote) {
    var voteCounts = asArray(pick(raw, 'voteCounts', 5)).map(toNumber);
    var totalVotesCast = toNumber(pick(raw, 'totalVotesCast', 6));
    var winnerRaw = toNumber(pick(raw, 'winningOptionIndex', 9));

    // Контракт возвращает type(uint256).max, если голосов не подано.
    var winningOptionIndex = totalVotesCast > 0 && typeof winnerRaw === 'number' ? winnerRaw : null;

    var userHasVoted = false;
    var userVoteOptionIndex = null;

    if (userVote) {
      var hasVoted = pick(userVote, 'hasVoted', 0);
      userHasVoted = hasVoted === true || hasVoted === 'true';
      if (userHasVoted) {
        var optionIndex = toNumber(pick(userVote, 'optionIndex', 1));
        if (typeof optionIndex === 'number') userVoteOptionIndex = optionIndex;
      }
    }

    return {
      id: toNumber(pick(raw, 'id', 0)),
      creator: checksum(pick(raw, 'creator', 1)),
      title: String(pick(raw, 'title', 2) === undefined ? '' : pick(raw, 'title', 2)),
      options: asArray(pick(raw, 'options', 3)).map(function (option) {
        return String(option);
      }),
      voteCounts: voteCounts,
      optionPercents: voteCounts.map(function (votes) {
        return percent(votes, totalVotesCast);
      }),
      totalVotesCast: totalVotesCast,
      votersCount: toNumber(pick(raw, 'votersCount', 7)),
      deadline: toNumber(pick(raw, 'deadline', 4)),
      isActive: !!pick(raw, 'votingOpen', 10),
      isFinalized: !!pick(raw, 'finalized', 8),
      winningOptionIndex: winningOptionIndex,
      userHasVoted: userHasVoted,
      userVoteOptionIndex: userVoteOptionIndex
    };
  }

  function buildTransferView(raw, hasApproved, isFounder, totalVotes) {
    var approvalVotes = toNumber(pick(raw, 'approvalVotes', 4));
    var executed = !!pick(raw, 'executed', 6);
    var from = pick(raw, 'from', 1);

    return {
      id: toNumber(pick(raw, 'id', 0)),
      from: checksum(from),
      to: checksum(pick(raw, 'to', 2)),
      amount: toNumber(pick(raw, 'amount', 3)),
      approvalVotes: approvalVotes,
      approversCount: toNumber(pick(raw, 'approversCount', 5)),
      requiredVotes: toNumber(pick(raw, 'requiredVotes', 7)),
      approvalPercent: percent(approvalVotes, totalVotes),
      isExecuted: executed,
      userHasApproved: !!hasApproved,
      isCreator: !!(state.account && sameAddress(from, state.account)),
      canApprove: !!(state.account && isFounder && !executed && !hasApproved)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — подключение                                         */
  /* ------------------------------------------------------------------ */

  async function connectWallet() {
    var ethereum = getEthereum();
    var accounts;

    try {
      accounts = await ethereum.request({ method: 'eth_requestAccounts' });
    } catch (error) {
      throw mapError(error);
    }

    if (!accounts || !accounts.length) {
      throw fbError('NOT_CONNECTED', 'MetaMask не вернул ни одного аккаунта.');
    }

    state.account = accounts[0];
    createWeb3();
    bindProvider();
    await ensureContract();

    try {
      state.chainId = await currentChainId();
    } catch (error) {
      state.chainId = null;
    }

    return guard(buildUserState);
  }

  async function ensureCorrectNetwork() {
    return guard(async function () {
      var ethereum = getEthereum();
      var config = await loadConfig();
      var chainId = await currentChainId();

      state.chainId = chainId;
      if (Number(config.chainId) === chainId) return true;

      var targetHex = '0x' + Number(config.chainId).toString(16);

      try {
        await ethereum.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: targetHex }]
        });
      } catch (error) {
        if (Number(error && error.code) === 4902) {
          var chainParams = KNOWN_CHAINS[Number(config.chainId)];
          if (!chainParams) {
            throw fbError(
              'CHAIN_NOT_ADDED',
              'Сеть chainId=' + config.chainId + ' не добавлена в MetaMask. Добавьте её вручную.'
            );
          }

          try {
            await ethereum.request({
              method: 'wallet_addEthereumChain',
              params: [
                {
                  chainId: targetHex,
                  chainName: chainParams.chainName,
                  rpcUrls: chainParams.rpcUrls,
                  blockExplorerUrls: chainParams.blockExplorerUrls,
                  nativeCurrency: chainParams.nativeCurrency
                }
              ]
            });
          } catch (addError) {
            throw mapError(addError);
          }
        } else {
          throw mapError(error);
        }
      }

      state.chainId = await currentChainId();
      return Number(config.chainId) === state.chainId;
    });
  }

  async function getUserState() {
    return guard(buildUserState);
  }

  function isWalletConnected() {
    return !!state.account;
  }

  function disconnect() {
    state.account = null;
  }

  function onAccountChanged(callback) {
    if (typeof callback === 'function') state.accountListeners.push(callback);
  }

  function onChainChanged(callback) {
    if (typeof callback === 'function') state.chainListeners.push(callback);
  }

  /* ------------------------------------------------------------------ */
  /* Провайдер MetaMask: смена аккаунта и сети                           */
  /* ------------------------------------------------------------------ */

  function bindProvider() {
    if (state.providerBound) return;

    var ethereum = global.ethereum;
    if (!ethereum || typeof ethereum.on !== 'function') return;

    ethereum.on('accountsChanged', function (accounts) {
      if (!accounts || !accounts.length) {
        state.account = null;
        return;
      }
      state.account = accounts[0];
      refreshAccountSilently();
    });

    ethereum.on('chainChanged', function (hexChainId) {
      var chainId = parseInt(String(hexChainId), 16);
      if (!Number.isFinite(chainId)) return;
      state.chainId = chainId;

      var info = { chainId: chainId, isCorrectNetwork: isCorrectChain(chainId) };
      state.chainListeners.slice().forEach(function (callback) {
        try {
          callback(info);
        } catch (error) {
          // ошибка подписчика не должна ломать сервис
        }
      });
    });

    state.providerBound = true;
  }

  async function refreshAccountSilently() {
    if (!state.account) return;
    try {
      var user = await buildUserState();
      state.accountListeners.slice().forEach(function (callback) {
        try {
          callback(user);
        } catch (error) {
          // ignore
        }
      });
    } catch (error) {
      // Контракт/сеть ещё не готовы — молча ждём следующего события.
    }
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — чтение                                              */
  /* ------------------------------------------------------------------ */

  async function getDAOInfo() {
    return guard(async function () {
      var contract = await ensureContract();
      await requireCorrectNetwork();
      var results = await Promise.all([
        contract.methods.getTotalVotes().call(),
        contract.methods.getFoundersCount().call(),
        contract.methods.getProposalsCount().call(),
        contract.methods.getTransferRequestsCount().call()
      ]);

      return {
        totalVotes: toNumber(results[0]),
        foundersCount: toNumber(results[1]),
        proposalsCount: toNumber(results[2]),
        transferRequestsCount: toNumber(results[3])
      };
    });
  }

  async function getFoundersList() {
    return guard(async function () {
      var contract = await ensureContract();
      await requireCorrectNetwork();
      var results = await Promise.all([
        contract.methods.getFounders().call(),
        contract.methods.getTotalVotes().call()
      ]);

      var addresses = asArray(pick(results[0], 'addresses', 0));
      var votes = asArray(pick(results[0], 'votes', 1));
      var totalVotes = toNumber(results[1]);

      return addresses.map(function (address, index) {
        var weight = toNumber(votes[index]);
        return {
          address: checksum(address),
          votes: weight,
          sharePercent: percent(weight, totalVotes),
          isCurrentUser: !!(state.account && sameAddress(address, state.account))
        };
      });
    });
  }

  async function getProposals() {
    return guard(async function () {
      var contract = await ensureContract();
      await requireCorrectNetwork();
      var count = Number(toNumber(await contract.methods.getProposalsCount().call()));
      var account = state.account;
      var ids = [];
      var index;

      for (index = 0; index < count; index += 1) ids.push(index);

      return await Promise.all(
        ids.map(async function (id) {
          var requests = [contract.methods.getProposal(id).call()];
          if (account) requests.push(contract.methods.getUserVote(id, account).call());

          var results = await Promise.all(requests);
          return buildProposalView(results[0], results[1] || null);
        })
      );
    });
  }

  async function getTransferRequests() {
    return guard(async function () {
      var contract = await ensureContract();
      await requireCorrectNetwork();
      var count = Number(toNumber(await contract.methods.getTransferRequestsCount().call()));

      var totalVotes = toNumber(await contract.methods.getTotalVotes().call());
      var account = state.account;
      var accountIsFounder = false;

      if (account) {
        accountIsFounder = !!(await contract.methods.isFounder(account).call());
      }

      var ids = [];
      var index;
      for (index = 0; index < count; index += 1) ids.push(index);

      return await Promise.all(
        ids.map(async function (id) {
          var requests = [contract.methods.getTransferRequest(id).call()];
          if (account) requests.push(contract.methods.hasApprovedTransfer(id, account).call());

          var results = await Promise.all(requests);
          return buildTransferView(results[0], results[1] || false, accountIsFounder, totalVotes);
        })
      );
    });
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — транзакции                                          */
  /* ------------------------------------------------------------------ */

  async function sendTransaction(methodName, args) {
    var contract = await ensureContract();
    var method = contract.methods[methodName].apply(null, args);

    try {
      var receipt = await method.send({ from: state.account });
      return receipt && receipt.transactionHash ? receipt.transactionHash : null;
    } catch (error) {
      throw mapTxError(error);
    }
  }

  async function createProposal(title, options, deadlineUnixSeconds) {
    return guard(async function () {
      requireConnection();
      await ensureContract();
      await requireCorrectNetwork();

      var cleanTitle = typeof title === 'string' ? title.trim() : '';
      if (!cleanTitle) throw fbError('BAD_INPUT', 'Укажите заголовок голосования.');

      if (!Array.isArray(options) || options.length < 2) {
        throw fbError('BAD_INPUT', 'Нужно минимум два варианта ответа.');
      }

      var cleanOptions = options.map(function (option) {
        return typeof option === 'string' ? option.trim() : '';
      });
      if (cleanOptions.some(function (option) { return !option; })) {
        throw fbError('BAD_INPUT', 'Все варианты ответа должны быть заполнены.');
      }

      var deadline = Number(deadlineUnixSeconds);
      if (!Number.isFinite(deadline) || Math.floor(deadline) !== deadline) {
        throw fbError('BAD_INPUT', 'Некорректная дата окончания голосования.');
      }
      if (deadline <= Math.floor(Date.now() / 1000)) {
        throw fbError('BAD_INPUT', 'Дата окончания голосования должна быть в будущем.');
      }

      var latestBlock = await state.web3.eth.getBlock('latest');
      var blockTimestamp = toNumber(latestBlock && latestBlock.timestamp);
      if (typeof blockTimestamp !== 'number' || blockTimestamp <= 0) {
        blockTimestamp = Math.floor(Date.now() / 1000);
      }

      var durationSeconds = Math.max(60, deadline - blockTimestamp);

      return await sendTransaction('createProposal', [cleanTitle, cleanOptions, durationSeconds]);
    });
  }

  async function castVote(proposalId, optionIndex) {
    return guard(async function () {
      requireConnection();
      await ensureContract();
      await requireCorrectNetwork();

      var id = toInt(proposalId);
      var option = toInt(optionIndex);
      if (id === null || id < 0) throw fbError('BAD_INPUT', 'Некорректный id голосования.');
      if (option === null || option < 0) throw fbError('BAD_INPUT', 'Некорректный индекс варианта ответа.');

      return await sendTransaction('vote', [id, option]);
    });
  }

  async function finalizeProposal(proposalId) {
    return guard(async function () {
      requireConnection();
      await ensureContract();
      await requireCorrectNetwork();

      var id = toInt(proposalId);
      if (id === null || id < 0) throw fbError('BAD_INPUT', 'Некорректный id голосования.');

      return await sendTransaction('finalizeProposal', [id]);
    });
  }

  async function createTransferRequest(toAddress, amount) {
    return guard(async function () {
      requireConnection();
      await ensureContract();
      await requireCorrectNetwork();

      if (!isAddress(toAddress)) {
        throw fbError('BAD_INPUT', 'Укажите корректный адрес получателя (0x + 40 hex).');
      }
      if (sameAddress(toAddress, state.account)) {
        throw fbError('BAD_INPUT', 'Нельзя передать голоса самому себе.');
      }

      var cleanAmount = toInt(amount);
      if (cleanAmount === null || cleanAmount <= 0) {
        throw fbError('BAD_INPUT', 'Количество голосов должно быть целым положительным числом.');
      }

      var votes = toNumber(await state.contract.methods.getVotes(state.account).call());
      if (cleanAmount > votes) {
        throw fbError('BAD_INPUT', 'Нельзя передать больше голосов, чем у вас есть (' + votes + ').');
      }

      return await sendTransaction('requestVoteTransfer', [toAddress, cleanAmount]);
    });
  }

  async function approveTransferRequest(requestId) {
    return guard(async function () {
      requireConnection();
      await ensureContract();
      await requireCorrectNetwork();

      var id = toInt(requestId);
      if (id === null || id < 0) throw fbError('BAD_INPUT', 'Некорректный id заявки на передачу.');

      return await sendTransaction('approveVoteTransfer', [id]);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — события                                             */
  /* ------------------------------------------------------------------ */

  function notifyEvent(event) {
    state.pendingEvent = event;

    if (state.debounceTimer) return;

    state.debounceTimer = setTimeout(function () {
      var current = state.pendingEvent;
      state.pendingEvent = null;
      state.debounceTimer = null;

      if (!current) return;

      state.eventListeners.slice().forEach(function (callback) {
        try {
          callback(current);
        } catch (error) {
          // ignore
        }
      });

      if (WEIGHT_EVENT_NAMES.indexOf(current.type) >= 0) {
        refreshAccountSilently();
      }
    }, 300);
  }

  function handleContractEvent(name, event) {
    var id = null;
    var values = event && event.returnValues;

    if (values) {
      if (values.proposalId !== undefined) id = toNumber(values.proposalId);
      else if (values.requestId !== undefined) id = toNumber(values.requestId);
    }

    notifyEvent({ type: name, id: typeof id === 'number' ? id : null });
  }

  async function bindContractEvents() {
    if (state.eventsBound) return;

    var contract;
    try {
      contract = await ensureContract();
    } catch (error) {
      return; // конфиг/кошелек ещё не готовы — поднимемся по следующему вызову/поллингу
    }

    state.eventsBound = true;

    EVENT_NAMES.forEach(function (name) {
      try {
        var subscription = contract.events[name]({ fromBlock: 'latest' });
        subscription.on('data', function (event) {
          handleContractEvent(name, event);
        });
        subscription.on('error', function () {
          // HTTP-провайдер может не поддерживать eth_subscribe — работает поллинг.
        });
        state.subscriptions.push(subscription);
      } catch (error) {
        // Молча: остаётся резервный опрос блоков.
      }
    });
  }

  function startBlockPolling() {
    if (state.pollTimer) return;

    state.pollTimer = setInterval(function () {
      if (!state.account) return;

      var web3;
      try {
        web3 = createWeb3();
      } catch (error) {
        return;
      }

      web3.eth
        .getBlockNumber()
        .then(function (blockNumber) {
          var current = toNumber(blockNumber);
          if (typeof current !== 'number') return;
          if (state.lastBlock !== null && current !== state.lastBlock) {
            notifyEvent({ type: 'NewBlock', id: null });
          }
          state.lastBlock = current;
        })
        .catch(function () {
          // сеть недоступна — попробуем на следующем тике
        });
    }, 6000);
  }

  function subscribeToEvents(callback) {
    if (typeof callback !== 'function') return;

    state.eventListeners.push(callback);
    bindContractEvents();
    startBlockPolling();
  }

  function unsubscribeFromEvents() {
    state.eventListeners = [];

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
    state.pendingEvent = null;

    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }

    state.subscriptions.forEach(function (subscription) {
      try {
        if (subscription && typeof subscription.unsubscribe === 'function') {
          subscription.unsubscribe();
        }
      } catch (error) {
        // ignore
      }
    });

    state.subscriptions = [];
    state.eventsBound = false;
    state.lastBlock = null;
  }

  /* ------------------------------------------------------------------ */
  /* Экспорт                                                             */
  /* ------------------------------------------------------------------ */

  var api = {
    // 3.1 подключение
    connectWallet: connectWallet,
    ensureCorrectNetwork: ensureCorrectNetwork,
    getUserState: getUserState,
    isWalletConnected: isWalletConnected,
    disconnect: disconnect,
    onAccountChanged: onAccountChanged,
    onChainChanged: onChainChanged,

    // 3.2 чтение
    getDAOInfo: getDAOInfo,
    getFoundersList: getFoundersList,
    getProposals: getProposals,
    getTransferRequests: getTransferRequests,

    // 3.3 транзакции
    createProposal: createProposal,
    castVote: castVote,
    finalizeProposal: finalizeProposal,
    createTransferRequest: createTransferRequest,
    approveTransferRequest: approveTransferRequest,

    // 3.4 события
    subscribeToEvents: subscribeToEvents,
    unsubscribeFromEvents: unsubscribeFromEvents,

    // сервисная информация
    isMock: false
  };

  global.FedchBucketService = api;
  global.web3Service = api;
})(typeof window !== 'undefined' ? window : globalThis);
