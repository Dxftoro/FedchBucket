// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title FedchBucketDAO
 * @notice DAO учредителей FedchBucket: первичное распределение голосов,
 *         голосования с автоподведением итогов и передача голосов новому учредителю.
 * @dev Спецификация: ARCHITECTURE.md (статус FROZEN), раздел 2.
 */
contract FedchBucketDAO {
    // ---------------------------------------------------------------------
    // Хранение
    // ---------------------------------------------------------------------

    mapping(address => uint256) private _votes; // вес голосов учредителя
    mapping(address => bool) private _isFounder;
    mapping(address => uint256) private _founderIndex; // индекс в массиве + 1; 0 = не учредитель
    address[] private _founders;
    uint256 private _totalVotes; // сумма весов действующих учредителей

    struct Proposal {
        uint256 id;
        address creator;
        string title;
        string[] options;
        uint256 deadline;
        uint256[] voteCounts;
        uint256 totalVotesCast;
        uint256 votersCount;
        bool finalized;
        uint256 winningOptionIndex;
    }

    struct TransferRequest {
        uint256 id;
        address from;
        address to;
        uint256 amount;
        uint256 approvalVotes;
        uint256 approversCount;
        bool executed;
    }

    mapping(uint256 => Proposal) private _proposals;
    mapping(uint256 => mapping(address => bool)) private _hasVoted;
    mapping(uint256 => mapping(address => uint256)) private _votedOption;
    mapping(uint256 => mapping(address => bool)) private _hasApproved;
    mapping(uint256 => TransferRequest) private _transferRequests;
    uint256 private _proposalsCount;
    uint256 private _transferRequestsCount;

    // ---------------------------------------------------------------------
    // События
    // ---------------------------------------------------------------------

    event ProposalCreated(
        uint256 indexed proposalId,
        address indexed creator,
        string title,
        uint256 deadline
    );
    event Voted(
        uint256 indexed proposalId,
        address indexed voter,
        uint256 indexed optionIndex,
        uint256 weight
    );
    event ProposalFinalized(
        uint256 indexed proposalId,
        uint256 winningOptionIndex,
        uint256[] voteCounts
    );
    event TransferRequested(
        uint256 indexed requestId,
        address indexed from,
        address indexed to,
        uint256 amount
    );
    event TransferVoted(
        uint256 indexed requestId,
        address indexed approver,
        uint256 weight,
        uint256 totalApprovalVotes
    );
    event TransferExecuted(
        uint256 indexed requestId,
        address indexed from,
        address indexed to,
        uint256 amount
    );
    event FounderAdded(address indexed founder, uint256 votes);
    event FounderRemoved(address indexed founder);

    // ---------------------------------------------------------------------
    // Модификаторы
    // ---------------------------------------------------------------------

    modifier onlyFounder() {
        require(_isFounder[msg.sender], "FedchBucketDAO: caller is not a founder");
        _;
    }

    // ---------------------------------------------------------------------
    // Конструктор
    // ---------------------------------------------------------------------

    constructor(address[] memory foundersArg, uint256[] memory votesArg) {
        require(foundersArg.length > 0, "FedchBucketDAO: no founders");
        require(foundersArg.length == votesArg.length, "FedchBucketDAO: length mismatch");

        for (uint256 i = 0; i < foundersArg.length; i++) {
            address founder = foundersArg[i];
            uint256 votes = votesArg[i];
            require(founder != address(0), "FedchBucketDAO: zero founder address");
            require(votes > 0, "FedchBucketDAO: zero founder votes");
            require(!_isFounder[founder], "FedchBucketDAO: duplicate founder");

            _isFounder[founder] = true;
            _founderIndex[founder] = _founders.length + 1;
            _founders.push(founder);
            _votes[founder] = votes;
            _totalVotes += votes;

            emit FounderAdded(founder, votes);
        }
    }

    // ---------------------------------------------------------------------
    // Функции записи
    // ---------------------------------------------------------------------

    /**
     * @notice Создаёт голосование с выбором одного варианта из списка.
     * @param title Заголовок голосования.
     * @param options Список вариантов (не менее двух).
     * @param durationSeconds Длительность голосования в секундах.
     * @return proposalId Идентификатор созданного предложения (0-based).
     */
    function createProposal(
        string calldata title,
        string[] calldata options,
        uint256 durationSeconds
    ) external onlyFounder returns (uint256 proposalId) {
        require(options.length >= 2, "FedchBucketDAO: need at least 2 options");
        require(durationSeconds > 0, "FedchBucketDAO: zero duration");

        proposalId = _proposalsCount;
        Proposal storage proposal = _proposals[proposalId];
        proposal.id = proposalId;
        proposal.creator = msg.sender;
        proposal.title = title;
        for (uint256 i = 0; i < options.length; i++) {
            proposal.options.push(options[i]);
        }
        proposal.deadline = block.timestamp + durationSeconds;
        proposal.voteCounts = new uint256[](options.length);
        proposal.winningOptionIndex = type(uint256).max;

        _proposalsCount = proposalId + 1;

        emit ProposalCreated(proposalId, msg.sender, title, proposal.deadline);
    }

    /**
     * @notice Голосует за один вариант. Голосовать может только действующий учредитель.
     */
    function vote(uint256 proposalId, uint256 optionIndex) external onlyFounder {
        require(proposalId < _proposalsCount, "FedchBucketDAO: no such proposal");
        Proposal storage proposal = _proposals[proposalId];
        require(optionIndex < proposal.options.length, "FedchBucketDAO: bad option index");
        require(!_isFinalized(proposal), "FedchBucketDAO: voting closed");
        require(!_hasVoted[proposalId][msg.sender], "FedchBucketDAO: already voted");

        uint256 weight = _votes[msg.sender];
        require(weight > 0, "FedchBucketDAO: no voting power");

        _hasVoted[proposalId][msg.sender] = true;
        _votedOption[proposalId][msg.sender] = optionIndex;
        proposal.voteCounts[optionIndex] += weight;
        proposal.totalVotesCast += weight;
        proposal.votersCount += 1;

        emit Voted(proposalId, msg.sender, optionIndex, weight);

        // Досрочное завершение: проголосовали все действующие учредители.
        if (proposal.votersCount == _founders.length) {
            proposal.finalized = true;
            proposal.winningOptionIndex = _computeWinner(proposal);
            emit ProposalFinalized(proposalId, proposal.winningOptionIndex, proposal.voteCounts);
        }
    }

    /**
     * @notice Ручная фиксация итогов после истечения deadline или при 100% явке.
     * @dev View-функции видят результат и без вызова этой функции.
     */
    function finalizeProposal(uint256 proposalId) external {
        require(proposalId < _proposalsCount, "FedchBucketDAO: no such proposal");
        Proposal storage proposal = _proposals[proposalId];
        require(!proposal.finalized, "FedchBucketDAO: already finalized");
        require(
            block.timestamp >= proposal.deadline || proposal.votersCount == _founders.length,
            "FedchBucketDAO: voting still open"
        );

        proposal.finalized = true;
        proposal.winningOptionIndex = _computeWinner(proposal);

        emit ProposalFinalized(proposalId, proposal.winningOptionIndex, proposal.voteCounts);
    }

    /**
     * @notice Создаёт заявку на передачу части или всех голосов новому учредителю.
     */
    function requestVoteTransfer(
        address to,
        uint256 amount
    ) external onlyFounder returns (uint256 requestId) {
        require(to != address(0), "FedchBucketDAO: zero recipient");
        require(to != msg.sender, "FedchBucketDAO: recipient is sender");
        require(amount > 0, "FedchBucketDAO: zero amount");
        require(amount <= _votes[msg.sender], "FedchBucketDAO: amount exceeds votes");

        requestId = _transferRequestsCount;
        TransferRequest storage request = _transferRequests[requestId];
        request.id = requestId;
        request.from = msg.sender;
        request.to = to;
        request.amount = amount;

        _transferRequestsCount = requestId + 1;

        emit TransferRequested(requestId, msg.sender, to, amount);
    }

    /**
     * @notice Одобряет заявку на передачу голосов. При накоплении строго > 50%
     *         голосов действующих учредителей заявка исполняется автоматически.
     */
    function approveVoteTransfer(uint256 requestId) external onlyFounder {
        require(requestId < _transferRequestsCount, "FedchBucketDAO: no such request");
        TransferRequest storage request = _transferRequests[requestId];
        require(!request.executed, "FedchBucketDAO: already executed");
        require(!_hasApproved[requestId][msg.sender], "FedchBucketDAO: already approved");

        _hasApproved[requestId][msg.sender] = true;
        request.approvalVotes += _votes[msg.sender];
        request.approversCount += 1;

        emit TransferVoted(requestId, msg.sender, _votes[msg.sender], request.approvalVotes);

        // Строго более 50% голосов действующих учредителей.
        if (request.approvalVotes * 2 > _totalVotes) {
            _executeTransfer(request);
        }
    }

    // ---------------------------------------------------------------------
    // Внутренняя логика
    // ---------------------------------------------------------------------

    /**
     * @dev Исполняет заявку: переносит вес голосов, добавляет нового учредителя,
     *      удаляет передавшего 100% голосов. Общая сумма голосов не меняется.
     */
    function _executeTransfer(TransferRequest storage request) private {
        address from = request.from;
        address to = request.to;
        uint256 amount = request.amount;

        require(_votes[from] >= amount, "FedchBucketDAO: insufficient votes");

        _votes[from] -= amount;

        if (_isFounder[to]) {
            _votes[to] += amount;
            emit FounderAdded(to, _votes[to]);
        } else {
            _isFounder[to] = true;
            _founderIndex[to] = _founders.length + 1;
            _founders.push(to);
            _votes[to] = amount;
            emit FounderAdded(to, amount);
        }

        if (_votes[from] == 0) {
            _removeFounder(from);
        }

        request.executed = true;
        emit TransferExecuted(request.id, from, to, amount);
    }

    function _removeFounder(address founder) private {
        uint256 index = _founderIndex[founder];
        require(index != 0, "FedchBucketDAO: not a founder");

        uint256 lastIndex = _founders.length - 1;
        if (index - 1 != lastIndex) {
            address lastFounder = _founders[lastIndex];
            _founders[index - 1] = lastFounder;
            _founderIndex[lastFounder] = index;
        }

        _founders.pop();
        delete _founderIndex[founder];
        delete _isFounder[founder];

        emit FounderRemoved(founder);
    }

    /**
     * @dev Возвращает индекс варианта с максимальным числом голосов (при равенстве — меньший).
     *      При нулевой явке возвращает type(uint256).max (маркер «победителя нет»).
     */
    function _computeWinner(Proposal storage proposal) private view returns (uint256) {
        if (proposal.totalVotesCast == 0) {
            return type(uint256).max;
        }

        uint256 winner = 0;
        for (uint256 i = 1; i < proposal.voteCounts.length; i++) {
            if (proposal.voteCounts[i] > proposal.voteCounts[winner]) {
                winner = i;
            }
        }
        return winner;
    }

    /**
     * @dev Итоги считаются подведёнными, если зафиксированы, либо истёк deadline,
     *      либо проголосовали все действующие учредители.
     */
    function _isFinalized(Proposal storage proposal) private view returns (bool) {
        return
            proposal.finalized ||
            block.timestamp >= proposal.deadline ||
            proposal.votersCount == _founders.length;
    }

    // ---------------------------------------------------------------------
    // Функции чтения
    // ---------------------------------------------------------------------

    function getFounders()
        external
        view
        returns (address[] memory addresses, uint256[] memory votes)
    {
        addresses = new address[](_founders.length);
        votes = new uint256[](_founders.length);
        for (uint256 i = 0; i < _founders.length; i++) {
            addresses[i] = _founders[i];
            votes[i] = _votes[_founders[i]];
        }
    }

    function getFoundersCount() external view returns (uint256) {
        return _founders.length;
    }

    function getTotalVotes() external view returns (uint256) {
        return _totalVotes;
    }

    function getVotes(address account) external view returns (uint256) {
        return _votes[account];
    }

    function isFounder(address account) external view returns (bool) {
        return _isFounder[account];
    }

    function getProposalsCount() external view returns (uint256) {
        return _proposalsCount;
    }

    function getProposal(
        uint256 proposalId
    )
        external
        view
        returns (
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
        )
    {
        require(proposalId < _proposalsCount, "FedchBucketDAO: no such proposal");
        Proposal storage proposal = _proposals[proposalId];

        id = proposal.id;
        creator = proposal.creator;
        title = proposal.title;
        options = proposal.options;
        deadline = proposal.deadline;
        voteCounts = proposal.voteCounts;
        totalVotesCast = proposal.totalVotesCast;
        votersCount = proposal.votersCount;
        finalized = _isFinalized(proposal);
        winningOptionIndex = finalized
            ? (proposal.finalized ? proposal.winningOptionIndex : _computeWinner(proposal))
            : type(uint256).max;
        votingOpen = !finalized && block.timestamp < proposal.deadline;
    }

    function getUserVote(
        uint256 proposalId,
        address voter
    ) external view returns (bool hasVoted, uint256 optionIndex) {
        hasVoted = _hasVoted[proposalId][voter];
        optionIndex = hasVoted ? _votedOption[proposalId][voter] : type(uint256).max;
    }

    function getTransferRequestsCount() external view returns (uint256) {
        return _transferRequestsCount;
    }

    function getTransferRequest(
        uint256 requestId
    )
        external
        view
        returns (
            uint256 id,
            address from,
            address to,
            uint256 amount,
            uint256 approvalVotes,
            uint256 approversCount,
            bool executed,
            uint256 requiredVotes
        )
    {
        require(requestId < _transferRequestsCount, "FedchBucketDAO: no such request");
        TransferRequest storage request = _transferRequests[requestId];

        id = request.id;
        from = request.from;
        to = request.to;
        amount = request.amount;
        approvalVotes = request.approvalVotes;
        approversCount = request.approversCount;
        executed = request.executed;
        requiredVotes = _totalVotes / 2 + 1;
    }

    function hasApprovedTransfer(
        uint256 requestId,
        address approver
    ) external view returns (bool) {
        return _hasApproved[requestId][approver];
    }
}
