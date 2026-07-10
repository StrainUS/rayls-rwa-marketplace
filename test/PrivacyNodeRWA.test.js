const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

describe("PrivacyNodeRWA", function () {
  async function deployFixture() {
    const [owner, issuer, auditor, bridge, unauthorized] = await ethers.getSigners();

    const PrivacyNodeRWA = await ethers.getContractFactory("PrivacyNodeRWA");
    const privacyNode = await PrivacyNodeRWA.deploy();

    const ISSUER_ROLE  = await privacyNode.ISSUER_ROLE();
    const AUDITOR_ROLE = await privacyNode.AUDITOR_ROLE();
    const BRIDGE_ROLE  = await privacyNode.BRIDGE_ROLE();

    await privacyNode.grantRole(ISSUER_ROLE,  issuer.address);
    await privacyNode.grantRole(AUDITOR_ROLE, auditor.address);
    await privacyNode.grantRole(BRIDGE_ROLE,  bridge.address);

    return { privacyNode, owner, issuer, auditor, bridge, unauthorized,
             ISSUER_ROLE, AUDITOR_ROLE, BRIDGE_ROLE };
  }

  function makeParamsHash(assetId, assetType, notional, fractions, complianceHash) {
    return ethers.keccak256(
      ethers.AbiCoder.defaultAbiCoder().encode(
        ["uint256", "string", "uint256", "uint256", "bytes32"],
        [assetId, assetType, notional, fractions, complianceHash]
      )
    );
  }

  describe("Deployment", function () {
    it("initial state is clean", async function () {
      const { privacyNode, owner } = await loadFixture(deployFixture);
      expect(await privacyNode.nextAssetId()).to.equal(1);
      expect(await privacyNode.hasRole(await privacyNode.DEFAULT_ADMIN_ROLE(), owner.address)).to.be.true;
    });

    it("grants roles correctly", async function () {
      const { privacyNode, issuer, auditor, bridge, ISSUER_ROLE, AUDITOR_ROLE, BRIDGE_ROLE } = await loadFixture(deployFixture);
      expect(await privacyNode.hasRole(ISSUER_ROLE,  issuer.address)).to.be.true;
      expect(await privacyNode.hasRole(AUDITOR_ROLE, auditor.address)).to.be.true;
      expect(await privacyNode.hasRole(BRIDGE_ROLE,  bridge.address)).to.be.true;
    });
  });

  describe("createAsset", function () {
    it("creates an asset with valid KYC level", async function () {
      const { privacyNode, issuer } = await loadFixture(deployFixture);
      const metadataHash = ethers.id("encrypted_metadata_1");

      await expect(privacyNode.connect(issuer).createAsset(metadataHash, 2))
        .to.emit(privacyNode, "AssetCreated")
        .withArgs(1, issuer.address, metadataHash, 2);

      const asset = await privacyNode.assets(1);
      expect(asset.metadataHash).to.equal(metadataHash);
      expect(asset.issuer).to.equal(issuer.address);
      expect(asset.kycLevel).to.equal(2);
      expect(asset.bridged).to.be.false;
      expect(await privacyNode.assetExists(1)).to.be.true;
    });

    it("increments asset IDs monotonically", async function () {
      const { privacyNode, issuer } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m1"), 1);
      await privacyNode.connect(issuer).createAsset(ethers.id("m2"), 2);
      expect(await privacyNode.nextAssetId()).to.equal(3);
    });

    it("rejects KYC level 0", async function () {
      const { privacyNode, issuer } = await loadFixture(deployFixture);
      await expect(privacyNode.connect(issuer).createAsset(ethers.id("m"), 0))
        .to.be.revertedWithCustomError(privacyNode, "InvalidKYCLevel");
    });

    it("rejects KYC level > 3", async function () {
      const { privacyNode, issuer } = await loadFixture(deployFixture);
      await expect(privacyNode.connect(issuer).createAsset(ethers.id("m"), 4))
        .to.be.revertedWithCustomError(privacyNode, "InvalidKYCLevel");
    });

    it("rejects unauthorized caller", async function () {
      const { privacyNode, unauthorized } = await loadFixture(deployFixture);
      await expect(privacyNode.connect(unauthorized).createAsset(ethers.id("m"), 1)).to.be.reverted;
    });
  });

  describe("postCommitment", function () {
    it("records commitment with binding", async function () {
      const { privacyNode, issuer, auditor } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 2);

      const commitment = ethers.id("zk_commitment_1");
      const paramsHash = makeParamsHash(1, "BOND", 1_000_000n, 1_000n, ethers.id("c"));

      await expect(privacyNode.connect(auditor).postCommitment(commitment, 1, paramsHash))
        .to.emit(privacyNode, "CommitmentPosted")
        .withArgs(commitment, 1, paramsHash);

      const stored = await privacyNode.commitments(commitment);
      expect(stored.assetId).to.equal(1);
      expect(stored.paramsHash).to.equal(paramsHash);
      expect(await privacyNode.verifyCommitment(commitment)).to.be.true;
    });

    it("rejects posting for a non-existent asset", async function () {
      const { privacyNode, auditor } = await loadFixture(deployFixture);
      await expect(
        privacyNode.connect(auditor).postCommitment(ethers.id("c"), 999, ethers.id("p"))
      ).to.be.revertedWithCustomError(privacyNode, "AssetDoesNotExist");
    });

    it("rejects zero commitment or paramsHash", async function () {
      const { privacyNode, issuer, auditor } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);

      await expect(
        privacyNode.connect(auditor).postCommitment(ethers.ZeroHash, 1, ethers.id("p"))
      ).to.be.revertedWithCustomError(privacyNode, "InvalidCommitment");

      await expect(
        privacyNode.connect(auditor).postCommitment(ethers.id("c"), 1, ethers.ZeroHash)
      ).to.be.revertedWithCustomError(privacyNode, "InvalidCommitment");
    });

    it("rejects duplicate commitments", async function () {
      const { privacyNode, issuer, auditor } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);
      const c = ethers.id("c");
      await privacyNode.connect(auditor).postCommitment(c, 1, ethers.id("p"));
      await expect(
        privacyNode.connect(auditor).postCommitment(c, 1, ethers.id("p"))
      ).to.be.revertedWithCustomError(privacyNode, "CommitmentAlreadyExists");
    });

    it("rejects unauthorized auditor", async function () {
      const { privacyNode, issuer, unauthorized } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);
      await expect(
        privacyNode.connect(unauthorized).postCommitment(ethers.id("c"), 1, ethers.id("p"))
      ).to.be.reverted;
    });
  });

  describe("markBridged", function () {
    it("marks an asset as bridged", async function () {
      const { privacyNode, issuer, bridge } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);
      await privacyNode.connect(bridge).markBridged(1);
      expect((await privacyNode.assets(1)).bridged).to.be.true;
    });

    it("rejects marking an already-bridged asset", async function () {
      const { privacyNode, issuer, bridge } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);
      await privacyNode.connect(bridge).markBridged(1);
      await expect(privacyNode.connect(bridge).markBridged(1))
        .to.be.revertedWithCustomError(privacyNode, "AssetAlreadyBridged");
    });

    it("rejects marking a non-existent asset", async function () {
      const { privacyNode, bridge } = await loadFixture(deployFixture);
      await expect(privacyNode.connect(bridge).markBridged(42))
        .to.be.revertedWithCustomError(privacyNode, "AssetDoesNotExist");
    });

    it("rejects unauthorized caller", async function () {
      const { privacyNode, issuer, unauthorized } = await loadFixture(deployFixture);
      await privacyNode.connect(issuer).createAsset(ethers.id("m"), 1);
      await expect(privacyNode.connect(unauthorized).markBridged(1)).to.be.reverted;
    });
  });

  describe("Access Control", function () {
    it("admin can grant and revoke roles", async function () {
      const { privacyNode, owner, unauthorized, ISSUER_ROLE } = await loadFixture(deployFixture);
      await privacyNode.connect(owner).grantRole(ISSUER_ROLE, unauthorized.address);
      expect(await privacyNode.hasRole(ISSUER_ROLE, unauthorized.address)).to.be.true;

      await privacyNode.connect(owner).revokeRole(ISSUER_ROLE, unauthorized.address);
      expect(await privacyNode.hasRole(ISSUER_ROLE, unauthorized.address)).to.be.false;
    });
  });
});
