// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// Filigrane. Un coffre par fonds, trois rangs, tout chiffre :
///  1er rang : preteurs du coffre. Reserve de secours : payee juste apres. 2e rang : prets exterieurs inscrits. Puis le fonds.
///  L'argent et le droit naissent dans la MEME transaction ; les droits de 2e rang se revendent contre paiement, d'un seul geste.
contract Filigrane is ZamaMultiChainConfig {
    uint256 public constant A = 3; uint64 constant MAX = 1e12; // et prix <= 1e4 : aucune somme ne depasse 64 bits
    IERC7984 public immutable cash; address public immutable fonds; address immutable oracle = msg.sender;
    IERC7984[A] public titre; uint64[A] public prix; uint64[A] public s1; uint64[A] public s2; uint64[A] public plancher;
    mapping(uint8 => address[]) public liste; // 1 = preteurs, 2 = exterieurs, 3 = sauveteurs
    mapping(uint8 => mapping(address => bool)) public ok_; mapping(uint8 => mapping(address => euint64)) public droit; mapping(uint8 => mapping(address => bool)) public paye;
    mapping(address => uint8) public actif; // titre finance par le pret exterieur
    euint64[4] internal tot; // totaux par rang
    euint64[A] internal Q; euint64[A] internal ext; euint64[A] internal vExt; euint64 internal K; // K : argent de sauvetage au coffre
    ebool internal couvert; uint64 public premier; uint8 public etat; uint64 public finVente;
    address[] public offreurs; mapping(address => bool) public invite; mapping(address => euint64) public offre; mapping(address => ebool) public gagne; euint64 internal meilleur;
    uint64[4] public servi; uint64[4] public dette;
    struct V { address acheteur; euint64 px; } mapping(address => V) public enVente;

    constructor(IERC7984 c, IERC7984[A] memory t, address f, uint64[A] memory p, uint64[A] memory a, uint64[A] memory b, uint64[A] memory pl) {
        (cash, titre, fonds, prix, s1, s2, plancher) = (c, t, f, p, a, b, pl);
        K = _z(); Kf = _z(); for (uint256 i; i < 4; i++) tot[i] = _z();
        for (uint256 i; i < A; i++) { Q[i] = _z(); ext[i] = _z(); vExt[i] = FHE.allowThis(_v(i, FHE.asEuint64(pl[i]))); }
    }
    modifier ouvert() { require(etat == 0, "ferme"); _; }
    modifier leFonds() { require(msg.sender == fonds); _; }
    function setPrix(uint256 i, uint64 p) external { require(msg.sender == oracle && p > 0 && p <= 1e4); prix[i] = p; }
    function agreer(uint8 r, address a) external leFonds { require((r == 1 || r == 2) && !ok_[r][a] && a != fonds && liste[r].length < 8 && (r == 2 || demande == 0)); ok_[r][a] = true; liste[r].push(a); droit[r][a] = _g(FHE.asEuint64(0), a); if (r == 2) { ok_[3][a] = true; droit[3][a] = _g(FHE.asEuint64(0), a); } }
    function _z() internal returns (euint64) { return FHE.allowThis(FHE.asEuint64(0)); }
    function _g(euint64 x, address a) internal returns (euint64) { FHE.allowThis(x); FHE.allow(x, a); FHE.allow(x, fonds); return x; }
    function _in(IERC7984 t, address de, address vers, euint64 x) internal returns (euint64) { FHE.allowTransient(x, address(t)); return t.confidentialTransferFrom(de, vers, x); }
    function _out(IERC7984 t, address a, euint64 x) internal { FHE.allowTransient(x, address(t)); t.confidentialTransfer(a, x); }

    /// tranches 80 / 50 / 20 %, en centiemes (sans le prix)
    function _v(uint256 i, euint64 x) internal returns (euint64) { return FHE.add(FHE.add(FHE.mul(FHE.min(x, s1[i]), 30), FHE.mul(FHE.min(x, s2[i]), 30)), FHE.mul(FHE.min(x, 4 * s2[i]), 20)); }
    function _total(uint256 i, euint64 q) internal returns (euint64) { return _v(i, FHE.add(FHE.max(ext[i], plancher[i]), q)); }
    /// valeur retenue, en cash x 10 000 (les titres du coffre comptent AU-DESSUS de la position exterieure)
    function _val(euint64[A] memory q) internal returns (euint64 v) {
        for (uint256 i; i < A; i++) { euint64 u = FHE.mul(FHE.sub(_total(i, q[i]), vExt[i]), prix[i]); v = i == 0 ? u : FHE.add(v, u); }
    }
    function _couvre(euint64[A] memory q, euint64 d) internal returns (ebool) { return FHE.ge(_val(q), FHE.mul(d, _seuil())); }
    /// derogation accordee : au plus 10 %
    uint64 public bonus; function _seuil() internal view returns (uint64) { return 100 * (100 - bonus); }
    uint64 public constant RESERVE = 20; // % du pret de 2e rang garde au coffre

    function deposer(uint256 i, externalEuint64 e, bytes calldata p) external leFonds ouvert { Q[i] = _g(FHE.add(Q[i], _in(titre[i], msg.sender, address(this), FHE.min(FHE.fromExternal(e, p), FHE.sub(MAX, Q[i])))), fonds); }
    function retirer(uint256 i, externalEuint64 e, bytes calldata p) external leFonds ouvert {
        euint64 x = FHE.min(FHE.fromExternal(e, p), Q[i]); euint64[A] memory q = Q; q[i] = FHE.sub(q[i], x);
        x = FHE.select(_couvre(q, tot[1]), x, FHE.asEuint64(0)); Q[i] = _g(FHE.sub(Q[i], x), fonds); _out(titre[i], fonds, x);
    }
    /// Le fonds autorise chaque pret, un par un : un preteur ne peut pas sonder la marge a repetition.
    mapping(uint8 => mapping(address => uint8)) public tickets; function autoriser(uint8 r, address a) external leFonds { require(ok_[r][a]); tickets[r][a]++; }
    /// Argent du fonds pose au coffre pour couvrir un manque, au profit de tous dans l'ordre des rangs.
    euint64 internal Kf;
    function renflouer(externalEuint64 e, bytes calldata p) external leFonds ouvert { Kf = _g(FHE.add(Kf, _in(cash, fonds, address(this), FHE.min(FHE.fromExternal(e, p), MAX))), fonds); }
    function reprendreCash() external leFonds ouvert { euint64 x = FHE.select(_couvre(Q, tot[1]), Kf, FHE.asEuint64(0)); Kf = _g(FHE.sub(Kf, x), fonds); _out(cash, fonds, x); }
    function preter(externalEuint64 e, bytes calldata p) external ouvert {
        require(ok_[1][msg.sender] && demande == 0); tickets[1][msg.sender]--; euint64 x = FHE.min(FHE.fromExternal(e, p), MAX);
        x = FHE.select(_couvre(Q, FHE.add(tot[1], x)), x, FHE.asEuint64(0)); _naitre(1, _in(cash, msg.sender, fonds, x));
    }
    function _naitre(uint8 r, euint64 x) internal { droit[r][msg.sender] = _g(FHE.add(droit[r][msg.sender], x), msg.sender); tot[r] = _g(FHE.add(tot[r], x), fonds); }

    /// Inscription d'un pret exterieur, etape 1 : l'argent est mis en attente et la position exterieure augmente.
    mapping(address => euint64) internal attente; mapping(uint8 => mapping(address => euint64)) internal extDe;
    function inscrire(uint8 i, externalEuint64 e, bytes calldata p) external ouvert {
        require(ok_[2][msg.sender] && !FHE.isInitialized(attente[msg.sender]) && i < A, "no"); tickets[2][msg.sender]--; actif[msg.sender] = i;
        attente[msg.sender] = _g(_in(cash, msg.sender, address(this), FHE.min(FHE.fromExternal(e, p), MAX)), msg.sender);
    }
    /// etape 2 : calcul de la nouvelle position exterieure. etape 3 : accepte seulement si le 1er rang reste couvert,
    /// sinon l'argent revient a l'exterieur. L'argent et le droit naissent ensemble, ou rien.
    address public enCours; euint64 internal nE; euint64 internal nV;
    function preparer(address a) external ouvert {
        require(enCours == address(0) && FHE.isInitialized(attente[a])); enCours = a; uint8 i = actif[a];
        nE = FHE.allowThis(FHE.add(ext[i], FHE.mulDiv(attente[a], 100, prix[i]))); nV = FHE.allowThis(_v(i, FHE.max(nE, plancher[i])));
    }
    function activer() external ouvert {
        address a = enCours; require(a != address(0)); enCours = address(0); uint8 i = actif[a]; euint64 x = attente[a]; attente[a] = euint64.wrap(bytes32(0)); euint64 z = FHE.asEuint64(0);
        euint64 v = FHE.mul(FHE.sub(_v(i, FHE.add(FHE.max(nE, plancher[i]), Q[i])), nV), prix[i]);
        for (uint256 j; j < A; j++) if (j != i) v = FHE.add(v, FHE.mul(FHE.sub(_total(j, Q[j]), vExt[j]), prix[j]));
        ebool ok = FHE.ge(v, FHE.mul(tot[1], _seuil())); euint64 pris = FHE.select(ok, x, z);
        euint64 aj = FHE.select(ok, FHE.sub(nE, ext[i]), z); extDe[i][a] = FHE.allowThis(FHE.isInitialized(extDe[i][a]) ? FHE.add(extDe[i][a], aj) : aj); ext[i] = _g(FHE.add(ext[i], aj), fonds); vExt[i] = FHE.allowThis(FHE.select(ok, nV, vExt[i]));
        euint64 res = FHE.div(pris, 100 / RESERVE); euint64 net = FHE.sub(pris, res); K = FHE.allowThis(FHE.add(K, res));
        droit[3][a] = _g(FHE.add(droit[3][a], res), a); tot[3] = _g(FHE.add(tot[3], res), fonds);
        droit[2][a] = _g(FHE.add(droit[2][a], net), a); tot[2] = _g(FHE.add(tot[2], net), fonds);
        _out(cash, fonds, net); _out(cash, a, FHE.sub(x, pris));
    }
    /// Coffre en defaut pendant une inscription : l'argent en attente revient a l'exterieur.
    function reprendre(address a) external { require(etat > 1 && FHE.isInitialized(attente[a])); euint64 x = attente[a]; attente[a] = euint64.wrap(bytes32(0)); _out(cash, a, x); }
    /// Remboursement. Le 2e rang (et les sauveteurs) seulement si le 1er rang reste couvert.
    function rembourser(uint8 r, address a, externalEuint64 e, bytes calldata p) external leFonds ouvert {
        require(r == 1 || r == 2); euint64 x = FHE.min(FHE.fromExternal(e, p), droit[r][a]); x = FHE.select(_couvre(Q, tot[1]), x, FHE.asEuint64(0));
        x = _in(cash, fonds, a, x); droit[r][a] = _g(FHE.sub(droit[r][a], x), a); tot[r] = _g(FHE.sub(tot[r], x), fonds);
    }

    /// La reserve revient a son proprietaire quand son pret est rembourse et que le 1er rang tient sans elle.
    function liberer(address a) external ouvert {
        require(ok_[3][a]); euint64 x = FHE.select(FHE.and(FHE.eq(droit[2][a], 0), _couvre(Q, tot[1])), droit[3][a], FHE.asEuint64(0));
        droit[3][a] = _g(FHE.sub(droit[3][a], x), a); tot[3] = _g(FHE.sub(tot[3], x), fonds); K = FHE.allowThis(FHE.sub(K, x)); _out(cash, a, x);
    }
    /// Pret exterieur rembourse : sa position ne compte plus.
    function effacer(address a, uint8 i) external ouvert { require(enCours == address(0)); euint64 x = FHE.select(FHE.eq(droit[2][a], 0), extDe[i][a], FHE.asEuint64(0)); extDe[i][a] = FHE.allowThis(FHE.sub(extDe[i][a], x)); ext[i] = _g(FHE.sub(ext[i], x), fonds); vExt[i] = FHE.allowThis(_v(i, FHE.max(ext[i], plancher[i]))); }

    // ---- revente d'un droit de 2e rang : droit contre paiement, ou rien
    function mettreEnVente(address acheteur, externalEuint64 e, bytes calldata p) external ouvert { require(ok_[2][msg.sender] && ok_[2][acheteur] && acheteur != msg.sender); euint64 x = FHE.fromExternal(e, p); FHE.allow(droit[2][msg.sender], acheteur); FHE.allow(droit[3][msg.sender], acheteur); enVente[msg.sender] = V(acheteur, x); FHE.allowThis(x); FHE.allow(x, msg.sender); FHE.allow(x, acheteur); }
    function acheter(address vendeur, externalEuint64 eMax, externalEuint64 eMin, bytes calldata p) external ouvert {
        V memory v = enVente[vendeur]; require(v.acheteur == msg.sender); delete enVente[vendeur];
        ebool bon = FHE.and(FHE.le(v.px, FHE.fromExternal(eMax, p)), FHE.ge(FHE.add(droit[2][vendeur], droit[3][vendeur]), FHE.fromExternal(eMin, p)));
        euint64 r = _in(cash, msg.sender, vendeur, FHE.select(bon, v.px, FHE.asEuint64(0))); bon = FHE.and(bon, FHE.eq(r, v.px));
        for (uint8 k = 2; k < 4; k++) { euint64 d = FHE.select(bon, droit[k][vendeur], FHE.asEuint64(0)); droit[k][vendeur] = _g(FHE.sub(droit[k][vendeur], d), vendeur); droit[k][msg.sender] = _g(FHE.add(droit[k][msg.sender], d), msg.sender); } // la reserve suit le pret
        for (uint8 i; i < A; i++) if (FHE.isInitialized(extDe[i][vendeur])) { euint64 d = FHE.select(bon, extDe[i][vendeur], FHE.asEuint64(0)); extDe[i][vendeur] = FHE.allowThis(FHE.sub(extDe[i][vendeur], d)); extDe[i][msg.sender] = FHE.allowThis(FHE.isInitialized(extDe[i][msg.sender]) ? FHE.add(extDe[i][msg.sender], d) : d); }
    }

    // ---- derogation : unanimite secrete. Un faux preteur du fonds ne peut donc rien forcer ; un pret nul ne bloque pas.
    uint64 public demande; uint64 public finVote; euint64 internal hausse; ebool internal accord; uint256 public tour; mapping(uint256 => mapping(address => bool)) public aVote; bool public depouille_;
    function demander(uint64 pts, externalEuint64 h, bytes calldata p) external leFonds ouvert { require(demande == 0 && pts > 0 && pts + bonus <= 10 && liste[1].length >= 4 && (tour == 0 || block.timestamp >= finVote + 30 days), "borne"); demande = pts; tour++; finVote = uint64(block.timestamp + 1 days); hausse = FHE.allowThis(FHE.min(FHE.fromExternal(h, p), 1000)); // en centiemes de %, 10 % au plus
        for (uint256 i; i < liste[1].length; i++) FHE.allow(hausse, liste[1][i]); accord = FHE.allowThis(FHE.asEbool(true)); }
    function voter(externalEuint64 mini, bytes calldata p) external ouvert { require(ok_[1][msg.sender] && demande > 0 && !depouille_ && !aVote[tour][msg.sender] && block.timestamp < finVote, "vote"); aVote[tour][msg.sender] = true; accord = FHE.allowThis(FHE.and(accord, FHE.or(FHE.ge(hausse, FHE.fromExternal(mini, p)), FHE.eq(droit[1][msg.sender], 0)))); }
    function clore() external ouvert { require(demande > 0 && !depouille_ && aCrediter == 0 && block.timestamp >= finVote); depouille_ = true; ebool a = accord; euint64 n = FHE.asEuint64(0); for (uint256 i; i < liste[1].length; i++) { address l = liste[1][i]; ebool nul = FHE.eq(droit[1][l], 0); n = FHE.add(n, FHE.select(nul, FHE.asEuint64(0), FHE.asEuint64(1))); if (!aVote[tour][l]) a = FHE.and(a, nul); } a = FHE.and(a, FHE.ge(n, 4)); accord = FHE.allowThis(a); FHE.makePubliclyDecryptable(accord); }
    function appliquer(bool o, bytes calldata pr) external ouvert { require(depouille_); _verif(ebool.unwrap(accord), abi.encode(o), pr); if (o) aCrediter = liste[1].length; else demande = 0; depouille_ = false; }
    /// L'exception ne prend effet qu'apres avoir credite la prime a chaque preteur.
    uint256 public aCrediter; function crediter() external ouvert { require(aCrediter > 0); address a = liste[1][--aCrediter]; euint64 x = FHE.mulDiv(droit[1][a], hausse, 10_000); droit[1][a] = _g(FHE.add(droit[1][a], x), a); tot[1] = _g(FHE.add(tot[1], x), fonds); if (aCrediter == 0) { bonus += demande; demande = 0; } }
    function vote() external view returns (ebool) { return accord; }

    // ---- alerte, reserve, defaut
    function _tient() internal returns (ebool) { return FHE.ge(FHE.add(_val(Q), FHE.mul(FHE.add(K, Kf), 10_000)), FHE.mul(tot[1], _seuil())); }
    /// La reserve absorbe d'abord : l'alerte ne part que si garanties + reserve ne suffisent plus.
    function controler() external ouvert { couvert = FHE.allowThis(_tient()); FHE.allow(couvert, fonds); for (uint8 r = 1; r < 3; r++) for (uint256 i; i < liste[r].length; i++) FHE.allow(couvert, liste[r][i]); }
    /// Le delai d'un jour ne part que sur un manque PROUVE, et l'alerte expire au bout de 3 jours.
    ebool internal signal; function _libre() internal view returns (bool) { return premier == 0 || block.timestamp > premier + 3 days; }
    function signaler() external ouvert { require(ok_[1][msg.sender] && _libre()); signal = FHE.allowThis(_tient()); FHE.makePubliclyDecryptable(signal); }
    function alerter(bool ok, bytes calldata pr) external ouvert { require(_libre()); _verif(ebool.unwrap(signal), abi.encode(ok), pr); signal = ebool.wrap(bytes32(0)); if (!ok) premier = uint64(block.timestamp); }
    function leSignal() external view returns (ebool) { return signal; }
    function constater() external ouvert { require(ok_[1][msg.sender] && premier != 0 && block.timestamp >= premier + 1 days && block.timestamp <= premier + 3 days); couvert = FHE.allowThis(_tient()); FHE.makePubliclyDecryptable(couvert); etat = 1; }
    function _verif(bytes32 h, bytes memory clair, bytes calldata pr) internal { bytes32[] memory hs = new bytes32[](1); hs[0] = h; FHE.checkSignatures(hs, clair, pr); }
    function trancher(bool ok, bytes calldata pr) external { require(etat == 1); _verif(ebool.unwrap(couvert), abi.encode(ok), pr); if (ok) { etat = 0; premier = 0; } else { etat = 2; finVente = uint64(block.timestamp + 6 hours); } }
    uint8 public manche; mapping(address => uint8) public nInvites; mapping(uint8 => mapping(address => bool)) public aOffert;
    /// part minimale du prix de marche acceptee : 80, 60, 40, puis 20 %
    function minimum() public view returns (uint64) { return 80 - 20 * uint64(manche); }
    function inviter(address a) external { require(ok_[1][msg.sender] && etat == 2 && !invite[a] && nInvites[msg.sender]++ < 2); invite[a] = true; for (uint256 i; i < A; i++) FHE.allow(Q[i], a); }
    function offrir(externalEuint64 e, bytes calldata p) external { require(etat == 2 && invite[msg.sender] && block.timestamp < finVente && !aOffert[manche][msg.sender]); aOffert[manche][msg.sender] = true; euint64 x = FHE.min(FHE.fromExternal(e, p), MAX); euint64 b = FHE.mul(Q[0], prix[0]); for (uint256 i = 1; i < A; i++) b = FHE.add(b, FHE.mul(Q[i], prix[i]));
        x = FHE.select(FHE.ge(FHE.mul(x, 100), FHE.div(FHE.mul(b, minimum()), 100)), x, FHE.asEuint64(0)); offre[msg.sender] = _in(cash, msg.sender, address(this), x); FHE.allowThis(offre[msg.sender]); FHE.allow(offre[msg.sender], msg.sender); offreurs.push(msg.sender); }
    function depouiller() external {
        require(etat == 2 && block.timestamp >= finVente); if (offreurs.length == 0) { _relancer(); return; } etat = 3; euint64 m = offre[offreurs[0]];
        for (uint256 i = 1; i < offreurs.length; i++) m = FHE.max(m, offre[offreurs[i]]);
        ebool pris = FHE.asEbool(false); for (uint256 i; i < offreurs.length; i++) { ebool g = FHE.and(FHE.eq(offre[offreurs[i]], m), FHE.not(pris)); pris = FHE.or(pris, g); gagne[offreurs[i]] = g; FHE.allowThis(g); FHE.allow(g, offreurs[i]); }
        meilleur = FHE.allowThis(FHE.select(FHE.gt(m, 0), FHE.add(m, FHE.add(K, Kf)), FHE.asEuint64(0))); FHE.makePubliclyDecryptable(meilleur); for (uint256 r = 1; r < 4; r++) FHE.makePubliclyDecryptable(tot[r]);
    }
    function _relancer() internal { for (uint256 i; i < offreurs.length; i++) offre[offreurs[i]] = euint64.wrap(bytes32(0)); delete offreurs; if (manche < 3) manche++; etat = 2; finVente = uint64(block.timestamp + 6 hours); }
    /// cascade automatique : 1er rang, sauveteurs, 2e rang, puis le fonds
    function partager(uint64 m, uint64 d1, uint64 d2, uint64 d3, bytes calldata pr) external {
        require(etat == 3); etat = 4; bytes32[] memory h = new bytes32[](4); (h[0], h[1], h[2], h[3]) = (euint64.unwrap(meilleur), euint64.unwrap(tot[1]), euint64.unwrap(tot[2]), euint64.unwrap(tot[3]));
        FHE.checkSignatures(h, abi.encode(m, d1, d2, d3), pr); if (m == 0) { _relancer(); return; } (dette[1], dette[2], dette[3]) = (d1, d2, d3);
        uint64 r = m; servi[1] = r < d1 ? r : d1; r -= servi[1]; servi[3] = r < d3 ? r : d3; r -= servi[3]; servi[2] = r < d2 ? r : d2; r -= servi[2];
        if (r > 0) _out(cash, fonds, FHE.asEuint64(r));
    }
    function toucher(uint8 r) external { require(etat == 4 && ok_[r][msg.sender] && !paye[r][msg.sender] && dette[r] > 0); paye[r][msg.sender] = true; _out(cash, msg.sender, FHE.mulDiv(droit[r][msg.sender], servi[r], dette[r])); }
    function solderOffre(address a) external { require(etat == 4 && FHE.isInitialized(offre[a]) && !paye[0][a]); paye[0][a] = true; _out(cash, a, FHE.select(gagne[a], FHE.asEuint64(0), offre[a])); for (uint256 i; i < A; i++) _out(titre[i], a, FHE.select(gagne[a], Q[i], FHE.asEuint64(0))); }
    function lire() external view returns (euint64[4] memory, ebool, euint64, euint64) { return (tot, couvert, meilleur, K); }
}
