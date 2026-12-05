import assert from "node:assert/strict";
import { test } from "node:test";
import { salaryFrom } from "../src/lib/salary.js";

test("salaryFrom reads a stated salary", () => {
  assert.equal(salaryFrom("Role\nSalary: 14-20 Lacs PA\nSkills: x"), "14-20 Lacs PA");
  assert.equal(salaryFrom("💰 CTC: up to 18 LPA | Noida"), "up to 18 LPA");
  assert.equal(salaryFrom("We offer 12 - 18 LPA for this role"), "12 - 18 LPA");
  assert.equal(salaryFrom("Pay $120,000 - $150,000 per year, remote"), "$120,000 - $150,000 per year");
  assert.equal(salaryFrom("Salary: 10L14L a year"), "10L–14L a year");
  assert.equal(salaryFrom("Stipend of ₹50,000 per month"), "₹50,000 per month");
});

test("salaryFrom ignores what isn't the pay", () => {
  assert.equal(salaryFrom("Share your Current CTC: 8 LPA and Expected CTC: 12 LPA"), null);
  assert.equal(salaryFrom("Current CTC:\nExpected CTC:\nNotice period:"), null);
  assert.equal(salaryFrom("Salary: Not disclosed"), null);
  assert.equal(salaryFrom("CTC: best in industry"), null);
  assert.equal(salaryFrom("We raised $5 - $10 million and serve 5 lakh users"), null);
  assert.equal(salaryFrom("3-5 years experience, 10 openings"), null);
});
