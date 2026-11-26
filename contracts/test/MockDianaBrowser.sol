// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {MockQorePQC} from "./MockQorePQC.sol";

/// @dev Browser tests only. The browser and SDK still sign and verify actual ML-DSA-87 signatures.
contract MockDianaBrowser is MockQorePQC {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata)
        external
        pure
        override
        returns (bool)
    {
        return pubkey.length == 2592 && signature.length == 4627;
    }
}
