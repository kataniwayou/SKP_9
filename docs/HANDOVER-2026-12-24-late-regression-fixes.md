# Handover 2026-12-24 (late): regression fixes and regression 44

Branch `feature/acto`. **Nothing is pushed.** Follows `docs/HANDOVER-2026-12-24-acto-point-roles-built.md`.

## Commits (after f2b5333a)
| Commit | What |
|---|---|
| 507f11af | Top/bottom points grew twice on hover (`scale: 1.3` + the Rotate-era `transform … scale(1.3)`, 1.69x), so the top point's catch zone reached ~20 px into the card and a header grab drew a line. The transform rules are gone. |
| fc974ff0 | `pickEdge` clicks where the line is topmost (an automatic curve into a top point can cross its card's corner). Spec 7 reads Push by its accessible name. |
| 463ce431 | `connectOnClick={false}` (Rule 1: a click on a circle point then a step point made an entry arrow). `.toolbar-arrow` takes no pointer (it hid a picked card's top point). The catch zone grows with its dot again (24 → 31 px hovered, the 11-19 rule; a mid-turn 24 px cap broke handles.spec NEAR). Toolbox reorder keys moved to `aria-keyshortcuts` (no keyboard hints rule, shell.spec). |
| 4a63feb6 | Older specs brought in line: Push by accessible name, Remove always on toolbars, old handle ids (out/tip/back → p0/p0/p6), handles.spec loops every non-input point, create.spec drops the circle-onto-step "no connection" case (by design an entry arrow now), moving.spec compares within 0.01 (Chrome writes `style.transform` to 6 significant digits), entry-cron expects the pick to survive the reload (saved view), drag helpers grab a card a third across (the top point's catch zone is at the middle). |
| (spec 44) | `e2e/regression/44-fresh-workflows.spec.ts`: nothing seeded; toolbox → lines → Push → Postgres points → reload. Fails when either product fix is put back (checked). |

## Verified
- Unit 1442/1442, `tsc -b` clean.
- Headed: 3, 7, 10, 13, 41, 43, 44 pass. Top-level specs fixed one by one: cache, copy-items, create, delete, draft, entry-cron, handles, inspector, moving, rules, save, select, shell pass.
- Not re-run as a whole since these fixes: full `e2e/regression` and full top-level (`e2e/*.spec.ts`, 1.3 h headless).

## Resume here
1. Whole-branch review of `8e1f0124..HEAD` on the most capable model, then one fix wave (handover step 3).
2. Redeploy Acto to dev (only Acto changed since `index-B8TmHVYa.js`; BaseAPI unchanged). Steps in the earlier handover §Resume 4.
3. Open question for the user: a wire dropped on a card's middle takes the top point (nearest), so a wire from beside the card curves over its corner. Should a drop inside a card take the side facing the incoming line?
4. Leftovers unchanged: stale bend fields in `src/api/schema.d.ts` and `openapi/baseapi.v1.json`; the user's own uncommitted `k8s/43-processor-analyst.yaml`, `tools/simulate-approved-feed.py`.
