# G5 geospatial field verification and coverage

On submission details, load **Satellite pixel analysis and change review**.
The imagery uncertainty map shows which 10 m cells have usable imagery in
both dates, one date, or neither. The candidate selector highlights the
connected pixels on the comparison grid. The adjacent table reports cell
counts and the source's reported positional accuracy.

Review and approve a change candidate, then claim the submission's case on
the form's Verification tab. Use **Load field verification** to choose a
published response form and a different collector. The existing backcheck
permissions, case revision, one-open-backcheck limit, inbox and response-linking
workflow apply. The assignment includes an approximate location on the candidate and
imagery dates, asks for independent observations and evidence, and permits
uncertainty or inability to visit. The Fieldwork inbox lets the collector open
the target in a device map app. The signed offline inbox retains the written
coordinates in the assignment instructions.

After the visit, link the collector's submitted form in the review case.
Review the linked response before recording confirmed, refuted or inconclusive
with a reason. The verdict is pinned to the candidate, approval and backcheck,
and the review action is audited. Recording requires an intact, current,
unencrypted response of collected origin. Removed responses no longer expose
their verdicts. Export field verification history to join outcomes to the satellite analysis
by analysis, candidate and approval identifiers. Outcomes are operational
feedback and do not tune thresholds.

On the form's **Verification** tab, load **Satellite coverage by area**. The
map uses the latest finished change analysis for each current published
submission definition. It shows the proportion of usable comparisons in
0.05-degree cells with at least three observations. The table adds failed and
withheld counts, paired-pixel coverage, positional accuracy, age and review
coverage. It returns up to 500 cells and omits individual coordinates and
submission identifiers. The view describes the analysed sample and cannot
measure coverage of places with no observations or population
representativeness. The map can be used without external basemap requests.

Apply the geospatial field verification migration before serving the new
workflows. Rollback preserves tables containing recorded assignments. Live
acceptance requires running Sentinel-2 requests and Collect visits, then
evaluating the method against independent, geographically and temporally
held-out labels before adopting calibrated thresholds.
