---
id: prd/work-order-rules
title: Work order rules
status: verified
source: examples/mes/domain/kb
type: rule
tier: tenant
---
A work order moves PLANNED → RELEASED → IN_PROGRESS → CLOSED. Cancelling is allowed only for RELEASED or IN_PROGRESS orders and requires a reason. An order with shipped lots cannot be cancelled. Plan quantity may be adjusted by at most 10 percent of the plan before its first change, counted over all adjustments together; larger changes go through planning (PLN). Closed or cancelled orders are not adjusted. A held order is taken off hold by planning, not from the production menu. Performance corrections are allowed for the current day only and need a reason.
