import test from "node:test";
import assert from "node:assert/strict";
import { add, double, greeting, unusedValue } from "../calc.js";

test("add sums two numbers", () => {
  assert.equal(add(2, 3), 5);
  assert.equal(add(-1, 1), 0);
});

test("double reports equality", () => {
  assert.equal(double(4), "same");
  assert.equal(double(0), "same");
});

test("greeting prefixes Hello", () => {
  assert.equal(greeting("world"), "Hello world");
});

test("unusedValue preserves baseline value", () => {
  assert.equal(unusedValue, 42);
});
