export function collapseRepeatedAssertion(draft) {
  // Match whole, verbatim copies at whitespace or sentence punctuation.
  // Leave mixed drafts intact for assessment, including qualifier differences.
  return /^(\S[\s\S]*?)(?:(?:\s+|(?<=[.!?]))\1)+$/u.exec(draft)?.[1] ?? draft;
}
