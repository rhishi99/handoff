Commit: feat: stats show token share and estimated cost

Build section "T3 - `handoff stats` shows where tokens and money go" of `docs/plans/v0.2.0.md`, except the comparison
with real transcripts: do not read real transcripts. The owner does that check before release.
Use the price table in the plan. If `.harness/chain/verified-docs.md` marks a row `different`, keep the plan value and
list the row in your final lines, so a person can decide.
Put no measured numbers in the README. Describe the new columns only. Test costs against hand-computed values, model id
matching (`claude-opus-5` against `claude-opus-5-6`, date suffixes), both Haiku 5.5 price tiers, and unknown models.
Add changelog lines under the unreleased 0.2.0 heading.
