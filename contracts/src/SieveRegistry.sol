// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IQorePQC, PQC_VERIFY, PQC_KEY_STATUS, ML_DSA_87} from "./IQorePQC.sol";

/// @title SieveRegistry
/// @notice On-chain commitment registry for Sieve encrypted databases. Each database is a
///         hash chain of state roots. Every link is signed with ML-DSA-87 by an authorised
///         writer key and checked here with the QoreChain pqcVerify precompile, so anyone
///         (including the untrusted storage service) can relay a commit and pay its gas.
/// @dev    Databases are addressed by dbKey = keccak256(utf8(dbId)). Writer keys are
///         addressed by keyHash = keccak256(ML-DSA-87 public key).
contract SieveRegistry {
    /// QoreSign off-chain message domain (`messagePqSignBytes`).
    bytes internal constant MESSAGE_PREFIX = "qorechain-msg-v1|qorechain-diana|";
    bytes32 internal constant COMMIT_TAG = bytes32("SIEVE_COMMIT_V1");
    bytes32 internal constant WRITER_TAG = bytes32("SIEVE_WRITER_V1");
    uint256 internal constant ML_DSA_87_PUBKEY_LENGTH = 2592;
    uint256 internal constant ML_DSA_87_SIGNATURE_LENGTH = 4627;

    struct Info {
        uint64 version;
        uint64 updatedAt;
        uint64 writerNonce;
        bytes32 stateRoot;
        bytes32 ownerKey;
    }

    mapping(bytes32 dbKey => Info) private _info;
    mapping(bytes32 dbKey => mapping(uint64 version => bytes32 root)) private _roots;
    mapping(bytes32 dbKey => mapping(bytes32 keyHash => bool)) public isWriter;

    event DatabaseCreated(bytes32 indexed dbKey, bytes32 indexed ownerKey, bytes32 genesisRoot);
    event Committed(
        bytes32 indexed dbKey, uint64 indexed version, bytes32 stateRoot, bytes32 prevRoot, bytes32 indexed writerKey
    );
    event WriterSet(bytes32 indexed dbKey, bytes32 indexed keyHash, bool allowed);

    event Published(bytes32 indexed dbKey, uint64 indexed version, bytes payload);

    struct Publication {
        bytes32 dbKey;
        uint64 version;
        bytes32 stateRoot;
        bytes32 prevRoot;
        address signerAccount;
        bytes pubkey;
        bytes signature;
        bytes payload;
        bytes payloadSignature;
    }

    struct WriterGrant {
        bytes32 keyHash;
        bool allowed;
        bytes signature;
    }

    error UnregisteredSigner();
    error BadLength();
    error BadSignature();
    error NotWriter(bytes32 keyHash);
    error UnknownDatabase();
    error OwnerIsPermanent();
    error StaleVersion(uint64 expected, uint64 got);
    error BrokenLink(bytes32 expected, bytes32 got);
    error AlreadyExists();
    error PrecompileUnavailable(address precompile);

    /// @notice Latest committed version and state root (version 0 = unknown database).
    function head(bytes32 dbKey) external view returns (uint64 version, bytes32 stateRoot) {
        Info storage i = _info[dbKey];
        return (i.version, i.stateRoot);
    }

    function info(bytes32 dbKey) external view returns (Info memory) {
        return _info[dbKey];
    }

    function rootAt(bytes32 dbKey, uint64 version) external view returns (bytes32) {
        return _roots[dbKey][version];
    }

    function commitMessage(bytes32 dbKey, uint64 version, bytes32 stateRoot, bytes32 prevRoot)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(COMMIT_TAG, dbKey, version, stateRoot, prevRoot, address(this), block.chainid);
    }

    function writerMessage(bytes32 dbKey, bytes32 keyHash, bool allowed, uint64 nonce)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(WRITER_TAG, dbKey, keyHash, allowed, nonce, address(this), block.chainid);
    }

    /// @notice Commits the root and publishes its encrypted update atomically.
    function publish(Publication calldata p, WriterGrant[] calldata grants) external {
        if (p.payload.length == 0 || p.payload.length > 256_000) revert BadLength();
        if (!isRegisteredTo(p.signerAccount, p.pubkey)) revert UnregisteredSigner();
        bytes memory message = commitMessage(p.dbKey, p.version, p.stateRoot, p.prevRoot);
        if (!_pqVerify(
                p.pubkey,
                p.payloadSignature,
                abi.encodePacked(message, keccak256(p.payload), keccak256(abi.encode(grants)))
            )) {
            revert BadSignature();
        }
        _commit(p.dbKey, p.version, p.stateRoot, p.prevRoot, p.pubkey, p.signature);
        for (uint256 i; i < grants.length; i++) {
            WriterGrant calldata grant = grants[i];
            _setWriter(p.dbKey, grant.keyHash, grant.allowed, p.pubkey, grant.signature);
        }
        emit Published(p.dbKey, p.version, p.payload);
    }

    /// @notice Appends a signed state root. Version 1 creates the database; its signing key
    ///         becomes the owner key and first writer.
    function _commit(
        bytes32 dbKey,
        uint64 version,
        bytes32 stateRoot,
        bytes32 prevRoot,
        bytes calldata pubkey,
        bytes calldata signature
    ) internal {
        if (pubkey.length != ML_DSA_87_PUBKEY_LENGTH) revert BadLength();
        bytes32 keyHash = keccak256(pubkey);
        Info storage i = _info[dbKey];
        if (version == 1) {
            if (i.version != 0) revert AlreadyExists();
            if (prevRoot != bytes32(0)) revert BrokenLink(bytes32(0), prevRoot);
        } else {
            if (i.version == 0) revert UnknownDatabase();
            if (!isWriter[dbKey][keyHash]) revert NotWriter(keyHash);
            if (version != i.version + 1) revert StaleVersion(i.version + 1, version);
            if (prevRoot != i.stateRoot) revert BrokenLink(i.stateRoot, prevRoot);
        }
        if (!_pqVerify(pubkey, signature, commitMessage(dbKey, version, stateRoot, prevRoot))) revert BadSignature();
        if (version == 1) {
            i.ownerKey = keyHash;
            isWriter[dbKey][keyHash] = true;
            emit DatabaseCreated(dbKey, keyHash, stateRoot);
            emit WriterSet(dbKey, keyHash, true);
        }
        i.version = version;
        i.stateRoot = stateRoot;
        i.updatedAt = uint64(block.timestamp);
        _roots[dbKey][version] = stateRoot;
        emit Committed(dbKey, version, stateRoot, prevRoot, keyHash);
    }

    /// @notice Owner-signed writer authorisation (relayable). The nonce prevents replay.
    function _setWriter(
        bytes32 dbKey,
        bytes32 keyHash,
        bool allowed,
        bytes calldata ownerPubkey,
        bytes calldata signature
    ) internal {
        Info storage i = _info[dbKey];
        if (i.version == 0) revert UnknownDatabase();
        if (ownerPubkey.length != ML_DSA_87_PUBKEY_LENGTH || keccak256(ownerPubkey) != i.ownerKey) {
            revert BadSignature();
        }
        if (keyHash == i.ownerKey && !allowed) revert OwnerIsPermanent();
        uint64 nonce = i.writerNonce;
        if (!_pqVerify(ownerPubkey, signature, writerMessage(dbKey, keyHash, allowed, nonce))) revert BadSignature();
        i.writerNonce = nonce + 1;
        isWriter[dbKey][keyHash] = allowed;
        emit WriterSet(dbKey, keyHash, allowed);
    }

    /// @notice True when `account` has registered exactly this ML-DSA-87 key on QoreChain
    ///         (MsgRegisterPQCKeyV2 with proof of possession). Lets clients link a member key
    ///         to a QoreChain account.
    function isRegisteredTo(address account, bytes calldata pubkey) public view returns (bool) {
        (bool ok, bytes memory result) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePQC.pqcKeyStatus, (account)));
        if (!ok || result.length < 160) revert PrecompileUnavailable(PQC_KEY_STATUS);
        (bool registered, uint8 algorithmId, bytes memory native, bool proven) =
            abi.decode(result, (bool, uint8, bytes, bool));
        return registered && proven && algorithmId == ML_DSA_87 && keccak256(native) == keccak256(pubkey);
    }

    function _pqVerify(bytes calldata pubkey, bytes calldata signature, bytes memory message)
        internal
        view
        returns (bool)
    {
        if (signature.length != ML_DSA_87_SIGNATURE_LENGTH) return false;
        (bool ok, bytes memory result) = PQC_VERIFY.staticcall(
            abi.encodeCall(IQorePQC.pqcVerify, (pubkey, signature, bytes.concat(MESSAGE_PREFIX, message)))
        );
        if (!ok || result.length != 32) revert PrecompileUnavailable(PQC_VERIFY);
        return abi.decode(result, (bool));
    }
}
