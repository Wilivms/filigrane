// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ANSWER_EVERY, Reader} from "../src/VaultTypes.sol";
import "./utils/VaultTest.sol";

/// @dev The answers on coverage that everyone can decrypt and that only their readers understand. See `Masks`.
contract MasksTest is VaultTest {
    /// Masks that were used at a place: a second use would compare two answers.
    mapping(bytes32 => uint256) internal spent;

    function _senior(uint256 i) internal pure returns (address) {
        return address(uint160(0x4001 + i));
    }

    function _check() internal {
        _send("checkCoverage", OUTSIDER, abi.encodeCall(vault.checkCoverage, ()));
    }

    function _later() internal {
        vm.warp(block.timestamp + ANSWER_EVERY);
    }

    function _reader(address who) internal view returns (Reader memory r) {
        (,,,, address[] memory all, Reader[] memory list) = vault.publishedAnswer();
        for (uint256 i; i < all.length; i++) {
            if (all[i] == who) return list[i];
        }
    }

    function _word() internal returns (uint256) {
        (,,, euint256 word,,) = vault.publishedAnswer();
        return plaintextOf(word);
    }

    function _full() internal {
        for (uint256 i; i < 8; i++) {
            _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, _senior(i))));
        }
    }

    function test_every_reader_learns_each_answer_and_the_others_nothing() public {
        _twoLoans();
        int256[4] memory prices = [int256(100), 45, 44, 100];
        for (uint256 k; k < 4; k++) {
            _setPrice(prices[k]);
            uint8 expected = _holds() ? 1 : 2;
            assertEq(expected, k % 3 == 0 ? 1 : 2);
            assertEq(_told(FUND), expected);
            assertEq(_told(L1), expected);
            assertEq(_told(L2), expected);
            assertEq(_told(X1), 0);
            _later();
        }
    }

    /// The published number can be decrypted by anyone. A mask, by its reader alone: not by the fund, nor by another lender.
    function test_who_can_decrypt_the_masks() public {
        _full();
        _check();
        (,, ebool checked, euint256 word, address[] memory who, Reader[] memory r) = vault.publishedAnswer();
        assertEq(ebool.unwrap(checked), ebool.unwrap(vault.coverage()));
        assertTrue(_acl().isAllowedForDecryption(euint256.unwrap(word)));
        assertEq(who.length, 9);
        uint256 seats;
        for (uint256 i; i < 9; i++) {
            bytes32[2] memory masks = [euint256.unwrap(r[i].mask), euint256.unwrap(r[i].next)];
            assertEq(seats & (1 << r[i].seat), 0, "one place each");
            seats |= 1 << r[i].seat;
            for (uint256 m; m < 2; m++) {
                assertFalse(_acl().isAllowedForDecryption(masks[m]));
                for (uint256 j; j < 9; j++) {
                    assertEq(_acl().persistAllowed(masks[m], who[j]), i == j);
                }
                assertFalse(_acl().persistAllowed(masks[m], OUTSIDER));
                assertFalse(_acl().persistAllowed(masks[m], X1));
            }
        }
    }

    /// Outside the places of its readers the number holds only zeros, so it says nothing more than who reads, which is public.
    function test_the_number_holds_nothing_else() public {
        _twoLoans();
        for (uint256 k; k < 20; k++) {
            _check();
            (uint40 count,,,,, Reader[] memory r) = vault.publishedAnswer();
            uint256 places;
            for (uint256 i; i < r.length; i++) {
                places |= 1 << ((count - 1 + 28 * uint256(r[i].seat)) % 256);
            }
            assertEq(_word() & ~places, 0);
            _later();
        }
    }

    /// For 600 answers: no bit of a mask serves twice, and the second mask, given in advance, takes over from the first.
    function test_no_bit_serves_twice() public {
        _twoLoans();
        bytes32 first = euint256.unwrap(_reader(L1).mask);
        bytes32 second = euint256.unwrap(_reader(L1).next);
        address[3] memory who = [FUND, L1, L2];
        for (uint256 k; k < 600; k++) {
            _check();
            for (uint256 i; i < 3; i++) {
                Reader memory r = _reader(who[i]);
                uint256 place = 1 << ((k + 28 * uint256(r.seat)) % 256);
                assertEq(spent[euint256.unwrap(r.mask)] & place, 0);
                spent[euint256.unwrap(r.mask)] |= place;
                if (k % 50 == 0 || k == 255 || k == 256) assertEq(_told(who[i]), 1);
            }
            if (k == 255) assertEq(euint256.unwrap(_reader(L1).mask), first);
            if (k == 256) assertEq(euint256.unwrap(_reader(L1).mask), second);
            _later();
        }
        assertEq(spent[first], type(uint256).max);
    }

    /// Anyone can ask for a check. Asked again and again, it does not use the masks up.
    function test_attack_checks_that_use_the_masks_up() public {
        _twoLoans();
        _check();
        uint256 word = _word();
        for (uint256 k; k < 5; k++) {
            _check();
            assertEq(_word(), word);
        }
        (uint40 count,,,,,) = vault.publishedAnswer();
        assertEq(count, 1);
        vm.warp(block.timestamp + ANSWER_EVERY - 1);
        _check();
        (count,,,,,) = vault.publishedAnswer();
        assertEq(count, 1);
        vm.warp(block.timestamp + 1);
        _check();
        (count,,,,,) = vault.publishedAnswer();
        assertEq(count, 2);
    }

    /// In a vault with short delays an answer does not stay behind for many grace periods: a third of one at most.
    function test_a_vault_with_short_delays_publishes_sooner() public {
        Delays memory d = _delays();
        d.grace = 3 minutes;
        factory = new FiligraneFactory(cash, _assets(), d);
        vm.prank(FUND);
        vault = FiligraneVault(factory.createVault(true));
        _full();
        _check();
        (uint40 first,,,,,) = vault.publishedAnswer();
        vm.warp(block.timestamp + 59);
        _check();
        (uint40 count,,,,,) = vault.publishedAnswer();
        assertEq(count, first);
        vm.warp(block.timestamp + 1);
        _check();
        (count,,,,,) = vault.publishedAnswer();
        assertEq(count, first + 1);
    }

    /// A lender who leaves reads no later answer, and the one who takes its place reads no earlier one. The others keep their masks.
    function test_attack_a_lender_who_left_and_one_who_arrives() public {
        _fourLoans();
        _check();
        Reader memory gone = _reader(L1);
        Reader memory stays = _reader(L2);
        _repay(Rank.Senior, L1, ALL);
        _close(Rank.Senior, L1);
        assertEq(_reader(L1).seat, 0);
        _later();
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, _senior(5))));
        Reader memory new_ = _reader(_senior(5));
        assertEq(new_.seat, gone.seat);
        assertEq(_told(_senior(5)), 0, "not the answer before it came");
        assertTrue(euint256.unwrap(new_.mask) != euint256.unwrap(gone.mask));
        assertFalse(_acl().persistAllowed(euint256.unwrap(new_.mask), L1));
        assertEq(euint256.unwrap(_reader(L2).mask), euint256.unwrap(stays.mask));
        assertEq(_reader(L2).from, stays.from);
        _check();
        assertEq(_told(_senior(5)), 1);
        assertEq(_told(L2), 1);
        assertEq(_told(L3), 1);
        assertEq(_told(L1), 0);
        assertFalse(_acl().persistAllowed(ebool.unwrap(vault.coverage()), L1));
        // Back again: new masks, not the old ones.
        _send("admitLender", FUND, abi.encodeCall(vault.admitLender, (Rank.Senior, L1)));
        assertTrue(euint256.unwrap(_reader(L1).mask) != euint256.unwrap(gone.mask));
    }

    /// Every seat is taken and every mask ends at the same check: the heaviest one there is.
    function test_limits_when_nine_masks_end_together() public {
        _full();
        for (uint256 k; k < 256; k++) {
            _check();
            _later();
        }
        uint256 usual = peakTx;
        delete peakTx;
        delete peakDepth;
        bytes32 before = euint256.unwrap(_reader(FUND).mask);
        _check();
        assertTrue(euint256.unwrap(_reader(FUND).mask) != before);
        for (uint256 i; i < 8; i++) {
            assertEq(_told(_senior(i)), 1);
        }
        assertLe(peakTx, HCU_TX);
        emit log_named_uint("HCU of the checks before", usual);
        emit log_named_uint("HCU", peakTx);
        emit log_named_uint("depth", peakDepth);
        emit log_named_uint("gas", costs["checkCoverage"][2]);
    }

    /// A vault without a first-rank lender has nobody to tell.
    function test_no_reader_no_number() public {
        _check();
        (uint40 count,,, euint256 word,,) = vault.publishedAnswer();
        assertEq(count, 0);
        assertEq(euint256.unwrap(word), 0);
        assertEq(_told(FUND), 0);
    }
}
