"""Reproduces the figures quoted in the README. Standard library only: python3 -I research/backtest.py
Prices: Chainlink feeds on BNB Chain, sampled every 6 hours, June 2021 to December 2026 (prices.csv).
"""
import csv, itertools, os, random
rows = list(csv.reader(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "prices.csv"))))
A = rows[0][1:]
S = {a: [float(r[i + 1]) for r in rows[1:]] for i, a in enumerate(A)}
N, STEPS = len(rows) - 1, 30 * 4          # 30-day loans
print("assets", A, "|", rows[1][0], "to", rows[-1][0])

def shared_vs_separate(names=("BTC", "ETH", "BNB"), loans=3, gap=40, ltv=.6, seizure=.85, trials=6000):
    """Loans made `gap` steps apart (40 = 10 days). Every lender holds the same mix, worth the same share of its loan on
    the day it lends. Separate: each slice covers its own loan. Shared: all the slices cover all the loans."""
    r = random.Random(1); alone = pooled = 0
    for _ in range(trials):
        i = r.randrange(N - gap * (loans - 1) - STEPS - 1); start = [i + k * gap for k in range(loans)]; a = p = False
        for t in range(i + 1, start[-1] + STEPS + 1):
            v = [sum(S[n][t] / S[n][s] for n in names) / len(names) for s in start if s <= t]
            a = a or any(ltv / x >= seizure for x in v); p = p or ltv * len(v) / sum(v) >= seizure
        alone += a; pooled += p
    return 100 * alone / trials, 100 * pooled / trials

def reserve(share, slippage=.05):
    """Share of alerts that still end in a sale. Second-rank loans = 50 % of first rank.
    The fund never tops up. Loan limits are set on one half of the data and tested on the other."""
    cut = N // 2; low = lambda a, i: min(S[a][i + 1:i + STEPS + 1]) / S[a][i]
    for name, cal, tst in (("Jun 2021 - Mar 2024", range(cut, N - STEPS - 1, 4), range(0, cut - STEPS, 3)),
                           ("Mar 2024 - Dec 2026", range(0, cut - STEPS, 4), range(cut, N - STEPS - 1, 3))):
        L = {a: .85 * sorted(low(a, i) for i in cal)[int(.05 * len(cal))] for a in A}
        alerts = sales = 0; back = 0.0
        for t in itertools.combinations(A, 3):
            d = sum(L[x] for x in t); X = .5 * d; R = share * X
            for i in tst:
                alert, end = False, None
                for j in range(1, STEPS + 1):
                    b = sum(S[x][i + j] / S[x][i] for x in t); alert = alert or .85 * b <= d
                    if .85 * b + R <= d: end = b * (1 - slippage) + R; break
                if alert:
                    alerts += 1; sales += end is not None; back += 1 if end is None else min(X, max(0, end - d)) / X
        print(f"  {name}: reserve {share:.0%} -> {sales / alerts:.0%} of alerts end in a sale, second rank recovers {back / alerts:.0%}")

def haircuts():
    """First haircut tier of each asset: what it was still worth at its worst within 48 hours, 99.9% of the time.
    48 hours cover the 1-day grace period, the proofs and a 6-hour sale round."""
    for a in ("BTC", "ETH", "BNB"):
        worst = sorted(min(S[a][i + 1:i + 9]) / S[a][i] for i in range(N - 8))
        print(f"  {a}: worst value within 48 hours, 99.9% of the time: {worst[int(.001 * len(worst))]:.2f}")

if __name__ == "__main__":
    a, p = shared_vs_separate(); print(f"30-day periods with at least one seizure: separate lenders {a:.1f} %, shared vault {p:.1f} %")
    reserve(0); reserve(.2)
    print("haircuts"); haircuts()
