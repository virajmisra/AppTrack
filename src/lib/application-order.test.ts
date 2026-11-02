import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applicationCompanyOrder,
  compareByPipeline,
  sectionOf,
  type OrderFields,
} from "./application-order.ts";

function app(
  company: string,
  fields: Partial<OrderFields> = {}
): OrderFields & { company: string } {
  return {
    company,
    status: "applied",
    stage_rank: null,
    stage_reached_at: null,
    last_status_change_at: "2026-10-01T00:00:00Z",
    date_applied: "2026-10-01",
    ...fields,
  };
}

test("sections: live statuses and cleared screens are in motion, rejections are closed", () => {
  assert.equal(sectionOf(app("A", { status: "oa" })), "motion");
  assert.equal(sectionOf(app("A", { stage_rank: 1 })), "motion");
  assert.equal(sectionOf(app("A")), "waiting");
  assert.equal(sectionOf(app("A", { status: "rejected", stage_rank: 3 })), "closed");
});

test("pipeline: further along first, rejected last", () => {
  const rows = [app("Waiting"), app("Rejected", { status: "rejected", stage_rank: 4 }), app("Far", { stage_rank: 3 })];
  assert.deepEqual(rows.sort(compareByPipeline).map((r) => r.company), ["Far", "Waiting", "Rejected"]);
});

test("company order follows the page: motion, newest waiting, closed; each company once", () => {
  const order = applicationCompanyOrder([
    app("Old Waiting Inc.", { date_applied: "2026-09-01" }),
    app("Closed Co", { status: "rejected" }),
    app("New Waiting", { date_applied: "2026-10-20" }),
    app("Moving", { status: "interview" }),
    app("Moving", { date_applied: "2026-10-25" }),
  ]);
  assert.deepEqual(order, ["moving", "new waiting", "old waiting", "closed"]);
});
