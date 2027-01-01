// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {State} from "../VaultTypes.sol";

/// @notice Every custom error of a vault. None depends on an encrypted value.
interface IVaultErrors {
    error InvalidConfig();
    error NotBorrower();
    error NotLender();
    error NotAllowed();
    error WrongState(State current);
    error InvalidRank();
    error InvalidAddress();
    error AlreadyAdmitted();
    error TooManyLenders();
    error TooManyLoans();
    error InvalidAsset();
    error InvalidDate();
    error TermsUnavailable();
    error DifferentTerms(uint40 openDue, uint8 openAsset);
    error StalePrice(uint256 asset);
    error PriceTooLow(uint256 asset);
    error ExceptionInProgress();
    error NoVoteInProgress();
    error InvalidPoints();
    error NotEnoughLenders();
    error AlreadyVoted();
    error TooEarly(uint256 availableAt);
    error TooLate();
    error NothingToProve();
    error NoAlarm();
    error NotAccepted();
    error NotDue();
    error NotEmpty();
    error AlreadyInvited();
    error NoInviteLeft();
    error NotInvited();
    error AlreadyBid();
    error NothingToCollect();
    error NoOffer();
    error TenderInProgress();
    error NoTender();
    /// @dev The cash token refuses every payment to this lender.
    error Blocked();
}
