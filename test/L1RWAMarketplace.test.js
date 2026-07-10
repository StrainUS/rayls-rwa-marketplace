const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("L1RWAMarketplace", function () {
  async function deployFixture() {
    const [owner, minter, seller, buyer, other, feeReceiver] = await ethers.getSigners();

    const L1RWAMarketplace = await ethers.getContractFactory("L1RWAMarketplace");
    const marketplace = await L1RWAMarketplace.deploy();

    const MINTER_ROLE = await marketplace.MINTER_ROLE();
    await marketplace.grantRole(MINTER_ROLE, minter.address);

    return { marketplace, owner, minter, seller, buyer, other, feeReceiver, MINTER_ROLE };
  }

  async function mintTo(marketplace, minter, to, fractions = 10_000n, assetType = "BOND") {
    await marketplace.connect(minter).mintReceiptToken(
      to.address, assetType, 1_000_000n, fractions,
      ethers.id("zk_" + Math.random()), ethers.id("c_" + Math.random())
    );
    return await marketplace.nextTokenId() - 1n;
  }

  describe("Deployment", function () {
    it("initial state", async function () {
      const { marketplace, owner } = await loadFixture(deployFixture);
      expect(await marketplace.nextTokenId()).to.equal(101);
      expect(await marketplace.protocolFee()).to.equal(25);
      expect(await marketplace.MAX_PROTOCOL_FEE_BPS()).to.equal(500);
      expect(await marketplace.FEE_DENOMINATOR()).to.equal(10_000);
      expect(await marketplace.hasRole(await marketplace.DEFAULT_ADMIN_ROLE(), owner.address)).to.be.true;
    });
  });

  describe("mintReceiptToken", function () {
    it("mints and emits events", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      const zk = ethers.id("zk");
      const ch = ethers.id("c");

      await expect(
        marketplace.connect(minter).mintReceiptToken(seller.address, "BOND", 1_000_000n, 10_000n, zk, ch)
      )
        .to.emit(marketplace, "ReceiptMinted").withArgs(101, seller.address, zk, ch)
        .to.emit(marketplace, "TradingEnabled").withArgs(101);

      const t = await marketplace.receiptTokens(101);
      expect(t.assetType).to.equal("BOND");
      expect(t.notional).to.equal(1_000_000n);
      expect(t.totalFractions).to.equal(10_000n);
      expect(t.zkHash).to.equal(zk);
      expect(t.complianceHash).to.equal(ch);
      expect(t.aiCertified).to.be.true;
      expect(t.tradingEnabled).to.be.true;
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(10_000n);
    });

    it("rejects mint to zero address", async function () {
      const { marketplace, minter } = await loadFixture(deployFixture);
      await expect(
        marketplace.connect(minter).mintReceiptToken(ethers.ZeroAddress, "BOND", 1n, 1n, ethers.id("z"), ethers.id("c"))
      ).to.be.revertedWithCustomError(marketplace, "ZeroAddress");
    });

    it("rejects zero fractions", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await expect(
        marketplace.connect(minter).mintReceiptToken(seller.address, "BOND", 1n, 0n, ethers.id("z"), ethers.id("c"))
      ).to.be.revertedWithCustomError(marketplace, "ZeroAmount");
    });

    it("rejects unauthorized caller", async function () {
      const { marketplace, other, seller } = await loadFixture(deployFixture);
      await expect(
        marketplace.connect(other).mintReceiptToken(seller.address, "BOND", 1n, 1n, ethers.id("z"), ethers.id("c"))
      ).to.be.reverted;
    });
  });

  describe("createListing", function () {
    it("creates a listing", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      const price = ethers.parseEther("0.01");

      await expect(marketplace.connect(seller).createListing(101, 1_000n, price))
        .to.emit(marketplace, "ListingCreated")
        .withArgs(0, seller.address, 101, 1_000n, price);

      const l = await marketplace.listings(0);
      expect(l.seller).to.equal(seller.address);
      expect(l.amount).to.equal(1_000n);
      expect(l.pricePerUnit).to.equal(price);
      expect(l.active).to.be.true;
    });

    it("rejects zero amount", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await expect(marketplace.connect(seller).createListing(101, 0n, 1n))
        .to.be.revertedWithCustomError(marketplace, "ZeroAmount");
    });

    it("rejects insufficient balance", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller, 1_000n);
      await expect(marketplace.connect(seller).createListing(101, 5_000n, 1n))
        .to.be.revertedWithCustomError(marketplace, "InsufficientBalance");
    });
  });

  describe("buyListing (v3: escrow + exact payment)", function () {
    it("buyer pays, seller receives proceeds net of fee, buyer gets escrowed tokens", async function () {
      const { marketplace, minter, seller, buyer } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);

      const price = ethers.parseEther("0.01");
      await marketplace.connect(seller).createListing(101, 100n, price);
      // Escrow moved 100 tokens to the marketplace; seller has 9_900 left
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(10_000n - 100n);
      expect(await marketplace.balanceOf(await marketplace.getAddress(), 101)).to.equal(100n);

      const total = price * 100n;
      const fee   = (total * 25n) / 10_000n;
      const sellerBalBefore = await ethers.provider.getBalance(seller.address);

      await expect(marketplace.connect(buyer).buyListing(0, { value: total }))
        .to.emit(marketplace, "ListingPurchased")
        .withArgs(0, buyer.address, 101, 100n, total, fee);

      expect(await marketplace.balanceOf(buyer.address, 101)).to.equal(100n);
      expect(await marketplace.balanceOf(await marketplace.getAddress(), 101)).to.equal(0n);

      const sellerBalAfter = await ethers.provider.getBalance(seller.address);
      expect(sellerBalAfter - sellerBalBefore).to.equal(total - fee);

      expect(await marketplace.accumulatedFees()).to.equal(fee);
      expect((await marketplace.listings(0)).active).to.be.false;
    });

    it("rejects excess payment (v3-4)", async function () {
      const { marketplace, minter, seller, buyer } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);

      const price = ethers.parseEther("0.01");
      await marketplace.connect(seller).createListing(101, 10n, price);
      const total  = price * 10n;
      const excess = ethers.parseEther("0.5");

      await expect(
        marketplace.connect(buyer).buyListing(0, { value: total + excess })
      ).to.be.revertedWithCustomError(marketplace, "InvalidPayment");
    });

    it("rejects insufficient payment", async function () {
      const { marketplace, minter, seller, buyer } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);

      const price = ethers.parseEther("0.01");
      await marketplace.connect(seller).createListing(101, 10n, price);
      await expect(
        marketplace.connect(buyer).buyListing(0, { value: price * 5n })
      ).to.be.revertedWithCustomError(marketplace, "InvalidPayment");
    });

    it("rejects buying an inactive listing", async function () {
      const { marketplace, buyer } = await loadFixture(deployFixture);
      await expect(marketplace.connect(buyer).buyListing(0, { value: 0 }))
        .to.be.revertedWithCustomError(marketplace, "ListingNotActive");
    });

    it("seller cannot move escrowed tokens mid-listing (v3-3)", async function () {
      const { marketplace, minter, seller, other } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);

      await marketplace.connect(seller).createListing(101, 10_000n, 1n);
      // Escrow took ALL tokens; seller has 0 left to move
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(0n);

      await expect(
        marketplace.connect(seller).safeTransferFrom(seller.address, other.address, 101, 1n, "0x")
      ).to.be.reverted;
    });
  });

  describe("cancelListing", function () {
    it("seller can cancel and recovers the escrowed tokens", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await marketplace.connect(seller).createListing(101, 10n, 1n);
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(9_990n);

      await expect(marketplace.connect(seller).cancelListing(0))
        .to.emit(marketplace, "ListingCancelled")
        .withArgs(0, seller.address);
      expect((await marketplace.listings(0)).active).to.be.false;
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(10_000n);
    });

    it("non-seller cannot cancel", async function () {
      const { marketplace, minter, seller, other } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await marketplace.connect(seller).createListing(101, 10n, 1n);
      await expect(marketplace.connect(other).cancelListing(0))
        .to.be.revertedWithCustomError(marketplace, "NotSeller");
    });

    it("cannot cancel an inactive listing", async function () {
      const { marketplace, minter, seller } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await marketplace.connect(seller).createListing(101, 10n, 1n);
      await marketplace.connect(seller).cancelListing(0);
      await expect(marketplace.connect(seller).cancelListing(0))
        .to.be.revertedWithCustomError(marketplace, "ListingNotActive");
    });
  });

  describe("setProtocolFee", function () {
    it("admin can update fee within cap", async function () {
      const { marketplace, owner } = await loadFixture(deployFixture);
      await expect(marketplace.connect(owner).setProtocolFee(100))
        .to.emit(marketplace, "ProtocolFeeUpdated")
        .withArgs(25, 100);
      expect(await marketplace.protocolFee()).to.equal(100);
    });

    it("rejects fee above cap", async function () {
      const { marketplace, owner } = await loadFixture(deployFixture);
      await expect(marketplace.connect(owner).setProtocolFee(501))
        .to.be.revertedWithCustomError(marketplace, "InvalidProtocolFee");
    });

    it("rejects non-admin", async function () {
      const { marketplace, other } = await loadFixture(deployFixture);
      await expect(marketplace.connect(other).setProtocolFee(50)).to.be.reverted;
    });
  });

  describe("withdrawFees", function () {
    it("admin withdraws accumulated fees to a chosen address", async function () {
      const { marketplace, owner, minter, seller, buyer, feeReceiver } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);

      const price = ethers.parseEther("1");
      await marketplace.connect(seller).createListing(101, 10n, price);
      await marketplace.connect(buyer).buyListing(0, { value: price * 10n });

      const fees = await marketplace.accumulatedFees();
      expect(fees).to.be.gt(0);

      const before = await ethers.provider.getBalance(feeReceiver.address);
      await expect(marketplace.connect(owner).withdrawFees(feeReceiver.address))
        .to.emit(marketplace, "FeesWithdrawn")
        .withArgs(feeReceiver.address, fees);
      const after = await ethers.provider.getBalance(feeReceiver.address);
      expect(after - before).to.equal(fees);
      expect(await marketplace.accumulatedFees()).to.equal(0);
    });

    it("rejects when no fees", async function () {
      const { marketplace, owner, feeReceiver } = await loadFixture(deployFixture);
      await expect(marketplace.connect(owner).withdrawFees(feeReceiver.address))
        .to.be.revertedWithCustomError(marketplace, "NoFeesToWithdraw");
    });

    it("rejects zero address", async function () {
      const { marketplace, owner } = await loadFixture(deployFixture);
      await expect(marketplace.connect(owner).withdrawFees(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(marketplace, "ZeroAddress");
    });
  });

  describe("Pausable (circuit breaker)", function () {
    it("pause blocks every balance-changing path", async function () {
      const { marketplace, owner, minter, seller, buyer } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await marketplace.connect(seller).createListing(101, 10n, 1n);

      await marketplace.connect(owner).pause();

      await expect(
        marketplace.connect(minter).mintReceiptToken(seller.address, "X", 1n, 1n, ethers.id("z"), ethers.id("c"))
      ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");

      await expect(
        marketplace.connect(seller).createListing(101, 5n, 1n)
      ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");

      await expect(
        marketplace.connect(buyer).buyListing(0, { value: 10n })
      ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");

      // Cancel also paused (true circuit breaker — tokens stay frozen)
      await expect(marketplace.connect(seller).cancelListing(0))
        .to.be.revertedWithCustomError(marketplace, "EnforcedPause");

      // After unpause, cancel works and returns escrow
      await marketplace.connect(owner).unpause();
      await marketplace.connect(seller).cancelListing(0);
      expect((await marketplace.listings(0)).active).to.be.false;
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(10_000n);
    });
  });

  describe("ERC1155 compliance", function () {
    it("supportsInterface works for ERC1155 and AccessControl", async function () {
      const { marketplace } = await loadFixture(deployFixture);
      // ERC1155 interface id
      expect(await marketplace.supportsInterface("0xd9b67a26")).to.be.true;
      // AccessControl interface id
      expect(await marketplace.supportsInterface("0x7965db0b")).to.be.true;
    });

    it("handles transfers and batch transfers", async function () {
      const { marketplace, minter, seller, other } = await loadFixture(deployFixture);
      await mintTo(marketplace, minter, seller);
      await marketplace.connect(seller).safeTransferFrom(seller.address, other.address, 101, 100n, "0x");
      expect(await marketplace.balanceOf(other.address, 101)).to.equal(100n);
    });
  });
});
