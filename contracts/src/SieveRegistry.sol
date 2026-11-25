// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IQorePQC, PQC_VERIFY, PQC_KEY_STATUS, ML_DSA_87} from "./IQorePQC.sol";

/// @title SieveRegistry
/// @notice On-chain commitment registry for Sieve encrypted databases. Each database is a
///         hash chain of state roots; every link is signed with ML-DSA-87 by an authorised
///         writer and checked here with the QoreChain pqcVerify precompile. Anyone may relay
///         a signed commit, so the storage server can pay gas without being trusted.
contract SieveRegistry {
    /// QoreSign off-chain message domain (`messagePqSignBytes`).
    bytes internal constant MESSAGE_PREFIX = "qorechain-msg-v1|qorechain-diana|";
    bytes32 internal constant COMMIT_TAG = bytes32("SIEVE_COMMIT_V1");
    bytes32 internal constant WRITER_TAG = bytes32("SIEVE_WRITER_V1");
    bytes32 internal constant KEY_TAG = bytes32("SIEVE_KEY_V1");
    uint256 internal constant ML_DSA_87_PUBKEY_LENGTH = 2592;
    uint256 internal constant ML_DSA_87_SIGNATURE_LENGTH = 4627;

    struct Head {
        uint64 version;
        uint64 updatedAt;
        address owner;
        bytes32 stateRoot;
    }

    mapping(bytes32 dbId => Head) private _heads;
    mapping(bytes32 dbId => mapping(uint64 version => bytes32 root)) private _roots;
    mapping(bytes32 dbId => mapping(address writer => bool)) public isWriter;
    mapping(bytes32 dbId => uint64) public writerNonce;
    /// Keys bound here (proof of possession + account signature) for accounts that have
    /// not registered a native QoreChain PQC key.
    mapping(address account => bytes32 keyHash) public boundKey;

    event KeyBound(address indexed account, bytes32 keyHash);
    event DatabaseCreated(bytes32 indexed dbId, address indexed owner, bytes32 genesisRoot);
    event Committed(
        bytes32 indexed dbId, uint64 indexed version, bytes32 stateRoot, bytes32 prevRoot, address indexed writer
    );
    event WriterSet(bytes32 indexed dbId, address indexed writer, bool allowed);

    error BadLength();
    error UnknownKey(address account);
    error BadSignature();
    error BadAccountSignature();
    error NotWriter(address writer);
    error NotOwner();
    error StaleVersion(uint64 expected, uint64 got);
    error BrokenLink(bytes32 expected, bytes32 got);
    error AlreadyExists();
    error PrecompileUnavailable(address precompile);

    function head(bytes32 dbId) external view returns (Head memory) {
        return _heads[dbId];
    }

    function rootAt(bytes32 dbId, uint64 version) external view returns (bytes32) {
        return _roots[dbId][version];
    }

    function commitMessage(bytes32 dbId, uint64 version, bytes32 stateRoot, bytes32 prevRoot)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(COMMIT_TAG, dbId, version, stateRoot, prevRoot, address(this), block.chainid);
    }

    function writerMessage(bytes32 dbId, address writer, bool allowed, uint64 nonce)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(WRITER_TAG, dbId, writer, allowed, nonce, address(this), block.chainid);
    }

    function keyMessage(address account, bytes calldata pubkey) public view returns (bytes memory) {
        return abi.encode(KEY_TAG, account, keccak256(pubkey), address(this), block.chainid);
    }

    /// @notice Binds an ML-DSA-87 key to an account: the key proves possession and the
    ///         account's secp256k1 key signs the same message (EIP-191).
    function bindKey(address account, bytes calldata pubkey, bytes calldata pqSignature, bytes calldata accountSignature)
        external
    {
        if (pubkey.length != ML_DSA_87_PUBKEY_LENGTH) revert BadLength();
        bytes memory message = keyMessage(account, pubkey);
        if (!_pqVerify(pubkey, pqSignature, message)) revert BadSignature();
        if (_recover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(message))), accountSignature) != account) {
            revert BadAccountSignature();
        }
        bytes32 keyHash = keccak256(pubkey);
        boundKey[account] = keyHash;
        emit KeyBound(account, keyHash);
    }

    /// @notice Appends a signed state root. Version 1 creates the database; its signer
    ///         becomes the owner and first writer.
    function commit(
        bytes32 dbId,
        uint64 version,
        bytes32 stateRoot,
        bytes32 prevRoot,
        address writer,
        bytes calldata pubkey,
        bytes calldata signature
    ) external {
        Head storage h = _heads[dbId];
        if (version == 1) {
            if (h.version != 0) revert AlreadyExists();
            if (prevRoot != bytes32(0)) revert BrokenLink(bytes32(0), prevRoot);
        } else {
            if (!isWriter[dbId][writer]) revert NotWriter(writer);
            if (version != h.version + 1) revert StaleVersion(h.version + 1, version);
            if (prevRoot != h.stateRoot) revert BrokenLink(h.stateRoot, prevRoot);
        }
        _requireKey(writer, pubkey);
        if (!_pqVerify(pubkey, signature, commitMessage(dbId, version, stateRoot, prevRoot))) revert BadSignature();
        if (version == 1) {
            h.owner = writer;
            isWriter[dbId][writer] = true;
            emit DatabaseCreated(dbId, writer, stateRoot);
            emit WriterSet(dbId, writer, true);
        }
        h.version = version;
        h.stateRoot = stateRoot;
        h.updatedAt = uint64(block.timestamp);
        _roots[dbId][version] = stateRoot;
        emit Committed(dbId, version, stateRoot, prevRoot, writer);
    }

    /// @notice Owner-signed writer authorisation (relayable). Nonce prevents replay.
    function setWriter(bytes32 dbId, address writer, bool allowed, bytes calldata ownerPubkey, bytes calldata signature)
        external
    {
        Head storage h = _heads[dbId];
        if (h.owner == address(0)) revert NotOwner();
        _requireKey(h.owner, ownerPubkey);
        uint64 nonce = writerNonce[dbId];
        if (!_pqVerify(ownerPubkey, signature, writerMessage(dbId, writer, allowed, nonce))) revert BadSignature();
        writerNonce[dbId] = nonce + 1;
        if (writer == h.owner && !allowed) revert NotOwner();
        isWriter[dbId][writer] = allowed;
        emit WriterSet(dbId, writer, allowed);
    }

    /// @dev Accepts the account's native QoreChain PQC key (registered with proof of
    ///      possession) or a key bound through `bindKey`.
    function _requireKey(address account, bytes calldata pubkey) internal view {
        if (pubkey.length != ML_DSA_87_PUBKEY_LENGTH) revert BadLength();
        bytes32 keyHash = keccak256(pubkey);
        if (boundKey[account] == keyHash) return;
        (bool ok, bytes memory result) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (account)));
        if (ok && result.length >= 160) {
            (bool registered, uint8 algorithmId, bytes memory native, bool proven) =
                abi.decode(result, (bool, uint8, bytes, bool));
            if (registered && proven && algorithmId == ML_DSA_87 && keccak256(native) == keyHash) return;
        }
        revert UnknownKey(account);
    }

    function _pqVerify(bytes calldata pubkey, bytes calldata signature, bytes memory message)
        internal
        view
        returns (bool)
    {
        if (signature.length != ML_DSA_87_SIGNATURE_LENGTH) return false;
        (bool ok, bytes memory result) = PQC_VERIFY.staticcall(
            abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, abi.encodePacked(MESSAGE_PREFIX, message)))
        );
        if (!ok || result.length != 32) revert PrecompileUnavailable(PQC_VERIFY);
        return abi.decode(result, (bool));
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (v < 27) v += 27;
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
