const categories = [
  ["Event", "event"],
  ["Fact", "fact"],
  ["How-to", "howTo"],
  ["Preference", "preference"],
];

export function classification(takeaway) {
  if (Array.isArray(takeaway.labels)) {
    return {
      kind: "labels",
      labels: categories
        .filter(([, key]) => takeaway.labels.includes(key))
        .map(([name]) => name),
    };
  }
  const scores = categories.map(([name, key]) => [
    name,
    takeaway[`${key}Score`],
  ]);
  return scores.some(([, value]) => Number.isFinite(value))
    ? { kind: "scores", scores }
    : { kind: "unrecorded" };
}
