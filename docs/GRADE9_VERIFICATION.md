# Grade 9 Agriculture and Nutrition — local PDF verification

Source: `docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf` (only local file used; 35 PDF pages).
Parser: DEC-044 page-aware extractor. Page numbers below are physical PDF page numbers. Printed page numbers in the table of contents are 1, 7, 14 and 18 for strands 1–4.

## 1. Strands and sub-strands

Expected names are from the owner's task; "matched" requires the exact line in the PDF (case-insensitive).

| Strand (PDF page) | Expected | Status |
|---|---|---|
| 1.0 Conservation of Resources (p10) | 1.0 Conservation of Resources | matched (TOC p9, body p10) |
| 2.0 Food Production Processes (p16) | 2.0 Food Production Processes | matched (TOC p9, body p16) |
| 3.0 Hygiene Practices (p23) | 3.0 Hygiene Practices | matched (TOC p9, body p23) |
| 4.0 Production Techniques (p27) | 4.0 Production Techniques | matched (TOC p9, body p27) |

| Sub-strand (PDF page) | Expected name | PDF wording | Status |
|---|---|---|---|
| 1.1 (p10) | Conserving Animal Feed: Hay | "1.1 Conserving animal feed: Hay" | matched (different capitalisation) |
| 1.2 (p12) | Conserving Leftover Foods | "1.2 Conserving leftover feed" | **not found** — PDF says "feed", not "foods" |
| 1.3 (p13) | Integrated Farming | "1.3 Integrated farming" | matched (different capitalisation) |
| 2.1 (p16) | Organic Gardening | "2.1 Organic gardening" | matched (different capitalisation) |
| 2.2 (p18) | Storage of Crop Produce | "2.2 Storage of crop produce" | matched (different capitalisation) |
| 2.3 (p20) | Cooking: Using Flour Mixtures | "2.3 Cooking: Using flour mixtures" | matched (different capitalisation) |
| 3.1 (p23) | Cleaning Waste Disposal Facilities | "3.1 Cleaning waste disposal facilities" | matched (different capitalisation) |
| 3.2 (p24) | Disinfecting Clothing and Household Articles | "3.2 Disinfecting household articles" | **not found** — "clothing and" absent |
| 4.1 (p27) | Grafting in Plants | "4.1 Grafting in plants" | matched (different capitalisation) |
| 4.2 (p29) | Homemade Sun Dryer | "4.2 Homemade sun dryier" | **not found** — PDF has "dryier" |

The parser found all four strand headings and sub-strands 2.2 and 3.1 in the body. The remaining sub-strands appear in the table of contents on p9 but were not promoted to body nodes by the current heading rule; the PDF lines above are exact source lines and are used in code only after this table is complete.

## 2. Recommended lessons per sub-strand

Source lines are exact `(N lessons)` marks on the stated PDF pages.

| Sub-strand | PDF page | Source line | Lessons |
|---|---:|---|---:|
| 1.1 Conserving animal feed: Hay | 10 | `(12 lessons)` | 12 |
| 1.2 Conserving leftover feed | 12 | `(11 lessons)` | 11 |
| 1.3 Integrated farming | 13 | `(12 lessons)` | 12 |
| 2.1 Organic gardening | 16 | `(14 lessons)` | 14 |
| 2.2 Storage of crop produce | 18 | `(10 lessons)` | 10 |
| 2.3 Cooking: Using flour mixtures | 20 | `(14 lessons)` | 14 |
| 3.1 Cleaning waste disposal facilities | 23 | `(9 lessons)` | 9 |
| 3.2 Disinfecting household articles | 24 | `(12 lessons)` | 12 |
| 4.1 Grafting in plants | 27 | `(13 lessons)` | 13 |
| 4.2 Homemade sun dryier | 29 | `(13 lessons)` | 13 |

Total stated by the PDF: **120 lessons** (12+11+12+14+10+14+9+12+13+13). This confirms the earlier figures.

## 3. Lessons per week

| Source | Line | Value |
|---|---|---|
| PDF p6, "LESSON ALLOCATION AT JUNIOR SCHOOL" | `8. Agriculture and Nutrition 4` | **4 lessons per week** |
| PDF p3, table of contents | `LESSON ALLOCATION AT JUNIOR SCHOOL ... vi` | points to p6 |

The value 4 is stated by the PDF. Total junior-school allocation on p6 is 40 lessons, with one lesson reserved for Pastoral/Religious Instruction.

## 4. Appendix 2 items (printed page 25 = PDF p34–35)

| Strand | PDF page | Suggested assessment methods (source lines) | Suggested resources (source lines) |
|---|---:|---|---|
| 1.0 Conservation of Resources | 34 | `Observation of learning activities.`, `Written tests and assignments`, `Projects.`, `Oral assessment`, `Activity journals` | `Digital resources`, `Print materials (charts, reference books)`, `Cooking tools and equipment`, `Cleaning equipment and materials`, `Selected gardening tools`, `Selected foodstuffs`, `General environment for space, samples of soils and plants` |
| 2.0 Food Production Processes | 34–35 | `Written tests and assignments`, `Graded observation`, `Projects`, `Activity journal` | `Digital devices and print reference materials.`, `General environment for space, soil and samples of plants.`, `Selected Garden tools such as jembes, fork jembes, spade, panga, slasher, tape measure.`, `Variety of planting materials`, `First aid kit`, `Cooking and cleaning equipment and materials`, `Samples of animal products such as eggs and honey, milk and meat.` |
| 3.0 Hygiene Practices | 35 | `Written test`, `Oral assessment on safety when handling animal.`, `Observation of learning`, `Oral tests`, `Project`, `Activity journals` | `Cleaning equipment and materials`, `Sample clothing and household articles`, `Detergents, stain removal agents and disinfectants`, `Digital devices and print reference materials`, `General school environment` |
| 4.0 Production Techniques | 35 | `Written test`, `Oral tests`, `Project`, `Activity journals`, `Observation of learning`, `Written and oral tests` | `Sewing tools such as needles, crochet, scissors and tape measure.`, `Sewing materials such as sample fabrics and yarns.`, `Gardening tools such as tape measure and hammer.`, `General school environment`, `Worked samples (crocheted and knitted materials)`, `Sample planting materials`, `Selected foodstuffs.` |

Non-formal activities are also present in Appendix 2 (p34–35) and are exact source lines where used.

## Numbers approved for code use

- Lessons per week for Agriculture and Nutrition: **4** (PDF p6).
- Recommended lessons per sub-strand: the ten figures in section 2, total **120** (PDF p10–29).
- Default teaching weeks per term: **13** is a project default, not a PDF value; the owner-supplied calendar is still outstanding.

## Local-import note (2026-11-24)

The figures above were read from `docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf`
and are unchanged. A check of the local database snapshot
(`mrs_school_local_20261124`) found **no Grade 9 curriculum scheme, source or
imported lesson**: the imported schemes are Grade 1 CRE and seven Grade 2
subjects (see `CURRICULUM_SOURCES.md`). The 4 strands, 10 sub-strands, 120
lessons and 4 lessons/week recorded here therefore remain PDF-derived facts and
must not be presented as imported data. No PDF value was changed by this check.
