# Terminal design

The terminal is a database workbench for operators and developers. Energy, rhythm and motion use the calm setting. The shared Recall/Hyge kit supplies surfaces, squircles, spacing and native text hierarchy. Sieve's petrol-teal accent distinguishes interactions and selected state without competing with the data.

| Standard                                                        | Decision                                                                                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nielsen heuristics and ISO 9241-110                             | Scope actions to the active database and collection. Show verified, pending and rejected states where they affect a decision. Confirm destructive operations. |
| ISO 9241-11/-112/-210/-220 and ISO/IEC 25010                    | Keep record work, access, history and performance in named views. Verify tasks end to end at desktop and mobile widths.                                       |
| GOV.UK, Federal Plain Language, 18F, Microsoft and Google style | Use action labels such as “Run verified query” and “Grant access.” Start errors with the failed operation and identify the input to correct.                  |
| WCAG 2.2 AA, WAI-ARIA APG, W3C and BBC mobile accessibility     | Use labelled controls, keyboard-operable Base UI selects, visible focus, semantic tables, focusable horizontal table regions and a mobile navigation layout.  |
| W3C i18n                                                        | Use locale formatting for counts, dates and performance metrics. Normalize keyword comparisons in the engine.                                                 |
| Apple HIG, Material 3 and NN/g visual hierarchy                 | Use surface contrast and compact, consistent controls. Place detailed hashes and proof metadata after the user-visible result.                                |

Playwright checks both themes at 1,440 and 390 CSS pixels and runs axe on the rendered views. Measurements in **Performance** come from actual operations in the browser and actual replayed storage. The chart omits empty data.
