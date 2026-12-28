---
type: query
title: "Present — Daily Notes"
tags: [query, daily]
---

# Daily Notes

Dream cycle summaries — one file per day in `daily/`.

```dataview
TABLE title, updated
FROM "Present/daily"
WHERE type = "memory"
SORT updated DESC
LIMIT 30
```
