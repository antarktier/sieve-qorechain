// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {SieveRegistry} from "../src/SieveRegistry.sol";
import {PQC_VERIFY, PQC_KEY_STATUS} from "../src/IQorePQC.sol";
import {MockQorePQC} from "./MockQorePQC.sol";

interface Vm {
    function etch(address target, bytes calldata code) external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 selector) external;
}

contract RegistryHarness is SieveRegistry {
    function commit(bytes32 dbKey, uint64 version, bytes32 root, bytes32 prev, bytes calldata key, bytes calldata sig)
        external
    {
        _commit(dbKey, version, root, prev, key, sig);
    }

    function setWriter(bytes32 dbKey, bytes32 hash, bool allowed, bytes calldata key, bytes calldata sig) external {
        _setWriter(dbKey, hash, allowed, key, sig);
    }
}

contract SieveRegistryTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes internal constant PREFIX = "qorechain-msg-v1|qorechain-diana|";
    RegistryHarness internal registry;
    bytes32 internal constant DB = keccak256("db");
    bytes internal ownerKey;
    bytes internal writerKey;

    function setUp() public {
        bytes memory code = address(new MockQorePQC()).code;
        vm.etch(PQC_VERIFY, code);
        vm.etch(PQC_KEY_STATUS, code);
        registry = new RegistryHarness();
        ownerKey = _key(1);
        writerKey = _key(2);
    }

    function _key(uint8 seed) internal pure returns (bytes memory key) {
        key = new bytes(2592);
        for (uint256 i = 0; i < 2592; i++) key[i] = bytes1(uint8(uint256(keccak256(abi.encode(seed, i)))));
    }

    function _sig(bytes memory pubkey, bytes memory message) internal pure returns (bytes memory sig) {
        sig = new bytes(4627);
        bytes32 tag = keccak256(abi.encodePacked(keccak256(pubkey), PREFIX, message));
        for (uint256 i = 0; i < 32; i++) sig[i] = tag[i];
    }

    function _commit(uint64 version, uint256 root, uint256 prev, bytes memory key) internal {
        bytes memory sig = _sig(key, registry.commitMessage(DB, version, bytes32(root), bytes32(prev)));
        registry.commit(DB, version, bytes32(root), bytes32(prev), key, sig);
    }

    function _authorise(bytes memory key, bool allowed) internal {
        uint64 nonce = registry.info(DB).writerNonce;
        bytes32 keyHash = keccak256(key);
        registry.setWriter(
            DB, keyHash, allowed, ownerKey, _sig(ownerKey, registry.writerMessage(DB, keyHash, allowed, nonce))
        );
    }

    function testPublicationRequiresRegisteredKeyAndBindsPayload() public {
        bytes32 root = bytes32(uint256(11));
        bytes memory payload = bytes("encrypted delta");
        bytes memory message = registry.commitMessage(DB, 1, root, bytes32(0));
        SieveRegistry.Publication memory p = SieveRegistry.Publication({
            dbKey: DB,
            version: 1,
            stateRoot: root,
            prevRoot: bytes32(0),
            signerAccount: address(this),
            pubkey: ownerKey,
            signature: _sig(ownerKey, message),
            payload: payload,
            payloadSignature: _sig(
                ownerKey,
                abi.encodePacked(message, keccak256(payload), keccak256(abi.encode(new SieveRegistry.WriterGrant[](0))))
            )
        });
        SieveRegistry.WriterGrant[] memory grants = new SieveRegistry.WriterGrant[](0);
        vm.expectRevert(SieveRegistry.UnregisteredSigner.selector);
        registry.publish(p, grants);
        MockQorePQC(PQC_KEY_STATUS).setStatus(address(this), true, 1, ownerKey, true);
        p.payload = bytes("substituted delta");
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.publish(p, grants);
        p.payload = payload;
        registry.publish(p, grants);
        require(registry.rootAt(DB, 1) == root, "anchored");
    }

    function testGenesisAndChain() public {
        _commit(1, 11, 0, ownerKey);
        _commit(2, 22, 11, ownerKey);
        (uint64 version, bytes32 root) = registry.head(DB);
        require(version == 2 && root == bytes32(uint256(22)), "head");
        require(registry.info(DB).ownerKey == keccak256(ownerKey), "owner");
        require(registry.rootAt(DB, 1) == bytes32(uint256(11)), "history");
    }

    function testUnknownDatabaseHeadIsZero() public view {
        (uint64 version, bytes32 root) = registry.head(keccak256("none"));
        require(version == 0 && root == bytes32(0), "empty");
    }

    function testRejectsDuplicateGenesis() public {
        _commit(1, 11, 0, ownerKey);
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 1, bytes32(uint256(99)), bytes32(0)));
        vm.expectRevert(SieveRegistry.AlreadyExists.selector);
        registry.commit(DB, 1, bytes32(uint256(99)), bytes32(0), writerKey, sig);
    }

    function testRejectsRollbackAndFork() public {
        _commit(1, 11, 0, ownerKey);
        _commit(2, 22, 11, ownerKey);
        bytes memory stale = _sig(ownerKey, registry.commitMessage(DB, 2, bytes32(uint256(33)), bytes32(uint256(11))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.StaleVersion.selector, uint64(3), uint64(2)));
        registry.commit(DB, 2, bytes32(uint256(33)), bytes32(uint256(11)), ownerKey, stale);
        bytes memory fork = _sig(ownerKey, registry.commitMessage(DB, 3, bytes32(uint256(33)), bytes32(uint256(11))));
        vm.expectRevert(
            abi.encodeWithSelector(SieveRegistry.BrokenLink.selector, bytes32(uint256(22)), bytes32(uint256(11)))
        );
        registry.commit(DB, 3, bytes32(uint256(33)), bytes32(uint256(11)), ownerKey, fork);
    }

    function testRejectsForgedSignature() public {
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), ownerKey, sig);
    }

    function testSignatureIsBoundToVersionAndLink() public {
        _commit(1, 11, 0, ownerKey);
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(22)), bytes32(uint256(11))));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), ownerKey, sig);
    }

    function testSignatureIsBoundToRegistry() public {
        SieveRegistry other = new SieveRegistry();
        bytes memory sig = _sig(ownerKey, other.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), ownerKey, sig);
    }

    function testRejectsBadKeyLength() public {
        vm.expectRevert(SieveRegistry.BadLength.selector);
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), hex"01", new bytes(4627));
    }

    function testWriterLifecycle() public {
        _commit(1, 11, 0, ownerKey);
        bytes32 writerHash = keccak256(writerKey);
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 2, bytes32(uint256(22)), bytes32(uint256(11))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.NotWriter.selector, writerHash));
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), writerKey, sig);
        _authorise(writerKey, true);
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), writerKey, sig);
        _authorise(writerKey, false);
        bytes memory next = _sig(writerKey, registry.commitMessage(DB, 3, bytes32(uint256(33)), bytes32(uint256(22))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.NotWriter.selector, writerHash));
        registry.commit(DB, 3, bytes32(uint256(33)), bytes32(uint256(22)), writerKey, next);
    }

    function testOnlyOwnerAuthorisesAndCannotBeReplayed() public {
        _commit(1, 11, 0, ownerKey);
        bytes32 writerHash = keccak256(writerKey);
        bytes memory byWriter = _sig(writerKey, registry.writerMessage(DB, writerHash, true, 0));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.setWriter(DB, writerHash, true, writerKey, byWriter);
        bytes memory sig = _sig(ownerKey, registry.writerMessage(DB, writerHash, true, 0));
        registry.setWriter(DB, writerHash, true, ownerKey, sig);
        _authorise(writerKey, false);
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.setWriter(DB, writerHash, true, ownerKey, sig);
    }

    function testOwnerCannotBeRemoved() public {
        _commit(1, 11, 0, ownerKey);
        bytes32 ownerHash = keccak256(ownerKey);
        bytes memory sig = _sig(ownerKey, registry.writerMessage(DB, ownerHash, false, 0));
        vm.expectRevert(SieveRegistry.OwnerIsPermanent.selector);
        registry.setWriter(DB, ownerHash, false, ownerKey, sig);
    }

    function testRegisteredKeyLink() public {
        address account = address(0xBEEF);
        require(!registry.isRegisteredTo(account, ownerKey), "unregistered");
        MockQorePQC(PQC_KEY_STATUS).setStatus(account, true, 1, ownerKey, false);
        require(!registry.isRegisteredTo(account, ownerKey), "unproven");
        MockQorePQC(PQC_KEY_STATUS).setStatus(account, true, 1, ownerKey, true);
        require(registry.isRegisteredTo(account, ownerKey), "registered");
        require(!registry.isRegisteredTo(account, writerKey), "other key");
    }

    function testFuzzCannotSkipVersion(uint64 offset) public {
        uint64 version = 3 + (offset % (type(uint64).max - 2));
        _commit(1, 11, 0, ownerKey);
        bytes32 root = bytes32(uint256(99));
        bytes32 previous = bytes32(uint256(11));
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, version, root, previous));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.StaleVersion.selector, uint64(2), version));
        registry.commit(DB, version, root, previous, ownerKey, sig);
    }

    function testMissingPrecompileReverts() public {
        vm.etch(PQC_VERIFY, hex"");
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.PrecompileUnavailable.selector, PQC_VERIFY));
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), ownerKey, sig);
    }
}
