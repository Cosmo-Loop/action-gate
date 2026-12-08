---
id: qc/hold-release-rule
title: Lot hold and release rule
status: verified
source: examples/mes/domain/kb
type: rule
tier: tenant
---
A lot is put on HOLD by the line when an inspection fails. Only the quality department (permission QC_RELEASE) may release a held lot, and a release requires a written reason. Production staff cannot release a lot; they can only hold it. A released lot returns to status OK.
