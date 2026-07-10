// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title L1RWAMarketplace
 * @author StrainUS
 * @notice Public L1 marketplace for fractional RWA trading with AI provenance.
 * @dev ERC-1155 for representing fractional ownership of bridged RWAs.
 *
 * Key properties:
 *  - **Escrow on listing**: `createListing` moves tokens from the seller into
 *    the marketplace. `buyListing` and `cancelListing` move them out. This
 *    eliminates phantom liquidity and the need for `setApprovalForAll`.
 *  - **Exact payment**: `buyListing` requires `msg.value == totalPrice`. No
 *    push refund = no buyer-side DoS surface.
 *  - **Pause covers everything**: `_update` is overridden with `whenNotPaused`,
 *    so when paused no mint, transfer, or burn can happen — the marketplace
 *    becomes a true circuit breaker.
 *  - Protocol fee capped (≤ 5%) and adjustable by admin.
 *  - Listings are closed atomically on purchase or cancellation.
 */
contract L1RWAMarketplace is ERC1155, AccessControl, ReentrancyGuard, Pausable {
    // =========================================================
    // ROLES & CONSTANTS
    // =========================================================

    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    uint256 public constant FEE_DENOMINATOR = 10_000;
    uint256 public constant MAX_PROTOCOL_FEE_BPS = 500; // 5% hard cap

    // =========================================================
    // TYPES
    // =========================================================

    struct ReceiptToken {
        string  assetType;
        uint256 notional;
        uint256 totalFractions;
        bytes32 zkHash;
        bytes32 complianceHash;
        bool    tradingEnabled;
        bool    aiCertified;
    }

    struct Listing {
        address seller;
        uint256 tokenId;
        uint256 amount;
        uint256 pricePerUnit;
        bool    active;
    }

    // =========================================================
    // STORAGE
    // =========================================================

    mapping(uint256 => ReceiptToken) public receiptTokens;
    mapping(uint256 => Listing)      public listings;

    uint256 public nextTokenId   = 101;
    uint256 public nextListingId;

    /// @notice Protocol fee in basis points (25 = 0.25%). Capped at MAX_PROTOCOL_FEE_BPS.
    uint256 public protocolFee = 25;

    /// @notice Accumulated protocol fees pending withdrawal.
    uint256 public accumulatedFees;

    // =========================================================
    // CUSTOM ERRORS
    // =========================================================

    error InsufficientBalance();
    error TradingDisabled();
    error ListingNotActive(uint256 listingId);
    error InvalidPayment(uint256 required, uint256 sent);
    error NotSeller(address caller, address seller);
    error NoFeesToWithdraw();
    error InvalidProtocolFee(uint256 provided, uint256 max);
    error ZeroAddress();
    error ZeroAmount();
    error EthTransferFailed();

    // =========================================================
    // EVENTS
    // =========================================================

    event ReceiptMinted(uint256 indexed tokenId, address indexed to, bytes32 zkHash, bytes32 complianceHash);
    event ListingCreated(uint256 indexed listingId, address indexed seller, uint256 indexed tokenId, uint256 amount, uint256 pricePerUnit);
    event ListingPurchased(uint256 indexed listingId, address indexed buyer, uint256 tokenId, uint256 amount, uint256 totalPrice, uint256 fee);
    event ListingCancelled(uint256 indexed listingId, address indexed seller);
    event ProtocolFeeUpdated(uint256 oldFeeBps, uint256 newFeeBps);
    event FeesWithdrawn(address indexed to, uint256 amount);
    event TradingEnabled(uint256 indexed tokenId);

    // =========================================================
    // CONSTRUCTOR
    // =========================================================

    constructor()
        ERC1155("https://raw.githubusercontent.com/StrainUS/rayls-rwa-marketplace/main/metadata/{id}.json")
    {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(PAUSER_ROLE,        msg.sender);
    }

    // =========================================================
    // PAUSE CONTROL
    // =========================================================

    function pause()   external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    // =========================================================
    // MINTING (BRIDGE-ONLY)
    // =========================================================

    function mintReceiptToken(
        address to,
        string memory assetType,
        uint256 notional,
        uint256 fractions,
        bytes32 zkHash,
        bytes32 complianceHash
    )
        external
        whenNotPaused
        nonReentrant
        onlyRole(MINTER_ROLE)
        returns (uint256 tokenId)
    {
        if (to == address(0)) revert ZeroAddress();
        if (fractions == 0)   revert ZeroAmount();

        tokenId = nextTokenId++;

        receiptTokens[tokenId] = ReceiptToken({
            assetType:      assetType,
            notional:       notional,
            totalFractions: fractions,
            zkHash:         zkHash,
            complianceHash: complianceHash,
            tradingEnabled: true,
            aiCertified:    true
        });

        emit ReceiptMinted(tokenId, to, zkHash, complianceHash);
        emit TradingEnabled(tokenId);
        _mint(to, tokenId, fractions, "");
    }

    // =========================================================
    // LISTINGS
    // =========================================================

    /**
     * @notice Lists `amount` fractions for sale at `pricePerUnit`.
     * @dev Tokens are escrowed into the marketplace so that:
     *       - the seller cannot over-commit the same inventory across listings,
     *       - the seller cannot revoke or dodge the sale between listing and buy,
     *       - `setApprovalForAll` is not required.
     */
    function createListing(
        uint256 tokenId,
        uint256 amount,
        uint256 pricePerUnit
    )
        external
        whenNotPaused
        nonReentrant
        returns (uint256 listingId)
    {
        if (amount == 0) revert ZeroAmount();
        if (balanceOf(msg.sender, tokenId) < amount) revert InsufficientBalance();
        if (!receiptTokens[tokenId].tradingEnabled)  revert TradingDisabled();

        listingId = nextListingId++;
        listings[listingId] = Listing({
            seller:       msg.sender,
            tokenId:      tokenId,
            amount:       amount,
            pricePerUnit: pricePerUnit,
            active:       true
        });

        _escrowFromSeller(msg.sender, tokenId, amount);

        emit ListingCreated(listingId, msg.sender, tokenId, amount, pricePerUnit);
    }

    /**
     * @notice Purchases fractions from an active listing.
     * @dev `msg.value` MUST equal `listing.amount * listing.pricePerUnit` exactly.
     *      Tokens are released from marketplace escrow. The seller's proceeds
     *      and the protocol fee are accounted before any external call (CEI).
     *      No refund path means no buyer-side push-payment DoS surface.
     */
    function buyListing(uint256 listingId) external payable whenNotPaused nonReentrant {
        Listing storage listing = listings[listingId];
        if (!listing.active) revert ListingNotActive(listingId);

        uint256 totalPrice = listing.amount * listing.pricePerUnit;
        if (msg.value != totalPrice) revert InvalidPayment(totalPrice, msg.value);

        address seller   = listing.seller;
        uint256 tokenId  = listing.tokenId;
        uint256 amount   = listing.amount;
        uint256 fee      = (totalPrice * protocolFee) / FEE_DENOMINATOR;
        uint256 proceeds = totalPrice - fee;

        // --- Effects (incl. events before external calls — CEI) ---
        listing.active    = false;
        accumulatedFees  += fee;
        emit ListingPurchased(listingId, msg.sender, tokenId, amount, totalPrice, fee);

        // --- Interactions ---
        _releaseFromEscrow(msg.sender, tokenId, amount);
        _sendEth(seller, proceeds);
    }

    /**
     * @notice Cancels an active listing and returns the escrowed tokens to the seller.
     * @dev Guarded by `whenNotPaused` so pause acts as a true circuit breaker.
     */
    function cancelListing(uint256 listingId) external whenNotPaused nonReentrant {
        Listing storage listing = listings[listingId];
        if (!listing.active) revert ListingNotActive(listingId);
        if (listing.seller != msg.sender) revert NotSeller(msg.sender, listing.seller);

        address seller  = listing.seller;
        uint256 tokenId = listing.tokenId;
        uint256 amount  = listing.amount;

        listing.active = false;

        _releaseFromEscrow(seller, tokenId, amount);

        emit ListingCancelled(listingId, seller);
    }

    // =========================================================
    // ADMIN
    // =========================================================

    function setProtocolFee(uint256 newFeeBps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newFeeBps > MAX_PROTOCOL_FEE_BPS) revert InvalidProtocolFee(newFeeBps, MAX_PROTOCOL_FEE_BPS);
        uint256 old = protocolFee;
        protocolFee = newFeeBps;
        emit ProtocolFeeUpdated(old, newFeeBps);
    }

    function withdrawFees(address to) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = accumulatedFees;
        if (amount == 0) revert NoFeesToWithdraw();

        accumulatedFees = 0;
        _sendEth(to, amount);

        emit FeesWithdrawn(to, amount);
    }

    // =========================================================
    // VIEW
    // =========================================================

    function verifyAIProvenance(uint256 tokenId) external view returns (bool) {
        return receiptTokens[tokenId].aiCertified;
    }

    // =========================================================
    // ERC-1155 RECEIVER HOOKS (for the marketplace's own escrow)
    // =========================================================
    //
    // Required because escrow transfers land tokens in `address(this)` via
    // the safe path. Returning the magic value signals acceptance.

    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(
        address, address, uint256[] calldata, uint256[] calldata, bytes calldata
    )
        external
        pure
        returns (bytes4)
    {
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    // =========================================================
    // INTERFACE SUPPORT
    // =========================================================

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC1155, AccessControl)
        returns (bool)
    {
        return interfaceId == type(IERC1155Receiver).interfaceId
            || super.supportsInterface(interfaceId);
    }

    // =========================================================
    // PAUSABLE TRANSFER HOOK
    // =========================================================

    /**
     * @dev Overrides ERC1155's balance-mutating hook to enforce `whenNotPaused`
     *      on every transfer path (mint, burn, `safeTransferFrom`,
     *      `safeBatchTransferFrom`, and internal escrow moves). Ensures pause
     *      is a true circuit breaker that also stops secondary-market flight.
     */
    function _update(
        address from,
        address to,
        uint256[] memory ids,
        uint256[] memory values
    )
        internal
        override
        whenNotPaused
    {
        super._update(from, to, ids, values);
    }

    // =========================================================
    // INTERNAL HELPERS
    // =========================================================

    function _escrowFromSeller(address seller, uint256 tokenId, uint256 amount) internal {
        (uint256[] memory ids, uint256[] memory values) = _asSingleton(tokenId, amount);
        super._update(seller, address(this), ids, values);
    }

    function _releaseFromEscrow(address to, uint256 tokenId, uint256 amount) internal {
        (uint256[] memory ids, uint256[] memory values) = _asSingleton(tokenId, amount);
        super._update(address(this), to, ids, values);
    }

    function _asSingleton(uint256 id, uint256 value)
        private
        pure
        returns (uint256[] memory ids, uint256[] memory values)
    {
        ids    = new uint256[](1);
        values = new uint256[](1);
        ids[0] = id;
        values[0] = value;
    }

    /// @notice Sends ETH to the listing seller or to the admin-chosen fee recipient (`withdrawFees` only).
    function _sendEth(address to, uint256 amount) internal {
        // slither-disable-next-line arbitrary-send-eth,low-level-calls
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }
}
