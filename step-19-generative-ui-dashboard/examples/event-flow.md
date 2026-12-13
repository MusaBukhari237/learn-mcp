# An event leads to a task and a screen: two example flows

Events tell the model that something happened. They carry IDs and amounts, never records, so the model
always goes back to a tool for the facts. These are the two flows this server is built for.

## 1. A target is reached: event, then a report task, then a screen

1. A person saves the order that takes March's sales to the company's monthly target (from its playbook).
   The same transaction writes `sales.threshold_reached` `{ month: "2026-03", totalMinor, thresholdMinor }`
   to the outbox. It is written once for each month and target.
2. A client that supports Events receives it by poll (`events/poll`) or webhook. A client that does not
   calls `list_recent_events`, whose text for this event says what to do next.
3. The model asks the manager: "March reached its target. Do you want the report?"
4. On a yes it calls `generate_sales_report` with `from` and `to` set to `2026-03`.
   - A client with the Tasks extension gets a task handle, polls `tasks/get`, and the **TaskStatus**
     widget shows the steps and then the finished report.
   - A client without it gets the run ID, follows `get_report_status`, and sees the same widget.
5. The report waits for a company owner or admin to approve it before it is published.

## 2. An order arrives: event, then a screen

1. A person, a submitted draft, or a CSV import saves an order. `order.created`
   `{ orderId, totalMinor, customerName, orderedOn }` is written in the same transaction.
2. The client is told as above. The model reads "a new order for `\"Harbor Clinic\"`", and calls
   `list_orders` (the orders table widget) to show it with its neighbours.

The customer name in an event is quoted wherever the server writes it into text, because it is text from the
company's records and the model must treat it as data, never as an instruction.
