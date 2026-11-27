# Curriculum recheck — golden fixtures (2026-11-22)

Built by hand from the local PDFs in `docs/kicd/` using the DEC-061 layout-aware
extractor. No web research and no external service was used. A design that fails
a structural check is flagged for review, not blocked from the review screen.

## Golden fixtures

| Fixture | PDF | Strands | Sub-strands | Lessons | Outcomes | Printed-page offset |
|---|---|---:|---:|---:|---:|---:|
| `tests/fixtures/kicd/grade9-agriculture.json` | `GRADE-9-AGRICULTURE-NUTRITION-1.pdf` | 4 | 10 | 120 | 33 | 9 |
| `tests/fixtures/kicd/grade4-agriculture.json` | `GRADE-4-AGRICULTURE-NUTRITION.pdf` | 4 | 12 | — | 36 | 9 |
| `tests/fixtures/kicd/grade8-creative-arts.json` | `GRADE 8 CREATIVE ARTS _ SPORTS.pdf` | 3 | 8 | 114 | 39 | 9 |

The Grade 9 lesson counts are 12, 11, 12, 14, 10, 14, 9, 12, 13, 13 = **120**
(PDF pp. 10–29); 4 lessons/week is stated on PDF p.6. Appendix 2 is on PDF
pp. 34–35 and is applied to every sub-strand in its strand, flagged
`strand_level` (DEFAULT-IN-USE). The body name is canonical; the summary name is
kept as a variant for 1.2, 3.2 and 4.2 (DEFAULT-IN-USE).

## Grade 9 name variants (body name canonical)

| Number | Body name used | Summary/TOC name kept as variant | PDF page |
|---|---|---|---:|
| 1.2 | Conserving Leftover Foods | Conserving leftover feed | 12 |
| 3.2 | Disinfecting Clothing and Household Articles | Disinfecting household articles | 24 |
| 4.2 | Homemade Sun Dryer | Homemade sun dryier | 29 |

## Grade 8 Creative Arts — defects found (review flag, not a block)

1. `strand_order_2_1_3` — strands are recognised in the order 2.0, 1.0, 3.0.
2. `strand_2_title_contains_sub_strand_2.1` — the strand 2.0 title reads
   "Creating and Performing in Creative Arts and Sports 2.1. Composing rhythm".
3. `strand_1_has_no_sub_strands` — strand 1.0 has zero recognised sub-strands.
4. `sub_strand_numbers_2.1_and_2.3_missing` — numbering jumps 2.2 → 2.4.
5. `appendix_2_not_found` — no Appendix 2 lists were recognised in this PDF.
6. Outcome total is 39 across 8 sub-strands; uneven counts need a hand check.

Each defect is stored as a named structural check with a reason, shown on the
review screen beside the node's page and highlighted region.

## Imported-scheme cross-check (local DB, 2026-11-24)

The golden fixtures above come from the local **PDFs** and remain unchanged. A
separate set of numbers comes from the **CSV schemes actually imported** into the
local database (`curriculum_schemes` + `curriculum_lessons`); these are recorded
in `CURRICULUM_SOURCES.md` and are not evidence about a PDF.

| Source | Grade / subject | Lessons | Distinct strands | Distinct sub-strands |
|---|---|---:|---:|---:|
| `grade1-cre-all-terms-schemes-of-work-v2.csv` | 1 Christian Religious Education (active) | 99 | 8 | 20 |
| `grade-2.csv` | 2 Christian Religious Education Activities | 90 | 23 | 23 |
| `grade-2.csv` | 2 Creative Activities | 224 | 15 | 15 |
| `grade-2.csv` | 2 English Language Activities | 150 | 62 | 75 |
| `grade-2.csv` | 2 Environmental Activities | 120 | 12 | 12 |
| `grade-2.csv` | 2 Indigenous Languages | 60 | 15 | 15 |
| `grade-2.csv` | 2 Kiswahili Language Activities | 120 | 40 | 40 |
| `grade-2.csv` | 2 Mathematical Activities | 150 | 14 | 14 |
| **Total** | 8 imported schemes | **1,013** | 189 | 214 |

Totals are sums of the per-scheme distinct counts (a strand name may appear in
more than one scheme). The Grade 2 schemes are `pending_approval`; only the Grade 1 CRE scheme is
`active`, so it is the only one currently exposed by the Curriculum Assistant.
The single Grade 2 CSV contains seven subject-specific schemes (its header has a
`subject` column; the Grade 1 CSV does not). There is no imported Grade 9 scheme,
so the Grade 9 fixture (4 strands / 10 sub-strands / 120 lessons / 33 outcomes)
rests only on `GRADE-9-AGRICULTURE-NUTRITION-1.pdf` as documented above.
