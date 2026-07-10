// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

interface IPrivacyNodeRWA {
    function commitments(bytes32 commitment)
        external
        view
        returns (uint256 assetId, bytes32 paramsHash);

    function markBridged(uint256 assetId) external;
}

interface IL1RWAMarketplace {
    function mintReceiptToken(
        address to,
        string memory assetType,
        uint256 notional,
        uint256 fractions,
        bytes32 zkHash,
        bytes32 complianceHash
    ) external returns (uint256 tokenId);
}

/**
 * @title RWABridge
 * @author StrainUS
 * @notice Cross-chain bridge connecting the Privacy Node to the L1 marketplace.
 * @dev Before any L1 receipt token is minted, the bridge enforces a TRIPLE binding:
 *        1. The commitment referenced must be posted on the Privacy Node for THIS assetId.
 *        2. The commitment's paramsHash must match the full bridge parameters
 *           (assetType, notional, fractions, complianceHash, recipient).
 *        3. Asset and commitment have never been processed before.
 *      Binding the `recipient` inside the hash prevents a compromised relayer from
 *      redirecting receipt tokens to an address the auditor did not approve.
 *
 *      The bridge follows the CEI pattern and is gated by RELAYER_ROLE.
 */
contract RWABridge is AccessControl, ReentrancyGuard, Pausable {
    // =========================================================
    // ROLES
    // =========================================================

    bytes32 public constant RELAYER_ROLE = keccak256("RELAYER_ROLE");
    bytes32 public constant PAUSER_ROLE  = keccak256("PAUSER_ROLE");

    // =========================================================
    // STORAGE
    // =========================================================

    address public immutable privacyNode;
    address public immutable marketplace;

    /// @notice Commitments already consumed (replay protection).
    mapping(bytes32 => bool) public processedCommitments;

    /// @notice Tracks which asset IDs have been bridged through this contract.
    mapping(uint256 => bool) private _bridgedAssets;

    // =========================================================
    // CUSTOM ERRORS
    // =========================================================

    error ZeroAddress();
    error InvalidZKCommitment(bytes32 commitment);
    error CommitmentAssetMismatch(bytes32 commitment, uint256 expectedAssetId, uint256 storedAssetId);
    error CommitmentParamsMismatch(bytes32 storedHash, bytes32 computedHash);
    error AssetAlreadyBridged(uint256 assetId);
    error CommitmentAlreadyProcessed(bytes32 commitment);

    // =========================================================
    // EVENTS
    // =========================================================

    event BridgeInitiated(uint256 indexed assetId, bytes32 indexed commitment, address indexed recipient);
    event BridgeCompleted(uint256 indexed assetId, uint256 indexed tokenId, address indexed recipient);

    // =========================================================
    // CONSTRUCTOR
    // =========================================================

    constructor(address _privacyNode, address _marketplace) {
        if (_privacyNode == address(0) || _marketplace == address(0)) revert ZeroAddress();

        privacyNode = _privacyNode;
        marketplace = _marketplace;

        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(RELAYER_ROLE,       msg.sender);
        _grantRole(PAUSER_ROLE,        msg.sender);
    }

    // =========================================================
    // PAUSE CONTROL
    // =========================================================

    function pause()   external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    // =========================================================
    // BRIDGE
    // =========================================================

    /**
     * @notice Helper: computes the paramsHash binding expected on the Privacy Node.
     * @dev Exposed as a view to keep off-chain and on-chain computation in sync.
     *      The recipient is part of the hash: auditors commit to both the asset
     *      economics AND the destination address.
     */
    function computeParamsHash(
        uint256 assetId,
        string  calldata assetType,
        uint256 notional,
        uint256 fractions,
        bytes32 complianceHash,
        address recipient
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(assetId, assetType, notional, fractions, complianceHash, recipient));
    }

    /**
     * @notice Bridges an attested asset from the Privacy Node to the L1 marketplace.
     * @dev Enforces:
     *       1. Commitment exists and is bound to `assetId`.
     *       2. Commitment's paramsHash matches the recomputed hash of ALL params,
     *          including the recipient — a relayer cannot redirect the mint.
     *       3. Asset not already bridged.
     *       4. Commitment not already processed (replay protection).
     * @param assetId        ID of the asset on the Privacy Node.
     * @param commitment     Commitment posted by the auditor on the Privacy Node.
     * @param assetType      Type of RWA (e.g., "CORPORATE_BOND").
     * @param notional       Notional value in cents.
     * @param fractions      Number of ERC-1155 fractions to mint.
     * @param complianceHash AI compliance report hash.
     * @param recipient      Address that will receive the receipt tokens on L1.
     * @return tokenId       ERC-1155 token ID minted on the marketplace.
     */
    function bridgeAsset(
        uint256 assetId,
        bytes32 commitment,
        string  calldata assetType,
        uint256 notional,
        uint256 fractions,
        bytes32 complianceHash,
        address recipient
    )
        external
        whenNotPaused
        nonReentrant
        onlyRole(RELAYER_ROLE)
        returns (uint256 tokenId)
    {
        if (recipient == address(0)) revert ZeroAddress();

        (uint256 storedAssetId, bytes32 storedParamsHash) =
            IPrivacyNodeRWA(privacyNode).commitments(commitment);

        if (storedAssetId == 0) revert InvalidZKCommitment(commitment);
        if (storedAssetId != assetId) {
            revert CommitmentAssetMismatch(commitment, assetId, storedAssetId);
        }

        bytes32 computed = computeParamsHash(
            assetId, assetType, notional, fractions, complianceHash, recipient
        );
        if (storedParamsHash != computed) {
            revert CommitmentParamsMismatch(storedParamsHash, computed);
        }

        if (_bridgedAssets[assetId])          revert AssetAlreadyBridged(assetId);
        if (processedCommitments[commitment]) revert CommitmentAlreadyProcessed(commitment);

        // --- Effects ---
        processedCommitments[commitment] = true;
        _bridgedAssets[assetId]          = true;

        emit BridgeInitiated(assetId, commitment, recipient);

        // --- Interactions ---
        IPrivacyNodeRWA(privacyNode).markBridged(assetId);

        tokenId = IL1RWAMarketplace(marketplace).mintReceiptToken(
            recipient,
            assetType,
            notional,
            fractions,
            commitment,
            complianceHash
        );

        emit BridgeCompleted(assetId, tokenId, recipient);
    }

    // =========================================================
    // VIEW FUNCTIONS
    // =========================================================

    function isBridged(uint256 assetId) external view returns (bool) {
        return _bridgedAssets[assetId];
    }
}
