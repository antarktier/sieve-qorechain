// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {SieveRegistry} from "../src/SieveRegistry.sol";
import {PQC_VERIFY, PQC_KEY_STATUS} from "../src/IQorePQC.sol";
import {MockQorePQC} from "./MockQorePQC.sol";

interface Vm {
    function etch(address target, bytes calldata code) external;
    function expectRevert(bytes calldata revertData) external;
    function expectRevert(bytes4 selector) external;
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function addr(uint256 privateKey) external pure returns (address);
}

contract SieveRegistryTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes internal constant PREFIX = "qorechain-msg-v1|qorechain-diana|";
    SieveRegistry internal registry;
    bytes32 internal constant DB = keccak256("db");
    uint256 internal constant OWNER_PK = 0xA11CE;
    uint256 internal constant WRITER_PK = 0xB0B;
    address internal owner;
    address internal writer;
    bytes internal ownerKey;
    bytes internal writerKey;

    function setUp() public {
        bytes memory code = address(new MockQorePQC()).code;
        vm.etch(PQC_VERIFY, code);
        vm.etch(PQC_KEY_STATUS, code);
        registry = new SieveRegistry();
        owner = vm.addr(OWNER_PK);
        writer = vm.addr(WRITER_PK);
        ownerKey = _key(1);
        writerKey = _key(2);
        // Owner has a native QoreChain PQC registration; writer binds a key in the registry.
        MockQorePQC(PQC_KEY_STATUS).setStatus(owner, true, 1, ownerKey, true);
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

    function _commit(uint64 version, bytes32 root, bytes32 prev, address who, bytes memory key) internal {
        bytes memory sig = _sig(key, registry.commitMessage(DB, version, root, prev));
        registry.commit(DB, version, root, prev, who, key, sig);
    }

    function _bindWriter() internal {
        bytes memory message = registry.keyMessage(writer, writerKey);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(message)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(WRITER_PK, digest);
        registry.bindKey(writer, writerKey, _sig(writerKey, message), abi.encodePacked(r, s, v));
    }

    function _authorise(address who, bool allowed) internal {
        uint64 nonce = registry.writerNonce(DB);
        registry.setWriter(DB, who, allowed, ownerKey, _sig(ownerKey, registry.writerMessage(DB, who, allowed, nonce)));
    }

    function testGenesisAndChain() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        _commit(2, bytes32(uint256(22)), bytes32(uint256(11)), owner, ownerKey);
        SieveRegistry.Head memory h = registry.head(DB);
        require(h.version == 2 && h.stateRoot == bytes32(uint256(22)) && h.owner == owner, "head");
        require(registry.rootAt(DB, 1) == bytes32(uint256(11)), "history");
    }

    function testRejectsDuplicateGenesis() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(99)), bytes32(0)));
        vm.expectRevert(SieveRegistry.AlreadyExists.selector);
        registry.commit(DB, 1, bytes32(uint256(99)), bytes32(0), owner, ownerKey, sig);
    }

    function testRejectsRollbackAndFork() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        _commit(2, bytes32(uint256(22)), bytes32(uint256(11)), owner, ownerKey);
        bytes memory stale = _sig(ownerKey, registry.commitMessage(DB, 2, bytes32(uint256(33)), bytes32(uint256(11))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.StaleVersion.selector, uint64(3), uint64(2)));
        registry.commit(DB, 2, bytes32(uint256(33)), bytes32(uint256(11)), owner, ownerKey, stale);
        bytes memory fork = _sig(ownerKey, registry.commitMessage(DB, 3, bytes32(uint256(33)), bytes32(uint256(11))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.BrokenLink.selector, bytes32(uint256(22)), bytes32(uint256(11))));
        registry.commit(DB, 3, bytes32(uint256(33)), bytes32(uint256(11)), owner, ownerKey, fork);
    }

    function testRejectsForgedSignature() public {
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), owner, ownerKey, sig);
    }

    function testRejectsSignatureForOtherVersion() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(22)), bytes32(uint256(11))));
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), owner, ownerKey, sig);
    }

    function testRejectsUnknownKey() public {
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.UnknownKey.selector, writer));
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), writer, writerKey, sig);
    }

    function testUnprovenNativeKeyIsRejected() public {
        MockQorePQC(PQC_KEY_STATUS).setStatus(owner, true, 1, ownerKey, false);
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.UnknownKey.selector, owner));
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), owner, ownerKey, sig);
    }

    function testWriterLifecycle() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        _bindWriter();
        bytes memory sig = _sig(writerKey, registry.commitMessage(DB, 2, bytes32(uint256(22)), bytes32(uint256(11))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.NotWriter.selector, writer));
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), writer, writerKey, sig);
        _authorise(writer, true);
        registry.commit(DB, 2, bytes32(uint256(22)), bytes32(uint256(11)), writer, writerKey, sig);
        _authorise(writer, false);
        bytes memory next = _sig(writerKey, registry.commitMessage(DB, 3, bytes32(uint256(33)), bytes32(uint256(22))));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.NotWriter.selector, writer));
        registry.commit(DB, 3, bytes32(uint256(33)), bytes32(uint256(22)), writer, writerKey, next);
    }

    function testWriterAuthorisationCannotBeReplayed() public {
        _commit(1, bytes32(uint256(11)), bytes32(0), owner, ownerKey);
        bytes memory sig = _sig(ownerKey, registry.writerMessage(DB, writer, true, 0));
        registry.setWriter(DB, writer, true, ownerKey, sig);
        _authorise(writer, false);
        vm.expectRevert(SieveRegistry.BadSignature.selector);
        registry.setWriter(DB, writer, true, ownerKey, sig);
    }

    function testBindKeyNeedsAccountSignature() public {
        bytes memory message = registry.keyMessage(writer, writerKey);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(message)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        vm.expectRevert(SieveRegistry.BadAccountSignature.selector);
        registry.bindKey(writer, writerKey, _sig(writerKey, message), abi.encodePacked(r, s, v));
    }

    function testMissingPrecompileReverts() public {
        vm.etch(PQC_VERIFY, hex"");
        bytes memory sig = _sig(ownerKey, registry.commitMessage(DB, 1, bytes32(uint256(11)), bytes32(0)));
        vm.expectRevert(abi.encodeWithSelector(SieveRegistry.PrecompileUnavailable.selector, PQC_VERIFY));
        registry.commit(DB, 1, bytes32(uint256(11)), bytes32(0), owner, ownerKey, sig);
    }
}
