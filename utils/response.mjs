const text = value => typeof value === "string" && value.trim().length > 0;

export function validResponse(kind, value, count) {
  if (kind === "questions") {
    return Array.isArray(value?.questions) && value.questions.length === count &&
      value.questions.every(item => text(item?.question) && text(item?.answer));
  }
  if (kind !== "feedback" || !text(value?.feedback) || !text(value.correct_answer)) return false;
  const rating = value.rating;
  if (typeof rating !== "number" && !text(rating)) return false;
  const match = String(rating).trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*10)?$/);
  return !!match && Number(match[1]) <= 10;
}
