// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title IntentNonces
/// @notice Unordered, single-use nonces for buyer-signed EIP-712 intents.
/// @dev A buyer may hold several signed intents at once (a trial that converts
///      in two weeks, another checkout tab) and settle them in any order. With
///      a per-buyer counter, settling one voided all the others.
///
///      The nonce travels at the end of the `intentSignature` argument, so the
///      entry points keep their signatures:
///
///          intentSignature = r (32) || s (32) || v (1) || nonce (32)
abstract contract IntentNonces is EIP712 {
    uint256 private constant INTENT_SIGNATURE_LENGTH = 97;

    /// @notice Whether `signer` has already settled an intent carrying `nonce`.
    mapping(address signer => mapping(uint256 nonce => bool used)) public intentNonceUsed;

    /// @notice Version of the contract interface. Not the EIP-712 domain
    ///         version, which is still "1".
    function version() external pure returns (string memory) {
        return "2";
    }

    /// @notice A nonce `buyer` can sign next. Any other unused value works too;
    ///         a signer that produces several intents at once must pick random
    ///         ones, because this value only changes from block to block.
    function getIntentNonce(address buyer) external view returns (uint256) {
        return uint256(keccak256(abi.encode(buyer, blockhash(block.number - 1))));
    }

    /// @dev The nonce the buyer signed, needed to rebuild the struct hash.
    function _intentNonce(bytes calldata intentSignature) internal pure returns (uint256) {
        require(intentSignature.length == INTENT_SIGNATURE_LENGTH, "Bad intent signature length");
        return uint256(bytes32(intentSignature[65:]));
    }

    /// @dev Requires that `buyer` signed `structHash`, then burns the nonce.
    function _consumeIntent(
        address buyer,
        uint256 nonce,
        bytes32 structHash,
        bytes calldata intentSignature
    ) internal {
        require(!intentNonceUsed[buyer][nonce], "Intent nonce used");
        address recovered = ECDSA.recover(_hashTypedDataV4(structHash), intentSignature[:65]);
        require(recovered == buyer, "Invalid intent signature");
        intentNonceUsed[buyer][nonce] = true;
    }
}
