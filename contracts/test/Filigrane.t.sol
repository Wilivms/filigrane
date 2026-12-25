// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {TypedValue} from "@fhevm/forge/TypedValue.sol";
import {EncryptedInput, LibEncryptedInput} from "@fhevm/forge/LibEncryptedInput.sol";
import {console2} from "forge-std/console2.sol";
import {euint64, ebool, externalEuint64} from "encrypted-types/EncryptedTypes.sol";
import {Filigrane} from "../src/Filigrane.sol"; import {JetonTest} from "./JetonTest.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
interface IACL2 { function persistAllowed(bytes32 h, address a) external view returns (bool); }
contract FiligraneTest is TestFhevm {
    using LibEncryptedInput for EncryptedInput; uint64 constant M = 1e6; address constant F = address(0xF0);
    uint256 maxT; uint256 maxP; string nT; string nP; JetonTest cash; JetonTest[3] t; Filigrane c;
    address L1 = address(0x4001); address L2 = address(0x4002); address X1 = address(0x5001); address X2 = address(0x5002); address X3 = address(0x5003); address B1 = address(0x6001); address B2 = address(0x6002);
    function _op(address a, uint64 v) internal { cash.mint(a, v); vm.startPrank(a); cash.setOperator(address(c), type(uint48).max); for (uint256 i; i < 3; i++) t[i].setOperator(address(c), type(uint48).max); vm.stopPrank(); }
    function setUp() public override {
        super.setUp(); cash = new JetonTest("c"); for (uint256 i; i < 3; i++) t[i] = new JetonTest("t");
        IERC7984[3] memory tt = [IERC7984(address(t[0])), IERC7984(address(t[1])), IERC7984(address(t[2]))];
        c = new Filigrane(IERC7984(address(cash)), tt, F, [uint64(100), 100, 100], [100 * M, 100 * M, 100 * M], [200 * M, 200 * M, 200 * M], [uint64(0), 0, 0]);
        _op(F, 1000 * M); for (uint256 i; i < 3; i++) t[i].mint(F, 1000 * M);
        address[7] memory a = [L1, L2, X1, X2, X3, B1, B2]; for (uint256 i; i < 7; i++) _op(a[i], 1000 * M);
        vm.startPrank(F); c.agreer(1, L1); c.agreer(1, L2); c.agreer(2, X1); c.agreer(2, X2); c.agreer(2, X3); vm.stopPrank();
        for (uint256 i; i < 3; i++) { (externalEuint64 h, bytes memory p) = _e(F, 100 * M); _raw("deposer", F, abi.encodeCall(c.deposer, (i, h, p))); }
    }
    function _e(address w, uint64 v) internal returns (externalEuint64, bytes memory) { TypedValue[] memory a = new TypedValue[](1); a[0] = tvUint64(v); EncryptedInput memory e = encryptValues(a, address(c), w); return (e.externalEuint64At(0), e.inputProof()); }
    function _raw(string memory n, address w, bytes memory d) internal { resetHCU(); vm.prank(w); (bool ok, bytes memory r) = address(c).call(d); if (!ok) assembly { revert(add(r, 32), mload(r)) } uint256 g = lastHCU().transaction; uint256 q = lastHCU().maxHandle; assertLt(g, 20_000_000, n); assertLt(q, 5_000_000, n); if (g > maxT) { maxT = g; nT = n; } if (q > maxP) { maxP = q; nP = n; } }
    function _tx(string memory n, address w, bytes4 s, uint64 v) internal { if (s == c.preter.selector) { vm.prank(F); c.autoriser(1, w); } (externalEuint64 h, bytes memory p) = _e(w, v); _raw(n, w, abi.encodeWithSelector(s, h, p)); }
    function _ins(address x, uint8 i, uint64 v) internal { vm.prank(F); c.autoriser(2, x); (externalEuint64 h, bytes memory p) = _e(x, v); _raw("inscrire", x, abi.encodeCall(c.inscrire, (i, h, p))); _raw("preparer", address(this), abi.encodeCall(c.preparer, (x))); _raw("activer", address(this), abi.encodeCall(c.activer, ())); }
    function _remb(uint8 r, address a, uint64 v) internal { (externalEuint64 h, bytes memory p) = _e(F, v); _raw("rembourser", F, abi.encodeCall(c.rembourser, (r, a, h, p))); }
    function _c(address a) internal returns (uint64) { euint64 b = cash.confidentialBalanceOf(a); return euint64.unwrap(b) == bytes32(0) ? 0 : plaintextOf(b); }
    function _d(uint8 r, address a) internal returns (uint64) { return plaintextOf(c.droit(r, a)); }
    function _prets() internal { _tx("preter", L1, c.preter.selector, 100 * M); _tx("preter", L2, c.preter.selector, 50 * M); }
    function _prix(uint64 p) internal { for (uint256 i; i < 3; i++) c.setPrix(i, p); }
    function _couvert() internal returns (bool) { (, ebool b,,) = c.lire(); return plaintextOf(b); }

    address L3 = address(0x4003); address L4 = address(0x4004);
    function _lib(address a) internal { _raw("liberer", a, abi.encodeCall(c.liberer, (a))); }
    function _alerte() internal { _raw("signaler", L1, abi.encodeCall(c.signaler, ())); { (bool o, bytes memory q) = decryptPublicWithSignatures(c.leSignal()); c.alerter(o, q); if (o) return; } vm.warp(block.timestamp + 1 days); _raw("constater", L1, abi.encodeCall(c.constater, ())); (, ebool b,,) = c.lire(); (bool ok, bytes memory pr) = decryptPublicWithSignatures(b); c.trancher(ok, pr); }
    function _part() internal {
        (euint64[4] memory tt,, euint64 m,) = c.lire(); bytes32[] memory h = new bytes32[](4); (h[0], h[1], h[2], h[3]) = (euint64.unwrap(m), euint64.unwrap(tt[1]), euint64.unwrap(tt[2]), euint64.unwrap(tt[3]));
        uint64[4] memory v = [plaintextOf(m), plaintextOf(tt[1]), plaintextOf(tt[2]), plaintextOf(tt[3])]; (, bytes memory pr) = decryptPublicWithSignatures(h); resetHCU(); vm.prank(F); c.partager(v[0], v[1], v[2], v[3], pr);
    }
    function _t(uint8 r, address a) internal { _raw("toucher", a, abi.encodeCall(c.toucher, (r))); }
    function _solde(address a) internal { _raw("solder", a, abi.encodeCall(c.solderOffre, (a))); }
    function _vente(uint64 o1, uint64 o2) internal { vm.startPrank(L1); if (!c.invite(B1)) { c.inviter(B1); c.inviter(B2); } vm.stopPrank(); _tx("offrir", B1, c.offrir.selector, o1); _tx("offrir", B2, c.offrir.selector, o2); vm.warp(block.timestamp + 6 hours); _raw("depouiller", F, abi.encodeCall(c.depouiller, ())); }
    function _K() internal returns (uint64) { (,,, euint64 k) = c.lire(); return plaintextOf(k); }

    // ---- parcours normal
    function test_reserve_nait_avec_le_pret() public { _prets(); _ins(X1, 0, 50 * M); assertEq(_d(2, X1), 40 * M); assertEq(_d(3, X1), 10 * M); assertEq(_c(F), 1190 * M); assertEq(_K(), 10 * M); }
    function test_inscription_refusee_rend_tout() public { _tx("preter", L1, c.preter.selector, 200 * M); _ins(X1, 0, 280 * M); assertEq(_d(2, X1) + _d(3, X1), 0); assertEq(_c(X1), 1000 * M); }
    function test_reserve_rendue_seulement_apres_remboursement() public { _prets(); _ins(X1, 0, 50 * M); _lib(X1); assertEq(_c(X1), 950 * M); _remb(2, X1, 40 * M); _lib(X1); assertEq(_c(X1), 1000 * M); assertEq(_K(), 0); }
    function test_revente_emporte_la_reserve() public { _prets(); _ins(X1, 0, 50 * M); (externalEuint64 h, bytes memory p) = _e(X1, 45 * M); _raw("vendre", X1, abi.encodeCall(c.mettreEnVente, (X2, h, p))); _ach(X2, X1, 45 * M, 50 * M); assertEq(_d(2, X2) + _d(3, X2), 50 * M); assertEq(_d(2, X1) + _d(3, X1), 0); assertEq(_c(X1), 995 * M); }
    // ---- crise
    function test_reserve_evite_la_saisie() public { _prets(); _ins(X1, 0, 50 * M); _prix(64); (bool sans, bool avec) = _deux(); assertFalse(sans); assertTrue(avec); _alerte(); assertEq(c.etat(), 0); _remb(2, X1, 40 * M); assertEq(_d(2, X1), 40 * M); _lib(X1); assertEq(_d(3, X1), 10 * M); }
    function test_seuils_exacts() public { _prets(); _ins(X1, 0, 50 * M); uint8[4] memory p = [66, 67, 62, 63]; for (uint256 i; i < 4; i++) { _prix(p[i]); (bool sans, bool avec) = _deux(); if (i < 2) assertEq(sans, i == 1); else assertEq(avec, i == 3); } }
    function _deux() internal returns (bool sans, bool avec) { uint256 s = vm.snapshotState(); sans = _sans(); vm.revertToState(s); _raw("controler", L1, abi.encodeCall(c.controler, ())); avec = _couvert(); vm.revertToState(s); }
    /// couvert sans la reserve ? un pret de 1 unite au 1er rang ne passe que si oui
    function _sans() internal returns (bool) { uint64 a = _d(1, L1); _tx("preter", L1, c.preter.selector, 1); return _d(1, L1) == a + 1; }
    function test_cascade_complete() public {
        _prets(); _ins(X1, 0, 60 * M); _ins(X2, 1, 30 * M); _prix(40); _alerte(); assertEq(c.etat(), 2); _vente(115 * M, 120 * M); _part(); assertEq(c.etat(), 4);
        _solde(B1); _solde(B2); _t(1, L1); _t(1, L2); _t(3, X1); _t(3, X2); vm.expectRevert(); vm.prank(L1); c.toucher(1);
        assertEq(_c(L1) + _c(L2), 2000 * M - 150 * M + 138 * M); assertEq(_c(B1), 1000 * M); assertEq(_c(B2), 880 * M); assertEq(plaintextOf(t[0].confidentialBalanceOf(B2)), 100 * M); assertLe(_c(address(c)), 5);
    }
    function test_surplus_au_2e_rang_puis_au_fonds() public { _prets(); _ins(X1, 0, 50 * M); _prix(55); _alerte(); assertEq(c.etat(), 2); uint64 f = _c(F); _vente(230 * M, 200 * M); _part(); _solde(B1); _solde(B2); _t(1, L1); _t(1, L2); _t(2, X1); _t(3, X1); assertEq(_c(L1), 1000 * M); assertEq(_c(X1), 1000 * M); assertEq(_c(F) - f, 40 * M); assertLe(_c(address(c)), 5); }
    function test_offre_trop_basse_refusee_et_vente_relancee() public { _prets(); _prix(45); _alerte(); _vente(1 * M, 50 * M); _part(); assertEq(c.etat(), 2); assertEq(c.manche(), 1); assertEq(_c(B1), 1000 * M); assertEq(_c(B2), 1000 * M); _vente(90 * M, 85 * M); _part(); assertEq(c.etat(), 4); _solde(B1); assertEq(_c(B1), 910 * M); }
    function test_vente_sans_acheteur_ne_bloque_pas() public { _prets(); _prix(45); _alerte(); for (uint256 i; i < 5; i++) { vm.warp(block.timestamp + 6 hours); c.depouiller(); } assertEq(c.etat(), 2); assertEq(c.minimum(), 20); _vente(30 * M, 28 * M); _part(); assertEq(c.etat(), 4); }
    function test_argent_en_attente_recupere_apres_defaut() public { _prets(); vm.prank(F); c.autoriser(2, X1); (externalEuint64 h, bytes memory p) = _e(X1, 50 * M); _raw("inscrire", X1, abi.encodeCall(c.inscrire, (0, h, p))); _prix(40); _alerte(); assertEq(c.etat(), 2); c.reprendre(X1); assertEq(_c(X1), 1000 * M); vm.expectRevert(); c.reprendre(X1); }
    function test_seize_offres_tiennent_dans_la_limite() public {
        address[8] memory l = [L1, L2, L3, L4, address(0x4005), address(0x4006), address(0x4007), address(0x4008)]; vm.startPrank(F); for (uint256 i = 2; i < 8; i++) c.agreer(1, l[i]); vm.expectRevert(); c.agreer(1, address(0x4009)); vm.stopPrank();
        _prets(); _prix(45); _alerte(); for (uint160 i; i < 16; i++) { address b = address(0x9000 + i); _op(b, 1000 * M); vm.prank(l[i / 2]); c.inviter(b); _tx("offrir", b, c.offrir.selector, uint64(110 + i) * M); }
        vm.expectRevert(); vm.prank(L1); c.inviter(address(0x9999)); vm.warp(block.timestamp + 6 hours); _raw("depouiller16", F, abi.encodeCall(c.depouiller, ())); _part(); assertEq(c.etat(), 4); assertEq(c.servi(1), 125 * M); console2.log("16 offres : HCU, profondeur", maxT, maxP);
    }
    // ---- exception secrete
    function _quatre() internal { vm.startPrank(F); c.agreer(1, L3); c.agreer(1, L4); vm.stopPrank(); _op(L3, 1000 * M); _op(L4, 1000 * M); _tx("preter", L1, c.preter.selector, 40 * M); _tx("preter", L2, c.preter.selector, 30 * M); _tx("preter", L3, c.preter.selector, 30 * M); _tx("preter", L4, c.preter.selector, 20 * M); }
    function _dem(uint64 pts, uint64 h_) internal { (externalEuint64 h, bytes memory p) = _e(F, h_); _raw("demander", F, abi.encodeCall(c.demander, (pts, h, p))); }
    function _clore() internal returns (bool o) { vm.warp(block.timestamp + 1 days); _raw("clore", L1, abi.encodeCall(c.clore, ())); bytes memory pr; (o, pr) = decryptPublicWithSignatures(c.vote()); c.appliquer(o, pr); while (c.aCrediter() > 0) _raw("crediter", F, abi.encodeCall(c.crediter, ())); }
    function _ach(address b, address v, uint64 mx, uint64 mn) internal { TypedValue[] memory a = new TypedValue[](2); a[0] = tvUint64(mx); a[1] = tvUint64(mn); EncryptedInput memory e = encryptValues(a, address(c), b); _raw("acheter", b, abi.encodeCall(c.acheter, (v, e.externalEuint64At(0), e.externalEuint64At(1), e.inputProof()))); }
    function test_exception_accordee() public { _quatre(); _tx("preter", L1, c.preter.selector, 121 * M); assertEq(_d(1, L1), 40 * M); _dem(5, 100); _tx("v", L1, c.voter.selector, 50); _tx("v", L2, c.voter.selector, 100); _tx("v", L3, c.voter.selector, 80); _tx("v", L4, c.voter.selector, 10); assertTrue(_clore()); assertEq(c.bonus(), 5); _tx("preter", L1, c.preter.selector, 121 * M); assertEq(_d(1, L1), 161_400_000); assertEq(_d(1, L4), 20_200_000); }
    function test_un_refus_ou_un_silence_bloque() public { _quatre(); _dem(5, 100); _tx("v", L1, c.voter.selector, 50); _tx("v", L2, c.voter.selector, 101); _tx("v", L3, c.voter.selector, 80); _tx("v", L4, c.voter.selector, 10); assertFalse(_clore()); vm.warp(block.timestamp + 30 days); _dem(5, 100); _tx("v", L1, c.voter.selector, 50); _tx("v", L2, c.voter.selector, 1); _tx("v", L3, c.voter.selector, 80); assertFalse(_clore()); assertEq(c.bonus(), 0); }
    function test_faux_preteurs_ne_forcent_rien_et_pret_nul_ne_bloque_pas() public { _quatre(); address S1 = address(0x7001); address S2 = address(0x7002); vm.startPrank(F); c.agreer(1, S1); c.agreer(1, S2); vm.stopPrank(); _op(S1, 0); _op(S2, 80 * M); _tx("preter", S2, c.preter.selector, 60 * M); _dem(5, 0); _tx("v", S1, c.voter.selector, 0); _tx("v", S2, c.voter.selector, 0); assertFalse(_clore()); vm.warp(block.timestamp + 30 days); _dem(5, 100); address[4] memory l = [L1, L2, L3, L4]; for (uint256 i; i < 4; i++) _tx("v", l[i], c.voter.selector, 90); _tx("v", S2, c.voter.selector, 0); assertTrue(_clore()); }
    function test_exceptions_plafonnees_et_vote_secret() public {
        _quatre(); address[4] memory l = [L1, L2, L3, L4]; _dem(6, 100); { (externalEuint64 h, bytes memory p) = _e(F, 1); vm.expectRevert(); vm.prank(F); c.demander(1, h, p); }
        for (uint256 i; i < 4; i++) _tx("v", l[i], c.voter.selector, 90); IACL2 acl = IACL2(getFhevmCoprocessorConfigOf(address(c)).acl); bytes32 a = ebool.unwrap(c.vote()); assertFalse(acl.persistAllowed(a, F)); for (uint256 i; i < 4; i++) assertFalse(acl.persistAllowed(a, l[i])); assertTrue(_clore());
        (externalEuint64 h2, bytes memory p2) = _e(F, 100); vm.expectRevert(); vm.prank(F); c.demander(5, h2, p2);
    }
    function test_personne_ne_voit_les_autres() public {
        _prets(); _ins(X1, 0, 50 * M); _ins(X2, 1, 20 * M); IACL2 acl = IACL2(getFhevmCoprocessorConfigOf(address(c)).acl); (euint64[4] memory tt,,, euint64 k) = c.lire(); address[4] memory a = [L1, L2, X1, X2]; uint8[4] memory ra = [1, 1, 2, 2];
        for (uint256 i; i < 4; i++) { assertFalse(acl.persistAllowed(euint64.unwrap(k), a[i])); for (uint256 r = 1; r < 4; r++) assertFalse(acl.persistAllowed(euint64.unwrap(tt[r]), a[i])); for (uint256 j; j < 4; j++) assertEq(acl.persistAllowed(euint64.unwrap(c.droit(ra[j], a[j])), a[i]), i == j); }
    }
    // ---- horloge : le coffre fonctionne chaque jour pendant 31 jours
    function test_horloge_31_jours() public { _prets(); _ins(X1, 0, 50 * M); for (uint256 j; j <= 31; j++) { uint256 s = vm.snapshotState(); vm.warp(block.timestamp + j * 1 days); _remb(1, L1, 10 * M); assertEq(_d(1, L1), 90 * M); _tx("preter", L1, c.preter.selector, 5 * M); assertEq(_d(1, L1), 95 * M); _prix(40); _alerte(); assertEq(c.etat(), 2); _vente(115 * M, 110 * M); _part(); assertEq(c.etat(), 4); vm.revertToState(s); } }

    // ---- attaques trouvees par la relecture
    function test_attaque_prix_change_avant_achat() public { _prets(); _ins(X1, 0, 50 * M); (externalEuint64 h, bytes memory p) = _e(X1, 1000 * M); _raw("vendre", X1, abi.encodeCall(c.mettreEnVente, (X2, h, p))); _ach(X2, X1, 45 * M, 50 * M); assertEq(_c(X2), 1000 * M); assertEq(_d(2, X1), 40 * M); }
    function test_attaque_creance_videe_avant_achat() public { _prets(); _ins(X1, 0, 50 * M); (externalEuint64 h, bytes memory p) = _e(X1, 45 * M); _raw("vendre", X1, abi.encodeCall(c.mettreEnVente, (X2, h, p))); _remb(2, X1, 40 * M); _ach(X2, X1, 45 * M, 50 * M); assertEq(_c(X2), 1000 * M); }
    function test_le_fonds_peut_couvrir_en_cash_sans_favoriser() public {
        _prets(); _prix(60); _raw("controler", L1, abi.encodeCall(c.controler, ())); assertFalse(_couvert()); _remb(1, L1, 50 * M); assertEq(_d(1, L1), 100 * M);
        _tx("renflouer", F, c.renflouer.selector, 6 * M); _raw("controler", L1, abi.encodeCall(c.controler, ())); assertTrue(_couvert()); uint64 a = _c(F); _raw("rc", F, abi.encodeCall(c.reprendreCash, ())); assertEq(_c(F), a); _prix(100); _raw("rc", F, abi.encodeCall(c.reprendreCash, ())); assertEq(_c(F), a + 6 * M);
    }
    function test_cash_du_fonds_entre_dans_la_cascade() public { _prets(); _tx("renflouer", F, c.renflouer.selector, 10 * M); _prix(50); _alerte(); assertEq(c.etat(), 2); _vente(130 * M, 125 * M); _part(); _t(1, L1); _t(1, L2); assertEq(c.servi(1), 140 * M); }
    function test_delai_ne_part_que_sur_un_manque_prouve() public {
        _prets(); vm.expectRevert(); vm.prank(address(0xBAD)); c.signaler(); _alerte(); assertEq(c.premier(), 0); vm.warp(block.timestamp + 30 days); _prix(45); vm.expectRevert(); vm.prank(L1); c.constater();
        _raw("s", L1, abi.encodeCall(c.signaler, ())); (bool o, bytes memory q) = decryptPublicWithSignatures(c.leSignal()); c.alerter(o, q); assertGt(c.premier(), 0); vm.warp(block.timestamp + 4 days); vm.expectRevert(); vm.prank(L1); c.constater();
    }
    function test_vote_impossible_avec_preteurs_vides() public { address[4] memory z = [L1, L2, L3, L4]; vm.startPrank(F); c.agreer(1, L3); c.agreer(1, L4); vm.stopPrank(); _op(L3, 0); _op(L4, 0); _tx("preter", L1, c.preter.selector, 40 * M); _dem(5, 100); for (uint256 i; i < 4; i++) _tx("v", z[i], c.voter.selector, 10); assertFalse(_clore()); (externalEuint64 h, bytes memory p) = _e(F, 90); vm.expectRevert(); vm.prank(F); c.demander(5, h, p); }
    function test_position_exterieure_effacee_apres_remboursement() public { for (uint256 i; i < 4; i++) { _ins(X1, 0, 100 * M); _remb(2, X1, 80 * M); _lib(X1); _raw("effacer", F, abi.encodeCall(c.effacer, (X1, 0))); } _tx("preter", L1, c.preter.selector, 239 * M); assertEq(_d(1, L1), 239 * M); }
    function test_pas_de_sondage_sans_accord() public { _prets(); (externalEuint64 h, bytes memory p) = _e(L1, M); vm.expectRevert(); vm.prank(L1); c.preter(h, p); }
    function test_remboursement_pendant_un_vote() public { _quatre(); _dem(5, 100); _remb(1, L1, 10 * M); assertEq(_d(1, L1), 30 * M); }

    function test_limites_zama_a_8_preteurs() public {
        address[8] memory l = [L1, L2, L3, L4, address(0x4005), address(0x4006), address(0x4007), address(0x4008)]; vm.startPrank(F); for (uint256 i = 2; i < 8; i++) c.agreer(1, l[i]); vm.stopPrank();
        for (uint256 i; i < 8; i++) { if (i > 1) _op(l[i], 1000 * M); _tx("preter", l[i], c.preter.selector, 15 * M); } _dem(5, 100); for (uint256 i; i < 8; i++) _tx("voter", l[i], c.voter.selector, 90); assertTrue(_clore()); assertEq(c.bonus(), 5); for (uint256 i; i < 8; i++) assertEq(_d(1, l[i]), 15_150_000);
        _ins(X1, 0, 20 * M); _ins(X1, 1, 20 * M); _ins(X1, 2, 20 * M); (externalEuint64 h, bytes memory p) = _e(X1, 45 * M); _raw("vendre", X1, abi.encodeCall(c.mettreEnVente, (X2, h, p))); _ach(X2, X1, 45 * M, 60 * M); assertEq(_d(2, X2) + _d(3, X2), 60 * M);
        _remb(2, X2, 48 * M); _lib(X2); for (uint8 i; i < 3; i++) _raw("effacer", F, abi.encodeCall(c.effacer, (X2, i))); assertEq(_c(X2), 1000 * M - 45 * M + 60 * M); console2.log(nT, maxT); console2.log(nP, maxP);
    }

    /// Exemple du README : cinq preteurs, chute de 35 %, puis nouvelle chute.
    function test_exemple_du_readme() public {
        address[5] memory l = [L1, L2, L3, L4, address(0x4005)]; vm.startPrank(F); for (uint256 i = 2; i < 5; i++) c.agreer(1, l[i]); vm.stopPrank();
        for (uint256 i; i < 5; i++) { if (i > 1) _op(l[i], 1000 * M); _tx("preter", l[i], c.preter.selector, 30 * M); } _ins(X1, 0, 50 * M);
        _prix(65); (bool sans, bool avec) = _deux(); assertFalse(sans); assertTrue(avec); _alerte(); assertEq(c.etat(), 0);
        _prix(50); _alerte(); assertEq(c.etat(), 2); _vente(145 * M, 140 * M); _part(); assertEq(c.etat(), 4);
        for (uint256 i; i < 5; i++) { _t(1, l[i]); assertEq(_c(l[i]), 1000 * M); } _t(3, X1); assertEq(_c(X1), 955 * M);
    }

    // ---- suites d'operations au hasard contre un modele en clair
    uint64[3] mQ; uint64[3] mE; uint64 mT1; uint64 mK; mapping(uint8 => mapping(address => uint64)) mD; uint64 pr_;
    function _mv(uint64 x) internal pure returns (uint64) { return 30 * _min(x, 100 * M) + 30 * _min(x, 200 * M) + 20 * _min(x, 800 * M); }
    function _min(uint64 a, uint64 b) internal pure returns (uint64) { return a < b ? a : b; }
    function _mval(uint64[3] memory q, uint64[3] memory e) internal view returns (uint64 v) { for (uint256 i; i < 3; i++) v += (_mv(e[i] + q[i]) - _mv(e[i])) * pr_; }
    function _mok(uint64[3] memory q, uint64[3] memory e, uint64 d) internal view returns (bool) { return _mval(q, e) >= d * 10_000; }
    function testFuzz_modele(uint256 g) public {
        mQ = [100 * M, 100 * M, 100 * M]; pr_ = 100; address[2] memory L = [L1, L2]; address[3] memory X = [X1, X2, X3]; uint256 acceptes;
        for (uint256 n; n < 14; n++) {
            g = uint256(keccak256(abi.encode(g))); uint256 op = g % 8; uint64 x = uint64((g >> 16) % (160 * M)) + 1; uint8 i = uint8((g >> 90) % 3); address l = L[(g >> 100) % 2]; address y = X[(g >> 110) % 3];
            if (op == 0 || op == 1) { _tx("preter", l, c.preter.selector, x); if (x <= 1000 * M && _mok(mQ, mE, mT1 + x)) { uint64 cap = x; mD[1][l] += cap; mT1 += cap; acceptes++; } }
            else if (op == 2 || op == 3) { uint64 d = x; uint64[3] memory e = mE; e[i] += uint64(uint256(d) * 100 / pr_); _ins(y, i, d); if (_mok(mQ, e, mT1)) { mE = e; mD[3][y] += d / 5; mD[2][y] += d - d / 5; mK += d / 5; acceptes++; } }
            else if (op == 4) { (externalEuint64 h, bytes memory p) = _e(F, x); _raw("retirer", F, abi.encodeCall(c.retirer, (i, h, p))); uint64 z = _min(x, mQ[i]); uint64[3] memory q = mQ; q[i] -= z; if (_mok(q, mE, mT1)) { mQ = q; acceptes++; } }
            else if (op == 5) { uint8 r = uint8(1 + (g >> 120) % 2); address a = r == 1 ? l : y; _remb(r, a, x); if (_mok(mQ, mE, mT1)) { uint64 z = _min(x, mD[r][a]); mD[r][a] -= z; if (r == 1) mT1 -= z; } }
            else if (op == 6) { _lib(y); if (mD[2][y] == 0 && _mok(mQ, mE, mT1)) { mK -= mD[3][y]; mD[3][y] = 0; } }
            else { pr_ = uint64(50 + (g >> 130) % 100); _prix(pr_); _raw("controler", L1, abi.encodeCall(c.controler, ())); assertEq(_couvert(), _mval(mQ, mE) + mK * 10_000 >= mT1 * 10_000); }
            for (uint256 k; k < 2; k++) assertEq(_d(1, L[k]), mD[1][L[k]], "rang 1"); for (uint256 k; k < 3; k++) { assertEq(_d(2, X[k]), mD[2][X[k]], "rang 2"); assertEq(_d(3, X[k]), mD[3][X[k]], "reserve"); assertEq(plaintextOf(t[k].confidentialBalanceOf(address(c))), mQ[k], "garantie"); }
            (euint64[4] memory tt,,,) = c.lire(); assertEq(plaintextOf(tt[1]), mT1); assertEq(_K(), mK); assertEq(_c(address(c)), mK, "argent du coffre");
            assertEq(_c(F) + _c(L1) + _c(L2) + _c(X1) + _c(X2) + _c(X3) + _c(address(c)), 6000 * M, "conservation");
        }
        assertLt(maxT, 20_000_000); assertLt(maxP, 5_000_000);
    }
    function test_cout_max() public { _prets(); _ins(X1, 0, 50 * M); _ins(X2, 1, 20 * M); (externalEuint64 h, bytes memory p) = _e(F, M); _raw("retirer", F, abi.encodeCall(c.retirer, (0, h, p))); _remb(1, L1, M); _lib(X1); _prix(40); _alerte(); _vente(110 * M, 100 * M); console2.log(nT, maxT); console2.log(nP, maxP); }
}
