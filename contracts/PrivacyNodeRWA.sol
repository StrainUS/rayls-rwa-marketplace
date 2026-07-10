// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title PrivacyNodeRWA
 * @author StrainUS
 * @notice Privacy Layer node for confidential Real World Asset creation and attestation.
 * @dev Asset metadata is kept private (only a hash is stored on-chain). Auditors post
 *      binding commitments that tie a specific asset to a specific set of bridge
 *      parameters (assetType, notional, fractions, complianceHash). The bridge
 *      contract enforces both bindings before any receipt token is minted on L1.
 *
 * Security properties:
 *  - Role-based access control (AccessControl).
 *  - Commitments are bound to a specific assetId AND to a specific params hash,
 *    preventing cross-asset replay and notional inflation attacks.
 *  - Struct packing reduces storage cost of `createAsset`.
 */
contract PrivacyNodeRWA is AccessControl {
    // =========================================================
    // ROLES
    // =========================================================

    bytes32 public constant ISSUER_ROLE  = keccak256("ISSUER_ROLE");
    bytes32 public constant AUDITOR_ROLE = keccak256("AUDITOR_ROLE");
    bytes32 public constant BRIDGE_ROLE  = keccak256("BRIDGE_ROLE");

    // =========================================================
    // TYPES
    // =========================================================

    /**
     * @notice Confidential RWA on the privacy node.
     * @dev Packed layout: slot 0 = metadataHash (32B),
     *      slot 1 = issuer (20B) + kycLevel (1B) + bridged (1B) = 22B packed.
     * @param metadataHash Hash of the encrypted metadata (IPFS CID or AES-GCM digest).
     * @param issuer       Address of the institution that created this asset.
     * @param kycLevel     Required KYC level for trading (1=basic, 2=standard, 3=accredited).
     * @param bridged      Whether the asset has been bridged to L1.
     */
    struct Asset {
        bytes32 metadataHash;
        address issuer;
        uint8   kycLevel;
        bool    bridged;
    }

    /**
     * @notice Commitment binding an audit to a specific asset and bridge parameters.
     * @param assetId    Asset ID this commitment attests (0 ⇒ commitment does not exist).
     * @param paramsHash keccak256(abi.encode(assetId, assetType, notional, fractions, complianceHash)).
     */
    struct Commitment {
        uint256 assetId;
        bytes32 paramsHash;
    }

    // =========================================================
    // STORAGE
    // =========================================================

    /// @notice Next asset ID (starts at 1; 0 means "non-existent").
    uint256 public nextAssetId = 1;

    /// @notice Asset data by ID.
    mapping(uint256 => Asset) public assets;

    /// @notice Commitments indexed by their hash. `assetId == 0` ⇒ not posted.
    mapping(bytes32 => Commitment) public commitments;

    // =========================================================
    // CUSTOM ERRORS
    // =========================================================

    error InvalidKYCLevel(uint8 provided);
    error AssetDoesNotExist(uint256 assetId);
    error CommitmentAlreadyExists(bytes32 commitment);
    error AssetAlreadyBridged(uint256 assetId);
    error InvalidCommitment();

    // =========================================================
    // EVENTS
    // =========================================================

    event AssetCreated(uint256 indexed assetId, address indexed issuer, bytes32 metadataHash, uint8 kycLevel);
    event CommitmentPosted(bytes32 indexed commitment, uint256 indexed assetId, bytes32 paramsHash);
    event AssetBridged(uint256 indexed assetId);

    // =========================================================
    // CONSTRUCTOR
    // =========================================================

    constructor() {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    // =========================================================
    // ISSUER FUNCTIONS
    // =========================================================

    /**
     * @notice Creates a new confidential RWA asset on the privacy node.
     * @param metadataHash Hash of the encrypted metadata.
     * @param kycLevel     Required KYC level (1..3).
     * @return assetId ID of the newly created asset.
     */
    function createAsset(bytes32 metadataHash, uint8 kycLevel)
        external
        onlyRole(ISSUER_ROLE)
        returns (uint256 assetId)
    {
        if (kycLevel == 0 || kycLevel > 3) revert InvalidKYCLevel(kycLevel);

        assetId = nextAssetId++;

        assets[assetId] = Asset({
            metadataHash: metadataHash,
            issuer:       msg.sender,
            kycLevel:     kycLevel,
            bridged:      false
        });

        emit AssetCreated(assetId, msg.sender, metadataHash, kycLevel);
    }

    // =========================================================
    // AUDITOR FUNCTIONS
    // =========================================================

    /**
     * @notice Posts a binding commitment attesting an asset with specific bridge parameters.
     * @dev The `paramsHash` MUST equal keccak256(abi.encode(assetId, assetType, notional,
     *      fractions, complianceHash)). The bridge re-computes it on `bridgeAsset` and
     *      rejects any mismatch, preventing cross-asset replay and notional inflation.
     * @param commitment Unique commitment hash produced by the auditor.
     * @param assetId    ID of the asset being attested.
     * @param paramsHash Hash binding the bridge parameters.
     */
    function postCommitment(
        bytes32 commitment,
        uint256 assetId,
        bytes32 paramsHash
    )
        external
        onlyRole(AUDITOR_ROLE)
    {
        if (commitment == bytes32(0) || paramsHash == bytes32(0)) revert InvalidCommitment();

        Asset storage a = assets[assetId];
        if (a.issuer == address(0)) revert AssetDoesNotExist(assetId);
        if (a.bridged) revert AssetAlreadyBridged(assetId);
        if (commitments[commitment].assetId != 0) revert CommitmentAlreadyExists(commitment);

        commitments[commitment] = Commitment({assetId: assetId, paramsHash: paramsHash});

        emit CommitmentPosted(commitment, assetId, paramsHash);
    }

    // =========================================================
    // BRIDGE FUNCTIONS
    // =========================================================

    /**
     * @notice Marks an asset as bridged to L1.
     * @param assetId Asset ID to mark as bridged.
     */
    function markBridged(uint256 assetId) external onlyRole(BRIDGE_ROLE) {
        Asset storage a = assets[assetId];
        if (a.issuer == address(0)) revert AssetDoesNotExist(assetId);
        if (a.bridged) revert AssetAlreadyBridged(assetId);

        a.bridged = true;

        emit AssetBridged(assetId);
    }

    // =========================================================
    // VIEW FUNCTIONS
    // =========================================================

    /// @notice Returns true if the commitment has been posted.
    function verifyCommitment(bytes32 commitment) external view returns (bool) {
        return commitments[commitment].assetId != 0;
    }

    /// @notice Returns true if the asset exists on the privacy node.
    function assetExists(uint256 assetId) external view returns (bool) {
        return assets[assetId].issuer != address(0);
    }
}
