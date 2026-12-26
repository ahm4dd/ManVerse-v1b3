const CHALLENGE_MARKER =
  /just a moment|checking your browser|verify you are human|performing security verification|attention required/i;

/** Whether a page's title and visible text look like an unfinished bot check. */
export function isChallengeText(text: string): boolean {
  return CHALLENGE_MARKER.test(text);
}
