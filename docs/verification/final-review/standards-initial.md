## Standards

Final read-only review: `git diff 23bf2541877a310d08d7536c370f09106fc52145...6d671bdbfe198f5d62ffa3cc92cc6d7f341f040c` (the validated `main...HEAD` comparison; 60 commits, 769 changed files). Reviewed the commit list, repository standards, prior reviews and fixes, current extraction/bootstrap, narration/scheduling, media lifecycle, launchers, and completed delivery records.

**Findings: 0. Hard documented-standard breaches: 0. Actionable smell judgments: 0. Worst remaining issue within this axis: none.**

- `AGENTS.md`, `docs/agents/*`, and `GLOSSARY.md` are respected: tracking remains local Markdown; `Status` retains its triage meaning while the documented `Execution` field records completion; comments preserve the evidence history. Public product terminology distinguishes auxiliary AI from generating imagery.
- The retained scheduling boundary follows ADR 0001/0002: voice decisions remain separate from time arrangement, picture order stays formula based, and imported whole narration uses the confirmed recording while the existing moving-shot/filler scheduling remains in use. Large inherited modules and guarded compatibility readers alone do not justify redesign against the explicit reuse requirement.
- Rechecked the earlier Standards findings in the committed source: V2 now selects confirmed external audio before synthesis; `run-next.mjs` initializes the application root before Next; FFmpeg duration metadata is retained independently of its bounded diagnostic tail. These are concrete current consumers, not speculative abstractions. The unified owned-process shutdown fix also remains present.
- There is no runtime-source change from reviewed `b85650e` to this candidate in `app`, `components`, `lib`, `desktop`, instrumentation, package configuration, or launch entry points. The final delivery additions distinguish source/build, actual native operations, real media, loopback AI responses, and deferred user model/product acceptance. Historical pending records are explicitly time scoped.

The observed batch-sidebar mismatch remains open for the final integration review and is not closed by this Standards result. Existing verification records were read; no tests, builds, GUI operations, paid calls, or repository edits were performed.
