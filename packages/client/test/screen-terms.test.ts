import { expect, test } from "bun:test"
import cases from "../../protocol/test/screen-terms.json"
import { findTerms } from "../src/screen-terms"

test.each(cases.map(({ name, texts, terms }) => [name, texts, terms] as const))("%s", (_, texts, terms) => {
  expect(findTerms(texts)).toEqual([...terms])
})
