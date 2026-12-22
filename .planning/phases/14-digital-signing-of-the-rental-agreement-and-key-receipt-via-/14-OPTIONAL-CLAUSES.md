# Optional clauses: the mechanism, and the three the owner named

Written 2026-12-22, when the owner asked for optional clauses with the three examples below.

## The mechanism

A clause is a record, not a paragraph of code. Each one carries:

- an id and its text per language (nl, fr, de, en),
- the lease types it can appear in (`residential_short`, `residential_long`,
  `residential_lifetime`, `student`, `commercial`),
- a **verdict per region** (flanders, wallonia, brussels), one of three:
  - `enforceable`: the statute permits it and a court would apply it,
  - `permitted_unenforceable`: it may be printed and often is, but it will not be upheld
    against the tenant; it works as a statement of intent and as support for a nuisance
    claim,
  - `void`: the regional statute forbids this deviation, so the generator **refuses to
    print it** in that configuration,
- a short reason, shown to the landlord next to the toggle, in their own language.

Three properties this has to have, each of which is a way to get it wrong:

1. **The verdict is per region AND per type.** The same sentence can be enforceable in a
   student lease and void in a nine-year lease in the same region. A single global verdict
   per clause would be wrong for most of them.
2. **`void` refuses, it does not warn.** A landlord who is allowed to print a void clause
   over a warning will print it, and a tenant will believe it. SIG-09 requires the refusal.
3. **The verdicts are data the owner approves, not a judgement the code makes.** This file
   records my reading as a starting point. The phase's third owner checkpoint covers it.

## The three clauses the owner named

### 1. Animals forbidden

The owner's own framing: "not legally enforceable but can be included". That matches what I
found. A blanket pet ban in a Belgian residential lease is generally not upheld: it runs
against the tenant's quiet enjoyment and their private and family life, and courts tend to
accept restrictions aimed at nuisance or damage rather than a flat prohibition, especially
for a house with a garden. It is nevertheless written into a great many Belgian leases.

Proposed verdict: `permitted_unenforceable` in all three regions, for every residential and
student type. Reason text shown to the landlord should say plainly that a court is unlikely
to enforce a blanket ban and that a nuisance-and-damage clause is the version that holds.

Open for the owner: whether to also offer the nuisance-and-damage variant as a separate,
`enforceable` clause. I would.

### 2. First year, three months' notice by either party, no indemnity

This one needs splitting in half, because the two halves are not alike.

**The tenant half** (tenant may leave in year one on three months' notice with no
indemnity) is a deviation in the tenant's favour. The Flemish decree is mandatory law
protecting the tenant, so waiving the indemnity the statute would otherwise allow the
landlord to claim is the kind of deviation that holds. For a Flemish nine-year lease the
statutory position is three months' notice at any time with an indemnity of three, two or
one months' rent in years one, two and three; for a Flemish short lease (three years or
less) it is three months' notice with one and a half, one or half a month. A clause waiving
that indemnity is a concession, not a breach.

**The landlord half** (landlord may end the lease in year one on three months' notice) is
the problem. In the Flemish nine-year regime the landlord's exits are enumerated: own
occupation at any time on six months' notice, works at the end of each three-year period on
six months' notice, and no-motive termination at the end of a three-year period against an
indemnity. Year-one termination on three months' notice is not among them. In the Flemish
short-lease regime the landlord cannot terminate early at all. Wallonia and Brussels have
their own equivalents and need checking separately, but the structure is the same: the
landlord's early exits are a closed list.

Proposed handling: offer this as **two clauses**, not one. The tenant-side waiver as
`enforceable`, and the landlord-side early exit as `void` wherever the regional statute does
not grant it, which on my reading is everywhere for residential leases. The generator then
prints the half that holds and refuses the half that does not, instead of printing a
sentence that reads as mutual and is enforceable in one direction only. A landlord who
believes they have a year-one exit and does not is worse off than one who was told no.

**This is the clause I most want a lawyer to confirm before it ships**, and it is the clearest
argument for the owner-approval checkpoint.

### 3. A fixed entity for the ingoing and outgoing inventory, whose finding is final

A plaatsbeschrijving (inventory of fixtures) is mandatory and is drawn up contradictorily
between the parties, normally at shared cost. The parties may appoint a single joint expert
instead of each bringing their own, and they may agree that the expert's finding binds them.
That is a binding third-party decision: it binds the parties contractually, and a court will
normally hold them to it, but it can still be set aside for manifest error or for a
procedurally unfair appraisal. So "final by law" overstates it slightly, and the clause text
should say what it actually does rather than claim it is beyond review, which is SIG-13.

What the clause needs to carry, beyond naming the entity:

- the same entity for the ingoing and the outgoing inventory, which is the point of fixing
  it (a different expert on the way out is how these disputes start),
- who pays, and in what share,
- what happens if that entity is unavailable or has ceased trading when the lease ends,
  which for a nine-year lease is a realistic event,
- the deadline for the ingoing inventory relative to entry into the premises.

Proposed verdict: `enforceable` in all three regions and all types, with the caveat text
above in the clause itself.

## Candidates worth offering alongside these three

Not asked for, listed so discuss-phase has them in front of it rather than inventing them
later: smoking, subletting (already prohibited by statute for student leases, so it would be
`enforceable` as a restatement in some types and redundant in others), garden and
maintenance split, insurance obligation and proof of it, keys and lock changes, the
inventory deadline as a standalone, works and alterations by the tenant, and syndic or
house-rules compliance for an apartment in a co-ownership.
