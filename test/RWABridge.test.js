const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("RWABridge", function () {
  async function deployFixture() {
    const [owner, issuer, auditor, relayer, recipient, unauthorized] =
      await ethers.getSigners();

    const PrivacyNodeRWA  = await ethers.getContractFactory("PrivacyNodeRWA");
    const privacyNode     = await PrivacyNodeRWA.deploy();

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
             owner, issuer, auditor, relayer, recipient, unauthorized };
  }

  async function postBoundCommitment({ privacyNode, auditor, bridge,
                                        assetId, assetType, notional, fractions,
                                        complianceHash, recipient }) {
    const paramsHash = await bridge.computeParamsHash(
      assetId, assetType, notional, fractions, complianceHash, recipient
    );
    const commitment = ethers.keccak256(
      ethers.solidityPacked(
        ["string", "uint256", "bytes32", "address"],
        ["bound", assetId, paramsHash, recipient]
      )
    );
    await privacyNode.connect(auditor).postCommitment(commitment, assetId, paramsHash);
    return commitment;
  }

  describe("Deployment", function () {
    it("sets immutable references", async function () {
      const { bridge, privacyNode, marketplace } = await loadFixture(deployFixture);
      expect(await bridge.privacyNode()).to.equal(await privacyNode.getAddress());
      expect(await bridge.marketplace()).to.equal(await marketplace.getAddress());
    });

    it("rejects zero addresses in constructor", async function () {
      const RWABridge = await ethers.getContractFactory("RWABridge");
      await expect(RWABridge.deploy(ethers.ZeroAddress, ethers.ZeroAddress))
        .to.be.revertedWithCustomError(RWABridge, "ZeroAddress");
    });

    it("grants admin, relayer and pauser roles to deployer", async function () {
      const { bridge, owner } = await loadFixture(deployFixture);
      expect(await bridge.hasRole(await bridge.DEFAULT_ADMIN_ROLE(), owner.address)).to.be.true;
      expect(await bridge.hasRole(await bridge.RELAYER_ROLE(),       owner.address)).to.be.true;
      expect(await bridge.hasRole(await bridge.PAUSER_ROLE(),        owner.address)).to.be.true;
    });
  });

  describe("bridgeAsset — happy path", function () {
    it("bridges an asset end-to-end", async function () {
      const { privacyNode, marketplace, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      await privacyNode.connect(issuer).createAsset(ethers.id("bond_meta"), 2);

      const params = { assetType: "CORPORATE_BOND", notional: 10_000_000n, fractions: 10_000n,
                       complianceHash: ethers.id("compliance") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...params, recipient: recipient.address
      });

      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, params.assetType, params.notional, params.fractions,
          params.complianceHash, recipient.address
        )
      )
        .to.emit(bridge, "BridgeInitiated").withArgs(1, commitment, recipient.address)
        .to.emit(bridge, "BridgeCompleted").withArgs(1, 101, recipient.address);

      expect(await bridge.isBridged(1)).to.be.true;
      expect(await bridge.processedCommitments(commitment)).to.be.true;
      expect((await privacyNode.assets(1)).bridged).to.be.true;

      // Receipt tokens go to the recipient, NOT to the relayer
      expect(await marketplace.balanceOf(recipient.address, 101)).to.equal(params.fractions);
      expect(await marketplace.balanceOf(relayer.address,  101)).to.equal(0);

      const tok = await marketplace.receiptTokens(101);
      expect(tok.notional).to.equal(params.notional);
      expect(tok.assetType).to.equal(params.assetType);
      expect(tok.zkHash).to.equal(commitment);
    });
  });

  describe("bridgeAsset — binding checks", function () {
    it("rejects unknown commitment", async function () {
      const { bridge, relayer, recipient } = await loadFixture(deployFixture);
      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, ethers.id("fake"), "BOND", 1_000n, 1n, ethers.id("c"), recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "InvalidZKCommitment");
    });

    it("rejects cross-asset commitment reuse (bug #2 prevented)", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      await privacyNode.connect(issuer).createAsset(ethers.id("a1"), 2);
      await privacyNode.connect(issuer).createAsset(ethers.id("a2"), 2);

      const params = { assetType: "BOND", notional: 1_000n, fractions: 1n,
                       complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...params, recipient: recipient.address
      });

      // Attempt to bridge asset #2 with a commitment posted for asset #1
      await expect(
        bridge.connect(relayer).bridgeAsset(
          2, commitment, params.assetType, params.notional, params.fractions,
          params.complianceHash, recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "CommitmentAssetMismatch");
    });

    it("rejects notional inflation (bug #5 prevented)", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      await privacyNode.connect(issuer).createAsset(ethers.id("a1"), 2);

      const signedParams = {
        assetType: "BOND", notional: 1_000_000n, fractions: 1_000n,
        complianceHash: ethers.id("c")
      };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...signedParams, recipient: recipient.address
      });

      // Relayer attempts to bridge with an inflated notional
      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, signedParams.assetType, 999_999_999_999n,
          signedParams.fractions, signedParams.complianceHash, recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "CommitmentParamsMismatch");
    });

    it("rejects assetType tampering", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      await privacyNode.connect(issuer).createAsset(ethers.id("a1"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, "REAL_ESTATE", p.notional, p.fractions, p.complianceHash, recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "CommitmentParamsMismatch");
    });

    it("rejects zero recipient", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, ethers.ZeroAddress
        )
      ).to.be.revertedWithCustomError(bridge, "ZeroAddress");
    });

    it("rejects tampered recipient (bug V3-1 prevented)", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient, unauthorized } =
        await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      // auditor binds to `recipient.address`
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      // relayer tries to redirect to `unauthorized.address`
      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, unauthorized.address
        )
      ).to.be.revertedWithCustomError(bridge, "CommitmentParamsMismatch");
    });

    it("prevents replay of a processed commitment", async function () {
      const { privacyNode, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await bridge.connect(relayer).bridgeAsset(
        1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
      );

      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "AssetAlreadyBridged");
    });

    it("rejects unauthorized relayer", async function () {
      const { privacyNode, bridge, issuer, auditor, unauthorized, recipient } =
        await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await expect(
        bridge.connect(unauthorized).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
        )
      ).to.be.reverted;
    });
  });

  describe("Pausable", function () {
    it("pause blocks bridgeAsset, unpause restores it", async function () {
      const { privacyNode, bridge, owner, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("a"), 2);
      const p = { assetType: "BOND", notional: 1n, fractions: 1n, complianceHash: ethers.id("c") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      await bridge.connect(owner).pause();

      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
        )
      ).to.be.revertedWithCustomError(bridge, "EnforcedPause");

      await bridge.connect(owner).unpause();
      await expect(
        bridge.connect(relayer).bridgeAsset(
          1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
        )
      ).to.emit(bridge, "BridgeCompleted");
    });
  });

  describe("End-to-end integration", function () {
    it("runs full workflow and credits the recipient", async function () {
      const { privacyNode, marketplace, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      await privacyNode.connect(issuer).createAsset(ethers.id("real_estate"), 3);
      const p = { assetType: "REAL_ESTATE", notional: 50_000_000n, fractions: 50_000n,
                  complianceHash: ethers.id("approved") };
      const commitment = await postBoundCommitment({
        privacyNode, auditor, bridge, assetId: 1, ...p, recipient: recipient.address
      });

      const tokenId = await bridge.connect(relayer).bridgeAsset.staticCall(
        1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
      );
      await bridge.connect(relayer).bridgeAsset(
        1, commitment, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
      );

      expect(await marketplace.verifyAIProvenance(tokenId)).to.be.true;
      const tok = await marketplace.receiptTokens(tokenId);
      expect(tok.tradingEnabled).to.be.true;
      expect(tok.aiCertified).to.be.true;
      expect(await marketplace.balanceOf(recipient.address, tokenId)).to.equal(p.fractions);
    });

    it("bridges multiple assets in sequence", async function () {
      const { privacyNode, marketplace, bridge, issuer, auditor, relayer, recipient } =
        await loadFixture(deployFixture);

      for (let i = 1; i <= 3; i++) {
        await privacyNode.connect(issuer).createAsset(ethers.id(`m_${i}`), 2);
        const p = { assetType: "BOND", notional: BigInt(1_000_000 * i),
                    fractions: BigInt(1_000 * i), complianceHash: ethers.id(`c_${i}`) };
        const c = await postBoundCommitment({
          privacyNode, auditor, bridge, assetId: i, ...p, recipient: recipient.address
        });
        await bridge.connect(relayer).bridgeAsset(
          i, c, p.assetType, p.notional, p.fractions, p.complianceHash, recipient.address
        );
      }

      expect(await bridge.isBridged(1)).to.be.true;
      expect(await bridge.isBridged(2)).to.be.true;
      expect(await bridge.isBridged(3)).to.be.true;
      expect(await marketplace.nextTokenId()).to.equal(104);
    });
  });

  describe("Access Control", function () {
    it("admin grants/revokes relayer role", async function () {
      const { bridge, owner, unauthorized } = await loadFixture(deployFixture);
      const R = await bridge.RELAYER_ROLE();
      await bridge.connect(owner).grantRole(R, unauthorized.address);
      expect(await bridge.hasRole(R, unauthorized.address)).to.be.true;
      await bridge.connect(owner).revokeRole(R, unauthorized.address);
      expect(await bridge.hasRole(R, unauthorized.address)).to.be.false;
    });
  });
});
