import type { Run } from "../../src/types.ts";
export const runToMarkdown = (run: Run): string => `# Test log\n${run.steps.length} steps`;
