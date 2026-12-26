// The keys that answer a question dialog. A number picks an option: it moves a single-choice
// question on, and toggles a multiple-choice one, which needs a key of its own to move on.
// ponytail: assumes the dialog is as it opened; choices half-made in the PTY would be toggled back.
export function answerKeys(source, questions, picks) {
  const isClaude = source === "claude";
  const keys = questions.flatMap((q, i) => {
    const numbers = [...picks[i]].sort((a, b) => a - b).map((n) => String(n + 1));
    return q.multi ? [...numbers, isClaude ? "right" : "enter"] : numbers;
  });
  // Claude Code ends on a Submit row, except after one single-choice question
  return isClaude && (questions.length > 1 || questions[0].multi) ? [...keys, "enter"] : keys;
}

export const takesOwnWords = (question) =>
  Boolean(question?.answerable && question.questions.length === 1 && !question.questions[0].multi);
