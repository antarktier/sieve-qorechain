// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// TEST-ONLY stand-in for the QoreChain PQC precompiles (Anvil/Foundry have no ML-DSA).
/// A "signature" is valid when its first 32 bytes equal keccak256(keccak256(pubkey) || message)
/// and it has the ML-DSA-87 length. Real ML-DSA-87 verification is exercised on Diana.
contract MockQorePQC {
    struct Status {
        bool registered;
        uint8 algorithmId;
        bytes pubkey;
        bool proven;
    }

    mapping(address => Status) internal statuses;

    function setStatus(address account, bool registered, uint8 algorithmId, bytes calldata pubkey, bool proven)
        external
    {
        statuses[account] = Status(registered, algorithmId, pubkey, proven);
    }

    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        pure
        virtual
        returns (bool)
    {
        if (signature.length != 4627) return false;
        return bytes32(signature[0:32]) == keccak256(abi.encodePacked(keccak256(pubkey), message));
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        Status storage s = statuses[account];
        return (s.registered, s.algorithmId, s.pubkey, s.proven);
    }
}
