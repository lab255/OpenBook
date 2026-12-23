// Observe the existing embedded-store navigation and assertion without adding a probe.
import {appendFileSync} from 'node:fs';

export default class FirstScreen {
  onTestEnd(test, result) {
    if (!test.location.file.endsWith('/onboarding.spec.ts') || !process.env.GITHUB_STEP_SUMMARY) return;
    const start = result.steps.find(step => step.title.startsWith('Navigate to'));
    const home = result.steps.find(step => step.title.includes('toBeVisible'));
    if (!start || !home) return;
    const ms = home.startTime.getTime() + home.duration - start.startTime.getTime();
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `- Embedded first screen (navigation through visibility) · ${ms} ms · ${result.status} · attempt ${result.retry + 1}\n`);
  }
}
