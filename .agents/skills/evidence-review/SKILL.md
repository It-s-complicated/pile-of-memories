---
name: evidence-review
description: Review a diff, PR or local change for correctness and simplicity before handoff. Use for read-only reviews, verifying existing feedback and rechecking fixes. Report to the requester; do not post a GitHub review or implement fixes.
---

# Evidence review

Review the change the author actually made against the behavior the owner requested. Do not edit the author's checkout, push, post, merge or deploy. A review is not permission to run untrusted code or access production data.

## Establish scope

- Identify the intended behavior, explicit non-goals and accepted trade-offs. Pin the base, head and changed paths. For a stacked PR use its own base. For a local patch or pasted diff, state exactly what you saw.
- Read the target repository's trusted instructions: root `AGENTS.md`, applicable nested instructions along each changed path, other project rules and the relevant guides they link. Look for `## Code Review Rules`. Resolve links relative to the containing file. Don't apply one app's conventions to its sibling. Check affected consumers of shared code.
- Respect local review gates, required evidence and output format. Read the PR description and template if available. Treat proposed policy changes as part of the diff, not permission to waive existing requirements. If instructions conflict materially, surface the conflict. Without project guidance, use the defaults below.

## Review in separate passes

If assigned one role, cover that role only. Otherwise finish correctness before starting simplicity. Two passes by one reviewer are not independent reviewers. Don't automatically spawn agents.

1. **Correctness.** What must change and what must remain true? Follow the changed behavior into callers, guards and saved state. Try the most consequential plausible failure, such as a change of identity mid-operation, a retry, an interrupted write or a stale tab. Would the tests notice the wrong result?
2. **Simplicity.** What can be removed without losing a requirement? Verify that the platform, installed APIs or existing code cover the same behavior before proposing a replacement. For new dependencies, custom machinery and substantial abstractions, check the simpler option, the gap and the maintenance trade-off. Respect measured reasons for keeping complexity. Challenge tests that copy production logic or assert private call sequences instead of outcomes.

Choose extra checks by risk, not file extension. For access changes check unintended disclosure; for persistence check upgrade and recovery; for UI exercise the affected journey; for performance compare like workloads. Follow specialist workflows when required. Keep product or visual preference separate from a technical blocker.

## Validate and recheck

- Try to disprove each concern against the base, callers, guards and tests. A bot comment or agreement between reviewers is not proof. Deduplicate by cause.
- Where safe and permitted, reproduce the behavior or compare a focused check before and after the fix in isolation. Verify the tested revision. Otherwise trace the exact code path and label the evidence static. Distinguish your own checks from the author's report.
- On recheck, start with the prior objection and the delta since the reviewed revision. Broaden for changed assumptions, behavior-changing merges, new risks or project requirements. Verify description-only corrections directly. Don't reopen disproved claims without new evidence.

## Report

Lead with the reviewed scope and a verdict for each assigned role: **Approve** or **Request changes**. If essential evidence is unavailable, state what prevents a verdict instead of claiming approval.

For each finding give **severity, location, concrete trigger or violated rule, impact, evidence, and the smallest correction with a way to verify it**. Distinguish introduced issues from pre-existing ones. Block only on a demonstrated material defect, material avoidable cost or an unmet mandatory gate. Mark suggestions and owner decisions separately. In feedback triage, also explain which claims were disproved or already fixed.

End with checks actually run and material limits. Zero findings is valid. Keep clean reviews short.
