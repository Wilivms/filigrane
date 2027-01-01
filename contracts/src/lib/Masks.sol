// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint256} from "@fhevm/solidity/lib/FHE.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ANSWER_EVERY, MAX_LENDERS, WATCHES, Answers, Rank, Reader, VaultState} from "../VaultTypes.sol";

/// @title The answer on coverage, for its readers only, without any of them having to ask.
/// @dev To decrypt a private value, an account must name itself to the network that decrypts. A lender who does it just
///      after prices fell shows that it worries. So each reader holds a mask: 256 secret bits that the vault draws and that
///      only this reader can decrypt, once. Each answer is published as one number, where each reader has a place of its own:
///      the answer there is turned over, or not, by one bit of its mask. Anyone can ask for that number, which says nothing
///      to who has no mask, and the question names no account. A bit is never used twice: two answers under the same bit
///      would show whether the vault changed.
library Masks {
    uint256 private constant BITS = 256;
    /// @dev Distance between two places. Nine readers fit in the 256 bits of the number, and never meet.
    uint256 private constant STEP = BITS / (MAX_LENDERS + 1);

    /// @notice A new first-rank lender, and the fund with the first one, receive their masks.
    /// @dev Nobody else is touched: an arrival or a departure asks nothing of the other readers.
    function enter(VaultState storage s, address lender) internal {
        if (s.answers.readers[s.borrower].seat == 0) _seat(s.answers, s.borrower);
        _seat(s.answers, lender);
    }

    /// @notice The lender reads no later answer. Its place is free, and who takes it gets masks of its own.
    function leave(VaultState storage s, address lender) internal {
        s.answers.taken &= ~_place(s.answers.readers[lender].seat);
        delete s.answers.readers[lender];
    }

    function _seat(Answers storage a, address who) private {
        uint8 seat = 1;
        while (a.taken & _place(seat) != 0) seat++;
        a.taken |= _place(seat);
        a.readers[who] = Reader(seat, a.count, _draw(who), _draw(who));
    }

    function _place(uint8 seat) private pure returns (uint16) {
        return uint16(1 << seat);
    }

    function _draw(address who) private returns (euint256) {
        return FHE.allow(FHE.allowThis(FHE.randEuint256()), who);
    }

    /// @notice Publishes an answer under the masks of its readers.
    /// @dev At most one each half hour, sooner in a vault with short delays. Anyone can ask for a check, and would otherwise use the masks up.
    function publish(VaultState storage s, ebool covered) internal {
        Answers storage a = s.answers;
        uint256 every = Math.min(ANSWER_EVERY, s.delays.grace / (WATCHES - 1));
        if (a.taken == 0 || (a.at != 0 && block.timestamp < uint256(a.at) + every)) return;
        address[] storage list = s.lenders[Rank.Senior];
        (euint256 under, uint256 places) = _turn(a, s.borrower);
        for (uint256 i; i < list.length; i++) {
            (euint256 bit, uint256 place) = _turn(a, list[i]);
            under = FHE.xor(under, bit);
            places |= place;
        }
        euint256 plain = FHE.select(covered, FHE.asEuint256(places), FHE.asEuint256(0));
        a.word = FHE.makePubliclyDecryptable(FHE.allowThis(FHE.xor(under, plain)));
        a.checked = covered;
        a.at = uint40(block.timestamp);
        a.count++;
    }

    /// @dev The next bit of the mask of a reader, at its place. After 256 answers comes the mask it received in advance.
    function _turn(Answers storage a, address who) private returns (euint256 bit, uint256 place) {
        Reader storage r = a.readers[who];
        if (a.count - r.from == BITS) {
            (r.mask, r.next, r.from) = (r.next, _draw(who), a.count);
        }
        place = 1 << ((a.count + STEP * r.seat) % BITS);
        bit = FHE.and(r.mask, place);
    }
}
