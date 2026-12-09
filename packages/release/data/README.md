# Release's bundled data

`data-safety-template.csv`: the row set of Google Play Console's Data safety CSV (Play Console › App content ›
Data safety › Export to CSV), with every `Response value` left blank. 782 rows, 217 question IDs, en-US labels.

- Taken on 8 Dec 2026 from a public en-US Console export (github.com/openMF/mifos-pay,
  `deployment/android/app-content/data-safety.csv`, committed 19 Aug 2026), blanked and rewritten with a CSV writer.
- Cross-checked against two exports from late Nov and early Dec 2026 (same IDs, order and requirements; one says Play
  accepted it on 27 Nov 2026) and against Google's own 2021 sample (support.google.com/googleplay/android-developer/answer/10787469),
  which lacks the 2023+ rows (account creation, deletion URLs) and has one row since removed.
- Google's sample writes `TRUE`/`FALSE`; current exports write lower case. Release writes upper case, as the sample.
- Not yet checked by importing into a real app. A user's own export (`forms/data-safety-export.csv` in the
  workspace's Release files) replaces this template, and its rows win.
