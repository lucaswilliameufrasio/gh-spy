import assert from "node:assert/strict"
import { test } from "node:test"

import { costLabel, costOf } from "../src/cost.ts"

test("classifica os comandos que mais gastam", () => {
  assert.equal(costOf("pr view main"), "graphql")
  assert.equal(costOf("pr list"), "graphql")
  assert.equal(costOf("search prs"), "graphql")
  assert.equal(costOf("api graphql"), "graphql")
  assert.equal(costOf("pr checks"), "rest")
  assert.equal(costOf("pr merge"), "rest")
  assert.equal(costOf("api repos/x"), "rest")
  assert.equal(costOf("run view"), "rest")
  assert.equal(costOf("help"), "other")
  assert.equal(costOf(""), "other")
})

test("rótulos curtos", () => {
  assert.equal(costLabel("graphql"), "gql")
  assert.equal(costLabel("rest"), "rest")
})
