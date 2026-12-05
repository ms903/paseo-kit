const rankPattern = /-(minimal|low|medium|high|xhigh|max|extra)$/;

export function supportsVariant(ids: string[], model: string): boolean {
  const needed = model.replace(/^antigravity\//, "");
  return ids.includes(needed) || (!rankPattern.test(needed) &&
    ids.some((id) => id.replace(rankPattern, "") === needed));
}
