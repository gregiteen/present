---
type: query
title: "Present — Skills"
tags: [query, skills]
---

# Skills

```dataview
TABLE title, file.path AS path, tags
FROM "Present/skills"
WHERE type = "skill" OR contains(tags, "skill")
SORT title ASC
```
