import { summarizeCredits } from "./storyConfig.js";

export function readStoryProgress(mode) {
  let progress = {};
  try {
    progress = JSON.parse(sessionStorage.getItem(`kitchen-story:${mode}`) || "{}") || {};
  } catch { /* Start with the default progress if saved JSON is invalid. */ }
  const summary = summarizeCredits(progress.creditBests);
  return { ...progress, ...summary, creditBests: summary.mapBests };
}
