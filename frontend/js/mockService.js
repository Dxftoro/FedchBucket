/*!
 * FedchBucket — mockService.js
 * Мок клиентского Web3-слоя (ROLE_WEB3).
 *
 * Полностью повторяет публичный интерфейс frontend/js/web3Service.js,
 * зафиксированный в ARCHITECTURE.md §3.1–3.5 (FROZEN).
 * Работает на данных в памяти + localStorage, без Web3.js и без MetaMask.
 *
 * Подключение:  <script src="js/mockService.js"></script>
 * Использование: window.FedchBucketService (алиас: window.mockService).
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Константы                                                           */
  /* ------------------------------------------------------------------ */

  var STORAGE_KEY = 'fedchbucket_mock_v1';
  var STATE_VERSION = 1;
  var CHAIN_ID = 11155111; // Sepolia, совпадает с contract.json
  var NETWORK = 'sepolia';
  var TX_DELAY_MS = 600;
  var EVENT_DEBOUNCE_MS = 300;
  var ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

  var ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

  // Демонстрационные адреса. Формат 0x + 40 hex; checksum здесь
  // псевдо-EIP55 (в моке не нужен keccak), регистр стабилен между вызовами.
  var FOUNDER_A = '0xA11CE00000000000000000000000000000000001'; // 40 голосов
  var FOUNDER_B = '0xB0B0000000000000000000000000000000000002'; // 35 голосов
  var FOUNDER_C = '0xC0FFEE0000000000000000000000000000000003'; // 25 (передал долю)
  var FOUNDER_E = '0xE0E0000000000000000000000000000000000005'; // 25 (получатель)
  var RECEIVER_D = '0xD00D000000000000000000000000000000000004';  // получатель ожидающей заявки

  /* ------------------------------------------------------------------ */
  /* Вспомогательные функции                                             */
  /* ------------------------------------------------------------------ */

  function nowSec() {
    return Math.floor(Date.now() / 1000);
  }

  function lower(addr) {
    return String(addr || '').toLowerCase();
  }

  function sameAddress(a, b) {
    return lower(a) === lower(b);
  }

  function isAddress(value) {
    return typeof value === 'string' && ADDRESS_RE.test(value) && lower(value) !== ZERO_ADDRESS;
  }

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function percent(part, total) {
    if (!total || total <= 0) return 0;
    return round2((part / total) * 100);
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function randomTxHash() {
    var chars = '0123456789abcdef';
    var hash = '0x';
    for (var i = 0; i < 64; i += 1) {
      hash += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return hash;
  }

  function fbError(code, message) {
    var error = new Error(message);
    error.name = 'FedchBucketError';
    error.code = code;
    return error;
  }

  function isInt(value) {
    return typeof value === 'number' && Number.isFinite(value) && Math.floor(value) === value;
  }

  /* ------------------------------------------------------------------ */
  /* Состояние и сид                                                     */
  /* ------------------------------------------------------------------ */

  function seedState() {
    var now = nowSec();

    var state = {
      version: STATE_VERSION,
      mockAccount: FOUNDER_A,
      founders: [
        { address: FOUNDER_A, votes: 40 },
        { address: FOUNDER_B, votes: 35 },
        { address: FOUNDER_E, votes: 25 }
      ],
      proposals: [
        {
          id: 0,
          creator: FOUNDER_A,
          title: 'Выбор названия для внутреннего токена DAO',
          options: ['FEDCH', 'BUCKET', 'FDB'],
          deadline: now + 3 * 60 * 60,
          voteCounts: [40, 0, 35],
          votesBy: (function () {
            var votes = {};
            votes[lower(FOUNDER_A)] = 0;
            votes[lower(FOUNDER_B)] = 2;
            return votes;
          })(),
          finalized: false
        },
        {
          id: 1,
          creator: FOUNDER_B,
          title: 'Принять бюджет на первый квартал',
          options: ['За', 'Против'],
          deadline: now - 60 * 60,
          voteCounts: [75, 25],
          votesBy: (function () {
            var votes = {};
            votes[lower(FOUNDER_A)] = 0;
            votes[lower(FOUNDER_B)] = 0;
            votes[lower(FOUNDER_C)] = 1;
            return votes;
          })(),
          finalized: false
        }
      ],
      transfers: [
        {
          // Исполненная заявка: C полностью передал 25 голосов новому E.
          id: 0,
          from: FOUNDER_C,
          to: FOUNDER_E,
          amount: 25,
          approvalsBy: (function () {
            var approvals = {};
            approvals[lower(FOUNDER_A)] = 40;
            approvals[lower(FOUNDER_B)] = 35;
            return approvals;
          })(),
          executed: true
        },
        {
          // Ожидающая заявка: B передаёт 10 голосов D, одобрено только 25% (C).
          id: 1,
          from: FOUNDER_B,
          to: RECEIVER_D,
          amount: 10,
          approvalsBy: (function () {
            var approvals = {};
            approvals[lower(FOUNDER_C)] = 25;
            return approvals;
          })(),
          executed: false
        }
      ],
      nextProposalId: 2,
      nextTransferId: 2
    };

    return state;
  }

  function isValidState(candidate) {
    return !!(
      candidate &&
      candidate.version === STATE_VERSION &&
      Array.isArray(candidate.founders) &&
      Array.isArray(candidate.proposals) &&
      Array.isArray(candidate.transfers) &&
      isInt(candidate.nextProposalId) &&
      isInt(candidate.nextTransferId)
    );
  }

  function loadState() {
    try {
      var raw = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (isValidState(parsed)) return parsed;
      }
    } catch (error) {
      // localStorage может быть недоступен (file://) или повреждён — используем сид.
    }
    return seedState();
  }

  function persist() {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }
    } catch (error) {
      // Без localStorage мок продолжает работать в памяти.
    }
  }

  var state = loadState();

  // Состояние подключения не персистим: после перезагрузки страницы
  // пользователь снова нажимает «Подключить».
  state.connected = false;
  state.currentAccount = null;

  /* ------------------------------------------------------------------ */
  /* Селекторы                                                           */
  /* ------------------------------------------------------------------ */

  function findFounder(address) {
    var key = lower(address);
    for (var i = 0; i < state.founders.length; i += 1) {
      if (lower(state.founders[i].address) === key) return state.founders[i];
    }
    return null;
  }

  function totalVotesOf() {
    return state.founders.reduce(function (sum, founder) {
      return sum + founder.votes;
    }, 0);
  }

  function removeFounder(address) {
    var key = lower(address);
    for (var i = 0; i < state.founders.length; i += 1) {
      if (lower(state.founders[i].address) === key) {
        state.founders.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  function findProposal(proposalId) {
    var id = Number(proposalId);
    for (var i = 0; i < state.proposals.length; i += 1) {
      if (state.proposals[i].id === id) return state.proposals[i];
    }
    return null;
  }

  function findTransfer(requestId) {
    var id = Number(requestId);
    for (var i = 0; i < state.transfers.length; i += 1) {
      if (state.transfers[i].id === id) return state.transfers[i];
    }
    return null;
  }

  function proposalVotersCount(proposal) {
    return Object.keys(proposal.votesBy || {}).length;
  }

  function proposalVotesCast(proposal) {
    return proposal.voteCounts.reduce(function (sum, votes) {
      return sum + votes;
    }, 0);
  }

  function deriveProposal(proposal) {
    var votersCount = proposalVotersCount(proposal);
    var totalVotesCast = proposalVotesCast(proposal);
    var allVoted = state.founders.length > 0 && votersCount >= state.founders.length;
    var timeUp = nowSec() >= proposal.deadline;
    var isFinalized = !!(proposal.finalized || timeUp || allVoted);

    var winningOptionIndex = null;
    if (isFinalized && totalVotesCast > 0) {
      winningOptionIndex = 0;
      for (var i = 1; i < proposal.voteCounts.length; i += 1) {
        if (proposal.voteCounts[i] > proposal.voteCounts[winningOptionIndex]) {
          winningOptionIndex = i;
        }
      }
    }

    return {
      votersCount: votersCount,
      totalVotesCast: totalVotesCast,
      isFinalized: isFinalized,
      isActive: !isFinalized && nowSec() < proposal.deadline,
      winningOptionIndex: winningOptionIndex
    };
  }

  function transferApprovalVotes(transfer) {
    var approvals = transfer.approvalsBy || {};
    return Object.keys(approvals).reduce(function (sum, address) {
      return sum + (approvals[address] || 0);
    }, 0);
  }

  function deriveTransfer(transfer) {
    var approvalVotes = transferApprovalVotes(transfer);
    var totalVotes = totalVotesOf();
    return {
      approvalVotes: approvalVotes,
      approversCount: Object.keys(transfer.approvalsBy || {}).length,
      requiredVotes: Math.floor(totalVotes / 2) + 1,
      approvalPercent: percent(approvalVotes, totalVotes),
      canExecute: approvalVotes * 2 > totalVotes
    };
  }

  /* ------------------------------------------------------------------ */
  /* События                                                             */
  /* ------------------------------------------------------------------ */

  var listeners = {
    account: [],
    chain: [],
    events: []
  };

  var pendingEvents = [];
  var eventTimer = null;

  function emitEvent(type, id) {
    pendingEvents.push({ type: type, id: id === undefined ? null : id });

    if (eventTimer) return;

    eventTimer = setTimeout(function () {
      var batch = pendingEvents;
      pendingEvents = [];
      eventTimer = null;

      if (!batch.length) return;

      var last = batch[batch.length - 1];
      listeners.events.slice().forEach(function (callback) {
        try {
          callback({ type: last.type, id: last.id });
        } catch (error) {
          // Ошибка подписчика не должна ломать сервис.
          if (global.console) global.console.error('[mockService] event listener error', error);
        }
      });
    }, EVENT_DEBOUNCE_MS);
  }

  function emitAccountChanged() {
    var user = buildUserState();
    listeners.account.slice().forEach(function (callback) {
      try {
        callback(user);
      } catch (error) {
        if (global.console) global.console.error('[mockService] account listener error', error);
      }
    });
  }

  function emitChainChanged() {
    var info = { chainId: CHAIN_ID, isCorrectNetwork: true };
    listeners.chain.slice().forEach(function (callback) {
      try {
        callback(info);
      } catch (error) {
        if (global.console) global.console.error('[mockService] chain listener error', error);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Построение JSON-ответов                                             */
  /* ------------------------------------------------------------------ */

  function buildUserState() {
    var address = state.currentAccount || '';
    var founder = address ? findFounder(address) : null;
    var totalVotes = totalVotesOf();
    var votes = founder ? founder.votes : 0;

    return {
      address: address,
      isConnected: !!state.connected,
      isFounder: !!founder,
      votes: votes,
      sharePercent: percent(votes, totalVotes),
      totalVotes: totalVotes,
      chainId: CHAIN_ID,
      isCorrectNetwork: true
    };
  }

  function buildFounderView(founder) {
    var totalVotes = totalVotesOf();
    return {
      address: founder.address,
      votes: founder.votes,
      sharePercent: percent(founder.votes, totalVotes),
      isCurrentUser: !!(state.connected && state.currentAccount && sameAddress(founder.address, state.currentAccount))
    };
  }

  function buildProposalView(proposal) {
    var derived = deriveProposal(proposal);
    var account = state.connected ? state.currentAccount : null;
    var hasVoted = !!(account && Object.prototype.hasOwnProperty.call(proposal.votesBy, lower(account)));
    var userVote = hasVoted ? proposal.votesBy[lower(account)] : null;

    return {
      id: proposal.id,
      creator: proposal.creator,
      title: proposal.title,
      options: proposal.options.slice(),
      voteCounts: proposal.voteCounts.slice(),
      optionPercents: proposal.voteCounts.map(function (votes) {
        return percent(votes, derived.totalVotesCast);
      }),
      totalVotesCast: derived.totalVotesCast,
      votersCount: derived.votersCount,
      deadline: proposal.deadline,
      isActive: derived.isActive,
      isFinalized: derived.isFinalized,
      winningOptionIndex: derived.winningOptionIndex,
      userHasVoted: hasVoted,
      userVoteOptionIndex: userVote
    };
  }

  function buildTransferView(transfer) {
    var derived = deriveTransfer(transfer);
    var account = state.connected ? state.currentAccount : null;
    var key = account ? lower(account) : '';
    var founder = account ? findFounder(account) : null;
    var hasApproved = !!(account && Object.prototype.hasOwnProperty.call(transfer.approvalsBy, key));

    return {
      id: transfer.id,
      from: transfer.from,
      to: transfer.to,
      amount: transfer.amount,
      approvalVotes: derived.approvalVotes,
      approversCount: derived.approversCount,
      requiredVotes: derived.requiredVotes,
      approvalPercent: derived.approvalPercent,
      isExecuted: !!transfer.executed,
      userHasApproved: hasApproved,
      isCreator: !!(account && sameAddress(transfer.from, account)),
      canApprove: !!(state.connected && founder && !transfer.executed && !hasApproved)
    };
  }

  /* ------------------------------------------------------------------ */
  /* Проверки перед транзакциями                                         */
  /* ------------------------------------------------------------------ */

  function requireConnected() {
    if (!state.connected || !state.currentAccount) {
      throw fbError('NOT_CONNECTED', 'Кошелек не подключен. Нажмите «Подключить MetaMask».');
    }
  }

  function requireFounder() {
    var founder = findFounder(state.currentAccount);
    if (!founder) {
      throw fbError('TX_FAILED', 'Действие доступно только действующему учредителю DAO.');
    }
    return founder;
  }

  /* ------------------------------------------------------------------ */
  /* Исполнение передачи голосов                                         */
  /* ------------------------------------------------------------------ */

  function executeTransfer(transfer) {
    var sender = findFounder(transfer.from);
    if (!sender) {
      throw fbError('TX_FAILED', 'Отправитель больше не является действующим учредителем.');
    }
    if (sender.votes < transfer.amount) {
      throw fbError('TX_FAILED', 'У отправителя недостаточно голосов для передачи.');
    }

    sender.votes -= transfer.amount;

    var receiver = findFounder(transfer.to);
    if (receiver) {
      receiver.votes += transfer.amount;
      emitEvent('FounderAdded', null);
    } else {
      state.founders.push({ address: transfer.to, votes: transfer.amount });
      emitEvent('FounderAdded', null);
    }

    if (sender.votes === 0) {
      removeFounder(sender.address);
      emitEvent('FounderRemoved', null);
    }

    transfer.executed = true;
    persist();
    emitEvent('TransferExecuted', transfer.id);
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — подключение                                         */
  /* ------------------------------------------------------------------ */

  async function connectWallet() {
    await delay(TX_DELAY_MS);

    state.connected = true;
    if (!isAddress(state.mockAccount)) {
      state.mockAccount = state.founders.length ? state.founders[0].address : FOUNDER_A;
    }
    state.currentAccount = state.mockAccount;

    return buildUserState();
  }

  async function ensureCorrectNetwork() {
    // Мок всегда работает в правильной сети (Sepolia).
    return true;
  }

  async function getUserState() {
    requireConnected();
    return buildUserState();
  }

  function isWalletConnected() {
    return !!state.connected;
  }

  function disconnect() {
    state.connected = false;
    state.currentAccount = null;
  }

  function onAccountChanged(callback) {
    if (typeof callback === 'function') listeners.account.push(callback);
  }

  function onChainChanged(callback) {
    if (typeof callback === 'function') listeners.chain.push(callback);
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — чтение                                              */
  /* ------------------------------------------------------------------ */

  async function getDAOInfo() {
    return {
      totalVotes: totalVotesOf(),
      foundersCount: state.founders.length,
      proposalsCount: state.proposals.length,
      transferRequestsCount: state.transfers.length
    };
  }

  async function getFoundersList() {
    return state.founders.map(buildFounderView);
  }

  async function getProposals() {
    return state.proposals
      .slice()
      .sort(function (a, b) { return a.id - b.id; })
      .map(buildProposalView);
  }

  async function getTransferRequests() {
    return state.transfers
      .slice()
      .sort(function (a, b) { return a.id - b.id; })
      .map(buildTransferView);
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — транзакции                                          */
  /* ------------------------------------------------------------------ */

  async function createProposal(title, options, deadlineUnixSeconds) {
    requireConnected();
    requireFounder();

    var cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle) {
      throw fbError('BAD_INPUT', 'Укажите заголовок голосования.');
    }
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
    if (!isInt(deadline) || deadline <= nowSec()) {
      throw fbError('BAD_INPUT', 'Дата окончания голосования должна быть в будущем.');
    }

    await delay(TX_DELAY_MS);

    var proposalId = state.nextProposalId;
    state.nextProposalId += 1;

    state.proposals.push({
      id: proposalId,
      creator: state.currentAccount,
      title: cleanTitle,
      options: cleanOptions,
      deadline: deadline,
      voteCounts: cleanOptions.map(function () { return 0; }),
      votesBy: {},
      finalized: false
    });

    persist();
    emitEvent('ProposalCreated', proposalId);

    return randomTxHash();
  }

  async function castVote(proposalId, optionIndex) {
    requireConnected();
    requireFounder();

    var proposal = findProposal(proposalId);
    if (!proposal) {
      throw fbError('TX_FAILED', 'Голосование не найдено.');
    }

    var derived = deriveProposal(proposal);
    if (!derived.isActive) {
      throw fbError('TX_FAILED', 'Голосование уже завершено.');
    }
    if (!isInt(Number(optionIndex)) || Number(optionIndex) < 0 || Number(optionIndex) >= proposal.options.length) {
      throw fbError('BAD_INPUT', 'Некорректный индекс варианта ответа.');
    }

    var key = lower(state.currentAccount);
    if (Object.prototype.hasOwnProperty.call(proposal.votesBy, key)) {
      throw fbError('TX_FAILED', 'Вы уже голосовали в этом голосовании.');
    }

    await delay(TX_DELAY_MS);

    var index = Number(optionIndex);
    var weight = findFounder(state.currentAccount).votes;

    proposal.votesBy[key] = index;
    proposal.voteCounts[index] += weight;

    persist();
    emitEvent('Voted', proposal.id);

    if (proposalVotersCount(proposal) >= state.founders.length) {
      proposal.finalized = true;
      persist();
      emitEvent('ProposalFinalized', proposal.id);
    }

    return randomTxHash();
  }

  async function finalizeProposal(proposalId) {
    requireConnected();

    var proposal = findProposal(proposalId);
    if (!proposal) {
      throw fbError('TX_FAILED', 'Голосование не найдено.');
    }
    if (proposal.finalized) {
      throw fbError('TX_FAILED', 'Итоги этого голосования уже подведены.');
    }

    var derived = deriveProposal(proposal);
    if (!derived.isFinalized) {
      throw fbError('TX_FAILED', 'Голосование ещё не завершено: дедлайн не наступил и не проголосовали все учредители.');
    }

    await delay(TX_DELAY_MS);

    proposal.finalized = true;
    persist();
    emitEvent('ProposalFinalized', proposal.id);

    return randomTxHash();
  }

  async function createTransferRequest(toAddress, amount) {
    requireConnected();
    var founder = requireFounder();

    if (!isAddress(toAddress)) {
      throw fbError('BAD_INPUT', 'Укажите корректный адрес получателя (0x + 40 hex).');
    }
    if (sameAddress(toAddress, state.currentAccount)) {
      throw fbError('BAD_INPUT', 'Нельзя передать голоса самому себе.');
    }

    var cleanAmount = Number(amount);
    if (!isInt(cleanAmount) || cleanAmount <= 0) {
      throw fbError('BAD_INPUT', 'Количество голосов должно быть целым положительным числом.');
    }
    if (cleanAmount > founder.votes) {
      throw fbError('BAD_INPUT', 'Нельзя передать больше голосов, чем у вас есть (' + founder.votes + ').');
    }

    await delay(TX_DELAY_MS);

    var requestId = state.nextTransferId;
    state.nextTransferId += 1;

    state.transfers.push({
      id: requestId,
      from: state.currentAccount,
      to: toAddress,
      amount: cleanAmount,
      approvalsBy: {},
      executed: false
    });

    persist();
    emitEvent('TransferRequested', requestId);

    return randomTxHash();
  }

  async function approveTransferRequest(requestId) {
    requireConnected();
    var founder = requireFounder();

    var transfer = findTransfer(requestId);
    if (!transfer) {
      throw fbError('TX_FAILED', 'Заявка на передачу не найдена.');
    }
    if (transfer.executed) {
      throw fbError('TX_FAILED', 'Эта заявка уже исполнена.');
    }

    var key = lower(state.currentAccount);
    if (Object.prototype.hasOwnProperty.call(transfer.approvalsBy, key)) {
      throw fbError('TX_FAILED', 'Вы уже одобрили эту заявку.');
    }

    await delay(TX_DELAY_MS);

    transfer.approvalsBy[key] = founder.votes;
    persist();
    emitEvent('TransferVoted', transfer.id);

    var derived = deriveTransfer(transfer);
    if (derived.canExecute) {
      executeTransfer(transfer);
    }

    return randomTxHash();
  }

  /* ------------------------------------------------------------------ */
  /* Публичный API — события                                             */
  /* ------------------------------------------------------------------ */

  function subscribeToEvents(callback) {
    if (typeof callback === 'function') listeners.events.push(callback);
  }

  function unsubscribeFromEvents() {
    listeners.events = [];
    pendingEvents = [];
    if (eventTimer) {
      clearTimeout(eventTimer);
      eventTimer = null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Mock-only хелперы для отладки UI                                    */
  /* ------------------------------------------------------------------ */

  async function __setMockAccount(address) {
    if (!isAddress(address)) {
      throw fbError('BAD_INPUT', 'Некорректный адрес для мока.');
    }

    state.mockAccount = address;
    if (state.connected) {
      state.currentAccount = address;
      emitAccountChanged();
    }
    persist();
    return buildUserState();
  }

  function __setMockChainId(chainId) {
    // Заглушка на будущее: мок всегда Sepolia.
    void chainId;
    emitChainChanged();
  }

  function __resetMock() {
    state = seedState();
    state.connected = false;
    state.currentAccount = null;
    persist();
    emitEvent('__reset', null);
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

    // mock-only
    __setMockAccount: __setMockAccount,
    __setMockChainId: __setMockChainId,
    __resetMock: __resetMock,

    // сервисная информация
    NETWORK: NETWORK,
    CHAIN_ID: CHAIN_ID,
    isMock: true
  };

  global.FedchBucketService = api;
  global.mockService = api;
})(typeof window !== 'undefined' ? window : globalThis);
