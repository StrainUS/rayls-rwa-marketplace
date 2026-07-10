// Audit v3 Proof-of-Concept tests.
// Each `it(...)` in this file demonstrates a distinct vulnerability
// identified during the second-pass audit. These tests are EXPECTED TO FAIL
// against the code at the tip of `main` (v2); they turn green once the
// corresponding fix in `fix/audit-v3` is applied.

const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("Audit v3 — PoC", function () {
  // ---------------------------------------------------------------
  // Shared fixture: full stack with roles wired up.
  // ---------------------------------------------------------------
  async function deployFullStack() {
    const [owner, issuer, auditor, relayer, recipient, attacker, buyer, seller] =
      await ethers.getSigners();

    const PrivacyNodeRWA   = await ethers.getContractFactory("PrivacyNodeRWA");
    const privacyNode      = await PrivacyNodeRWA.deploy();

    const L1RWAMarketplace = await ethers.getContractFactory("L1RWAMarketplace");
    const marketplace      = await L1RWAMarketplace.deploy();

    const RWABridge = await ethers.getContractFactory("RWABridge");
    const bridge    = await RWABridge.deploy(
      await privacyNode.getAddress(),
      await marketplace.getAddress()
    );

    await privacyNode.grantRole(await privacyNode.ISSUER_ROLE(),  issuer.address);
    await privacyNode.grantRole(await privacyNode.AUDITOR_ROLE(), auditor.address);
    await privacyNode.grantRole(await privacyNode.BRIDGE_ROLE(),  await bridge.getAddress());
    await marketplace.grantRole(await marketplace.MINTER_ROLE(),  await bridge.getAddress());
    await bridge.grantRole(await bridge.RELAYER_ROLE(),           relayer.address);

    return { privacyNode, marketplace, bridge,
             owner, issuer, auditor, relayer, recipient, attacker, buyer, seller };
  }

  async function postBoundCommitment({ privacyNode, auditor, bridge,
                                        assetId, assetType, notional, fractions,
                                        complianceHash, recipient }) {
    // NOTE: the v3 fix adds `recipient` to the binding; for PoC tests
    // demonstrating v2 failures we compute the hash WITHOUT recipient (to
    // match current v2 behaviour). Once the fix lands, the helper will be
    // updated to include `recipient`.
    const args = recipient === undefined
      ? [assetId, assetType, notional, fractions, complianceHash]
      : [assetId, assetType, notional, fractions, complianceHash, recipient];
    const paramsHash = await bridge.computeParamsHash(...args);
    const commitment = ethers.keccak256(
      ethers.solidityPacked(["string", "uint256", "bytes32"], ["bound-v3", assetId, paramsHash])
    );
    await privacyNode.connect(auditor).postCommitment(commitment, assetId, paramsHash);
    return commitment;
  }

  // ---------------------------------------------------------------
  // V3-1 — Relayer can redirect tokens to an arbitrary recipient.
  //        Expected after fix: revert (recipient is now bound).
  // ---------------------------------------------------------------
  describe("V3-1: commitment does not bind the recipient (token misdirection)", function () {
    it("after fix: bridging to a recipient NOT bound by the auditor reverts", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient, attacker } =
        await loadFixture(deployFullStack);

      await privacyNode.connect(issuer).createAsset(ethers.id("asset"), 2);

      const p = { assetType: "BOND", notional: 1_000_000n, fractions: 1_000n,
                  complianceHash: ethers.id("c") };

      // Auditor signs for legitimate `recipient`
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      // Relayer attempts to redirect to attacker — must revert on mismatch
      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions,
          p.complianceHash, attacker.address
        )
      ).to.be.revertedWithCustomError(bridge, "CommitmentParamsMismatch");
    });

    it("after fix: legitimate recipient succeeds", async function () {
      const { privacyNode, marketplace, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFullStack);

      await privacyNode.connect(issuer).createAsset(ethers.id("asset"), 2);
      const p = { assetType: "BOND", notional: 1_000_000n, fractions: 1_000n,
                  complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await bridge.connect(relayer).bridgeAsset(
        1, commitment, p.assetType, p.notional, p.fractions,
        p.complianceHash, recipient.address
      );

      expect(await marketplace.balanceOf(recipient.address, 101)).to.equal(p.fractions);
    });
  });

  // ---------------------------------------------------------------
  // V3-2 — Pause must also halt direct ERC1155 transfers.
  // ---------------------------------------------------------------
  describe("V3-2: Pausable must block direct ERC1155 transfers", function () {
    it("after fix: safeTransferFrom is rejected while paused", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 100n, ethers.id("z"), ethers.id("c")
      );

      await marketplace.connect(owner).pause();

      await expect(
        marketplace.connect(seller).safeTransferFrom(
          seller.address, buyer.address, 101, 50n, "0x"
        )
      ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");
    });

    it("after fix: safeBatchTransferFrom is rejected while paused", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "A", 1n, 100n, ethers.id("z"), ethers.id("c")
      );
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "B", 1n, 100n, ethers.id("z2"), ethers.id("c2")
      );

      await marketplace.connect(owner).pause();

      await expect(
        marketplace.connect(seller).safeBatchTransferFrom(
          seller.address, buyer.address, [101, 102], [10n, 10n], "0x"
        )
      ).to.be.revertedWithCustomError(marketplace, "EnforcedPause");
    });

    it("after fix: transfers resume after unpause", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 100n, ethers.id("z"), ethers.id("c")
      );
      await marketplace.connect(owner).pause();
      await marketplace.connect(owner).unpause();

      await marketplace.connect(seller).safeTransferFrom(
        seller.address, buyer.address, 101, 50n, "0x"
      );
      expect(await marketplace.balanceOf(buyer.address, 101)).to.equal(50n);
    });
  });

  // ---------------------------------------------------------------
  // V3-3 — Phantom liquidity: sellers must not over-commit inventory.
  // ---------------------------------------------------------------
  describe("V3-3: createListing must escrow tokens (no phantom liquidity)", function () {
    it("after fix: creating a second listing that exceeds remaining balance reverts", async function () {
      const { marketplace, owner, seller } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 1_000n, ethers.id("z"), ethers.id("c")
      );

      // First listing locks 800 of the 1_000 tokens
      await marketplace.connect(seller).createListing(101, 800n, 1n);

      // Second listing for 500 should revert — only 200 remain unlocked
      await expect(
        marketplace.connect(seller).createListing(101, 500n, 1n)
      ).to.be.revertedWithCustomError(marketplace, "InsufficientBalance");
    });

    it("after fix: seller cannot transfer out tokens that are locked in a listing", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 1_000n, ethers.id("z"), ethers.id("c")
      );

      await marketplace.connect(seller).createListing(101, 1_000n, 1n);

      // All tokens are escrowed; seller has 0 free balance to transfer
      await expect(
        marketplace.connect(seller).safeTransferFrom(
          seller.address, buyer.address, 101, 1n, "0x"
        )
      ).to.be.reverted;
    });

    it("after fix: cancelListing returns escrowed tokens to seller", async function () {
      const { marketplace, owner, seller } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 1_000n, ethers.id("z"), ethers.id("c")
      );

      await marketplace.connect(seller).createListing(101, 700n, 1n);
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(300n);

      await marketplace.connect(seller).cancelListing(0);
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(1_000n);
    });

    it("after fix: buyListing delivers tokens from escrow (seller approval no longer needed)", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 1_000n, ethers.id("z"), ethers.id("c")
      );

      const price = ethers.parseEther("0.001");
      await marketplace.connect(seller).createListing(101, 100n, price);
      // NOTE: seller did NOT call setApprovalForAll — escrow removes that need

      await marketplace.connect(buyer).buyListing(0, { value: price * 100n });

      expect(await marketplace.balanceOf(buyer.address, 101)).to.equal(100n);
      expect(await marketplace.balanceOf(seller.address, 101)).to.equal(900n);
    });
  });

  // ---------------------------------------------------------------
  // V3-4 — buyListing must accept exact payment only (no push-refund).
  // ---------------------------------------------------------------
  describe("V3-4: buyListing requires exact payment (no push refund)", function () {
    it("after fix: excess payment reverts with InvalidPayment", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 100n, ethers.id("z"), ethers.id("c")
      );

      const price = ethers.parseEther("0.01");
      await marketplace.connect(seller).createListing(101, 10n, price);
      const total = price * 10n;

      await expect(
        marketplace.connect(buyer).buyListing(0, { value: total + 1n })
      ).to.be.revertedWithCustomError(marketplace, "InvalidPayment");
    });

    it("after fix: exact payment succeeds", async function () {
      const { marketplace, owner, seller, buyer } = await loadFixture(deployFullStack);

      await marketplace.grantRole(await marketplace.MINTER_ROLE(), owner.address);
      await marketplace.connect(owner).mintReceiptToken(
        seller.address, "BOND", 1n, 100n, ethers.id("z"), ethers.id("c")
      );

      const price = ethers.parseEther("0.01");
      await marketplace.connect(seller).createListing(101, 10n, price);
      const total = price * 10n;

      await expect(marketplace.connect(buyer).buyListing(0, { value: total }))
        .to.emit(marketplace, "ListingPurchased");
    });
  });

  // ---------------------------------------------------------------
  // V3-5 — postCommitment must reject already-bridged assets.
  // ---------------------------------------------------------------
  describe("V3-5: postCommitment rejects already-bridged assets", function () {
    it("after fix: posting a commitment for a bridged asset reverts", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFullStack);

      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n,
                  complianceHash: ethers.id("c") };
      const c1 = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await bridge.connect(relayer).bridgeAsset(
        1, c1, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
      );

      // Attempt a second commitment on the same (now bridged) asset
      const paramsHash2 = await bridge.computeParamsHash(
        1, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
      );
      const c2 = ethers.id("c2");
      await expect(
        privacyNode.connect(auditor).postCommitment(c2, 1, paramsHash2)
      ).to.be.revertedWithCustomError(privacyNode, "AssetAlreadyBridged");
    });
  });
});
