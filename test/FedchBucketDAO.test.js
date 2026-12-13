const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const MAX_UINT = ethers.MaxUint256;
const DURATION = 3600;

async function deployDAO(founders, votes) {
  const DAO = await ethers.getContractFactory("FedchBucketDAO");
  const dao = await DAO.deploy(founders, votes);
  await dao.waitForDeployment();
  return dao;
}

async function deployDefault() {
  const [owner, alice, bob, carol, dave, eve, stranger] = await ethers.getSigners();
  const dao = await deployDAO(
    [alice.address, bob.address, carol.address],
    [40, 35, 25]
  );
  return { dao, owner, alice, bob, carol, dave, eve, stranger };
}

describe("FedchBucketDAO", function () {
  describe("Первичное распределение голосов (конструктор)", function () {
    it("сохраняет учредителей и веса, считает сумму голосов", async function () {
      const { dao, alice, bob, carol } = await deployDefault();

      const [addresses, votes] = await dao.getFounders();
      expect(addresses).to.deep.equal([alice.address, bob.address, carol.address]);
      expect(votes.map((v) => Number(v))).to.deep.equal([40, 35, 25]);

      expect(await dao.getFoundersCount()).to.equal(3n);
      expect(await dao.getTotalVotes()).to.equal(100n);
      expect(await dao.isFounder(alice.address)).to.equal(true);
      expect(await dao.getVotes(bob.address)).to.equal(35n);
    });

    it("отклоняет пустой список, несовпадение длин, нулевой адрес, нулевой вес и дубли", async function () {
      const { alice, bob } = await deployDefault();
      const DAO = await ethers.getContractFactory("FedchBucketDAO");

      await expect(DAO.deploy([], [])).to.be.revertedWith("FedchBucketDAO: no founders");
      await expect(
        DAO.deploy([alice.address, bob.address], [10])
      ).to.be.revertedWith("FedchBucketDAO: length mismatch");
      await expect(
        DAO.deploy([ethers.ZeroAddress], [10])
      ).to.be.revertedWith("FedchBucketDAO: zero founder address");
      await expect(
        DAO.deploy([alice.address], [0])
      ).to.be.revertedWith("FedchBucketDAO: zero founder votes");
      await expect(
        DAO.deploy([alice.address, alice.address], [10, 20])
      ).to.be.revertedWith("FedchBucketDAO: duplicate founder");
    });
  });

  describe("Голосования", function () {
    it("создаёт предложение с абсолютным дедлайном и вариантами", async function () {
      const { dao, alice } = await deployDefault();
      const now = await time.latest();

      await expect(
        dao.connect(alice).createProposal("Выбрать название", ["A", "B", "C"], DURATION)
      )
        .to.emit(dao, "ProposalCreated")
        .withArgs(0n, alice.address, "Выбрать название", (v) => v > BigInt(now));

      expect(await dao.getProposalsCount()).to.equal(1n);

      const proposal = await dao.getProposal(0);
      expect(proposal.title).to.equal("Выбрать название");
      expect(proposal.options).to.deep.equal(["A", "B", "C"]);
      expect(proposal.deadline).to.be.greaterThan(BigInt(now));
      expect(proposal.votingOpen).to.equal(true);
      expect(proposal.finalized).to.equal(false);
      expect(proposal.winningOptionIndex).to.equal(MAX_UINT);
    });

    it("запрещает создание не-учредителю, с <2 вариантами и нулевой длительностью", async function () {
      const { dao, alice, stranger } = await deployDefault();

      await expect(
        dao.connect(stranger).createProposal("X", ["A", "B"], DURATION)
      ).to.be.revertedWith("FedchBucketDAO: caller is not a founder");
      await expect(
        dao.connect(alice).createProposal("X", ["A"], DURATION)
      ).to.be.revertedWith("FedchBucketDAO: need at least 2 options");
      await expect(
        dao.connect(alice).createProposal("X", ["A", "B"], 0)
      ).to.be.revertedWith("FedchBucketDAO: zero duration");
    });

    it("учитывает вес голоса и запрещает повторное голосование", async function () {
      const { dao, alice, bob, stranger } = await deployDefault();
      await dao.connect(alice).createProposal("P", ["A", "B"], DURATION);

      await expect(dao.connect(alice).vote(0, 0))
        .to.emit(dao, "Voted")
        .withArgs(0n, alice.address, 0n, 40n);

      const after = await dao.getProposal(0);
      expect(after.voteCounts.map((v) => Number(v))).to.deep.equal([40, 0]);
      expect(after.totalVotesCast).to.equal(40n);
      expect(after.votersCount).to.equal(1n);
      expect(after.finalized).to.equal(false);

      const userVote = await dao.getUserVote(0, alice.address);
      expect(userVote.hasVoted).to.equal(true);
      expect(userVote.optionIndex).to.equal(0n);

      await expect(dao.connect(alice).vote(0, 1)).to.be.revertedWith(
        "FedchBucketDAO: already voted"
      );
      await expect(dao.connect(bob).vote(0, 5)).to.be.revertedWith(
        "FedchBucketDAO: bad option index"
      );
      await expect(dao.connect(stranger).vote(0, 0)).to.be.revertedWith(
        "FedchBucketDAO: caller is not a founder"
      );
    });

    it("завершает голосование при 100% явке и определяет победителя", async function () {
      const { dao, alice, bob, carol } = await deployDefault();
      await dao.connect(alice).createProposal("P", ["A", "B", "C"], DURATION);

      await dao.connect(alice).vote(0, 1);
      await dao.connect(bob).vote(0, 1);
      await expect(dao.connect(carol).vote(0, 2))
        .to.emit(dao, "ProposalFinalized")
        .withArgs(0n, 1n, [0n, 75n, 25n]);

      const proposal = await dao.getProposal(0);
      expect(proposal.finalized).to.equal(true);
      expect(proposal.votingOpen).to.equal(false);
      expect(proposal.winningOptionIndex).to.equal(1n);
      expect(proposal.totalVotesCast).to.equal(100n);

      await expect(dao.finalizeProposal(0)).to.be.revertedWith(
        "FedchBucketDAO: already finalized"
      );
    });

    it("завершает голосование по времени и позволяет зафиксировать итоги вручную", async function () {
      const { dao, alice, bob } = await deployDefault();
      await dao.connect(alice).createProposal("P", ["A", "B"], DURATION);
      await dao.connect(alice).vote(0, 0);

      // До дедлайна view-слой ещё не финализирован.
      expect((await dao.getProposal(0)).finalized).to.equal(false);

      await time.increase(DURATION + 1);

      // Итоги видны без транзакции финализации.
      const afterDeadline = await dao.getProposal(0);
      expect(afterDeadline.finalized).to.equal(true);
      expect(afterDeadline.votingOpen).to.equal(false);
      expect(afterDeadline.winningOptionIndex).to.equal(0n);

      await expect(dao.connect(bob).vote(0, 1)).to.be.revertedWith(
        "FedchBucketDAO: voting closed"
      );

      await expect(dao.connect(bob).finalizeProposal(0))
        .to.emit(dao, "ProposalFinalized")
        .withArgs(0n, 0n, [40n, 0n]);

      expect((await dao.getProposal(0)).finalized).to.equal(true);
      await expect(dao.finalizeProposal(0)).to.be.revertedWith(
        "FedchBucketDAO: already finalized"
      );
    });

    it("при равенстве голосов побеждает вариант с меньшим индексом", async function () {
      const [, alice, bob] = await ethers.getSigners();
      const dao = await deployDAO([alice.address, bob.address], [50, 50]);
      await dao.connect(alice).createProposal("P", ["A", "B"], DURATION);

      await dao.connect(alice).vote(0, 1);
      await dao.connect(bob).vote(0, 0);

      const proposal = await dao.getProposal(0);
      expect(proposal.finalized).to.equal(true);
      expect(proposal.winningOptionIndex).to.equal(0n);
    });

    it("при нулевой явке победителя нет (winningOptionIndex = type(uint256).max)", async function () {
      const { dao, alice } = await deployDefault();
      await dao.connect(alice).createProposal("P", ["A", "B"], DURATION);
      await time.increase(DURATION + 1);

      const proposal = await dao.getProposal(0);
      expect(proposal.finalized).to.equal(true);
      expect(proposal.totalVotesCast).to.equal(0n);
      expect(proposal.winningOptionIndex).to.equal(MAX_UINT);
    });
  });

  describe("Передача голосов новому учредителю", function () {
    it("создаёт заявку и корректно считает requiredVotes", async function () {
      const { dao, alice, eve } = await deployDefault();

      await expect(dao.connect(alice).requestVoteTransfer(eve.address, 40))
        .to.emit(dao, "TransferRequested")
        .withArgs(0n, alice.address, eve.address, 40n);

      expect(await dao.getTransferRequestsCount()).to.equal(1n);
      const request = await dao.getTransferRequest(0);
      expect(request.from).to.equal(alice.address);
      expect(request.to).to.equal(eve.address);
      expect(request.amount).to.equal(40n);
      expect(request.approvalVotes).to.equal(0n);
      expect(request.approversCount).to.equal(0n);
      expect(request.executed).to.equal(false);
      expect(request.requiredVotes).to.equal(51n); // 100 / 2 + 1
    });

    it("валидирует заявку", async function () {
      const { dao, alice, eve, stranger } = await deployDefault();

      await expect(
        dao.connect(stranger).requestVoteTransfer(eve.address, 1)
      ).to.be.revertedWith("FedchBucketDAO: caller is not a founder");
      await expect(
        dao.connect(alice).requestVoteTransfer(ethers.ZeroAddress, 1)
      ).to.be.revertedWith("FedchBucketDAO: zero recipient");
      await expect(
        dao.connect(alice).requestVoteTransfer(alice.address, 1)
      ).to.be.revertedWith("FedchBucketDAO: recipient is sender");
      await expect(
        dao.connect(alice).requestVoteTransfer(eve.address, 0)
      ).to.be.revertedWith("FedchBucketDAO: zero amount");
      await expect(
        dao.connect(alice).requestVoteTransfer(eve.address, 41)
      ).to.be.revertedWith("FedchBucketDAO: amount exceeds votes");
    });

    it("не исполняет заявку при <= 50% и исполняет при строго > 50%", async function () {
      const { dao, alice, bob, eve } = await deployDefault();
      await dao.connect(alice).requestVoteTransfer(eve.address, 40);

      // 40 голосов из 100 — ровно 40%, порог не достигнут.
      await dao.connect(alice).approveVoteTransfer(0);
      let request = await dao.getTransferRequest(0);
      expect(request.approvalVotes).to.equal(40n);
      expect(request.approversCount).to.equal(1n);
      expect(request.executed).to.equal(false);
      expect(await dao.isFounder(eve.address)).to.equal(false);

      await expect(dao.connect(alice).approveVoteTransfer(0)).to.be.revertedWith(
        "FedchBucketDAO: already approved"
      );

      // 40 + 35 = 75 > 50 — исполнение.
      await expect(dao.connect(bob).approveVoteTransfer(0))
        .to.emit(dao, "TransferExecuted")
        .withArgs(0n, alice.address, eve.address, 40n);

      request = await dao.getTransferRequest(0);
      expect(request.executed).to.equal(true);
      expect(await dao.isFounder(eve.address)).to.equal(true);
      expect(await dao.getVotes(eve.address)).to.equal(40n);
      expect(await dao.getVotes(alice.address)).to.equal(0n);
      expect(await dao.getTotalVotes()).to.equal(100n);

      await expect(dao.connect(bob).approveVoteTransfer(0)).to.be.revertedWith(
        "FedchBucketDAO: already executed"
      );
    });

    it("исполняет передачу только при строго более 50% (ровно 50% недостаточно)", async function () {
      const [, alice, bob, eve] = await ethers.getSigners();
      const dao = await deployDAO([alice.address, bob.address], [50, 50]);
      await dao.connect(alice).requestVoteTransfer(eve.address, 50);

      await dao.connect(alice).approveVoteTransfer(0);
      let request = await dao.getTransferRequest(0);
      expect(request.approvalVotes).to.equal(50n);
      expect(request.executed).to.equal(false);

      await dao.connect(bob).approveVoteTransfer(0);
      request = await dao.getTransferRequest(0);
      expect(request.executed).to.equal(true);
      expect(await dao.isFounder(eve.address)).to.equal(true);
    });

    it("удаляет учредителя, передавшего 100% голосов, и лишает его права голоса", async function () {
      const { dao, alice, bob, eve } = await deployDefault();
      await dao.connect(alice).requestVoteTransfer(eve.address, 40);
      await dao.connect(alice).approveVoteTransfer(0);
      await dao.connect(bob).approveVoteTransfer(0);

      expect(await dao.getFoundersCount()).to.equal(3n); // bob, carol, eve
      expect(await dao.isFounder(alice.address)).to.equal(false);

      const [addresses] = await dao.getFounders();
      expect(addresses).to.not.include(alice.address);
      expect(addresses).to.include(eve.address);

      await dao.connect(bob).createProposal("P", ["A", "B"], DURATION);
      await expect(dao.connect(alice).vote(0, 0)).to.be.revertedWith(
        "FedchBucketDAO: caller is not a founder"
      );
    });

    it("добавляет голоса существующему учредителю без изменения totalVotes", async function () {
      const { dao, alice, bob, carol } = await deployDefault();
      await dao.connect(alice).requestVoteTransfer(bob.address, 20);
      await dao.connect(alice).approveVoteTransfer(0);
      await dao.connect(carol).approveVoteTransfer(0); // 40 + 25 = 65 > 50

      const request = await dao.getTransferRequest(0);
      expect(request.executed).to.equal(true);
      expect(await dao.getVotes(bob.address)).to.equal(55n);
      expect(await dao.getVotes(alice.address)).to.equal(20n);
      expect(await dao.getTotalVotes()).to.equal(100n);
      expect(await dao.getFoundersCount()).to.equal(3n);
      expect(await dao.isFounder(bob.address)).to.equal(true);
    });

    it("не исполняет заявку, если у инициатора не хватает голосов на момент исполнения", async function () {
      const { dao, alice, bob, dave, eve } = await deployDefault();

      // Заявка 1: 40 голосов Алисы -> Еве.
      await dao.connect(alice).requestVoteTransfer(eve.address, 40);
      // Заявка 2: 20 голосов Алисы -> Дейву.
      await dao.connect(alice).requestVoteTransfer(dave.address, 20);

      // Исполняем заявку 2 (40 + 35 = 75 > 50): у Алисы остаётся 20.
      await dao.connect(alice).approveVoteTransfer(1);
      await dao.connect(bob).approveVoteTransfer(1);
      expect((await dao.getTransferRequest(1)).executed).to.equal(true);
      expect(await dao.getVotes(alice.address)).to.equal(20n);

      // Заявка 1: 20 (Алиса) + 35 (Боб) = 55 > 50, но у Алисы уже нет 40 голосов.
      await dao.connect(alice).approveVoteTransfer(0);
      await expect(dao.connect(bob).approveVoteTransfer(0)).to.be.revertedWith(
        "FedchBucketDAO: insufficient votes"
      );
    });
  });
});
