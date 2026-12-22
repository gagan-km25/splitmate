# Settlement Algorithm

Implementation: `backend/src/services/settlement.js` — `computeGroupBalances` (lines 15-62) and `suggestTransfers` (lines 64-94). Exposed at `GET /api/groups/:groupId/balances` and the identical singular alias `GET /api/groups/:groupId/settlement`.

## 1. Net balances

For every user ever involved in a group (current members always, former members only if legacy rows exist):

```
balance(u) = Σ expenses paid by u
           − Σ splits owed by u
           − Σ settlements received by u
           + Σ settlements sent by u
```

- Positive ⇒ the group owes this user (creditor).
- Negative ⇒ this user owes the group (debtor).
- A recorded settlement transfers real money, so it shrinks both sides toward zero: the sender's debt drops (`+amount`), the receiver's claim drops (`−amount`).

All four sums are integer `SUM(...)` aggregates over integer paise columns; `assertSafeSum` rejects any non-safe-integer result, and the function **throws if the balances do not sum to exactly 0** (runtime conservation invariant, settlement.js:57-60). This formula is why the API can block removal of a member with a non-zero balance (`routes/groups.js`): leaving at −7000 paise would strand ₹70 of debt on someone with no access to the group.

## 2. Greedy min-cash-flow (largest debtor ↔ largest creditor)

```
debtors   := balances < 0, sorted ascending (most negative first), ties by ascending user_id
creditors := balances > 0, sorted descending (largest first),  ties by ascending user_id
while both lists non-empty:
    amount := min(−debtors[i], creditors[j])
    emit transfer debtors[i] → creditors[j] of `amount`
    add amount to debtors[i]; subtract amount from creditors[j]
    advance i when debtors[i] hits 0, advance j when creditors[j] hits 0
```

Determinism: the tie-breaks make the output a pure function of the balances, so identical data always yields byte-identical plans (asserted by `audit.test.js › remainder determinism`).

### Worked example (assignment scenario)

Expenses:
- **A** paid ₹300.00, split equally among **A, B, C** → each owes ₹100.00.
- **B** paid ₹60.00, split equally among **B, C** → each owes ₹30.00.

| User | paid | owed | balance |
|---|---|---|---|
| A | 30000 | 10000 | **+20000** (+₹200.00) |
| B | 6000 | 10000 + 3000 = 13000 | **−7000** (−₹70.00) |
| C | 0 | 10000 + 3000 = 13000 | **−13000** (−₹130.00) |
| Σ | 36000 | 36000 | **0 ✓** |

Greedy run (paise): debtors `[C −13000, B −7000]`, creditors `[A +20000]`:

1. C → A **13000** (C zeroed)
2. B → A **7000** (B zeroed, A zeroed)

**2 transfers, not 3** — that is the whole point of netting before settling: the naive "everyone pays everyone back" plan has up to 6 edges.

> Note on the assignment's printed figures (A +200, B −80, C −120): those correspond to B's ₹60.00 being shared **40/20** rather than equally. SplitMate computes the equal split honestly (−70/−130) and also has a test asserting the 40/20 exact-split variant produces exactly −80/−120 with the 2-transfer plan B→A 80, C→A 120 (`audit.test.js › exact-split variant`). Either way the plan has exactly 2 transfers.

## 3. Complexity

With `n` non-zero balances:

- Netting: four grouped `SUM` queries — O(rows) with the indexes above.
- Sorting: O(n log n).
- Loop: each iteration zeroes at least one party, so at most `n − 1` transfers are emitted → O(n).

Total: **O(n log n)** time, O(n) space. The output is never larger than `n − 1` transfers.

## 4. Limitation — greedy is optimal *per pairing step*, not globally; the true optimum is NP-hard

Greedy always **settles correctly** (everyone ends at exactly zero) and always uses **≤ n − 1** transfers. It does **not** always produce the provably *minimum number of transfers*, because that problem is NP-hard: minimizing transactions is equivalent to partitioning the balance set into a maximum number of zero-sum subsets (each zero-sum subset of size k can be settled internally in k − 1 transfers, and finding the best such partition contains SUBSET-SUM).

### Counterexample

Balances: **A +8, B −4, C −4, D +6, E −6** (paise; sums to 0 ✓).

Greedy (largest creditor first): debtors `[E −6, B −4, C −4]`, creditors `[A +8, D +6]`:

1. E → A **6**
2. B → D **4**
3. C → A **2**
4. C → D **2**

→ **4 transfers**. But the balances contain two zero-sum blocks — `{A +8, B −4, C −4}` and `{D +6, E −6}` — and settling each block internally gives:

1. B → A **4**
2. C → A **4**
3. E → D **6**

→ **3 transfers**, which is optimal (no two balances are equal-and-opposite, so no single transfer can zero two parties; ≥3 is a lower bound since 5 non-zero parties need at least ⌈5/2⌉ = 3 edges and no 3-edge pairing exists).

Greedy's first move — pairing the biggest debtor (−6) with the biggest creditor (+8) — bridges the two blocks and costs an extra transfer. Finding the block structure that would have avoided this is exactly the NP-hard part, so SplitMate ships the deterministic greedy plan and documents this gap honestly rather than attempting an exponential search. In practice the plans are almost always minimal (≤ n − 1 and usually fewer), and every emitted transfer is guaranteed correct and conservation-exact.

## 5. Recording a settlement

`POST /api/groups/:groupId/settlements` writes one `settlements` row (`from_user_id`, `to_user_id`, `amount_paise > 0`, both current members, self-transfer rejected). Balances need no recomputation step — they are derived from the ledger on every read, so recording (or deleting, for the creator/admins) a settlement moves both balances immediately. `BalancesTab.jsx` pre-fills the settle-up modal from the suggested plan, and the UI's KPI cards recompute from `GET /balances`.
