export const takeawayRelationTypes = Object.freeze({
  adds_detail: "ADDS_DETAIL",
  answers_open_question: "ANSWERS",
  corrects: "CORRECTS",
  supersedes: "SUPERSEDES",
  conflicts_with: "CONFLICTS_WITH",
  repeats: "REPEATS",
});

const labels = new Set([
  ...Object.keys(takeawayRelationTypes),
  "no_supported_link",
]);

export function validateRelationProbabilities(value) {
  const error = () => new Error("Expected complete relation probabilities");
  // Decisions returns option records; saved runs use a label-to-score object.
  if (value && !Array.isArray(value) && typeof value === "object") {
    value = Object.entries(value).map(([label, probability]) => ({
      value: label,
      probability,
    }));
  }
  if (!Array.isArray(value) || value.length !== labels.size) throw error();
  const probabilities = {};
  for (const option of value) {
    const { value: label, probability } = option ?? {};
    if (
      !labels.has(label) ||
      Object.hasOwn(probabilities, label) ||
      !Number.isFinite(probability) ||
      probability < 0 ||
      probability > 1
    )
      throw error();
    probabilities[label] = probability;
  }
  return probabilities;
}
