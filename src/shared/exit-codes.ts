export const EXIT_PASS = 0 as const;
export const EXIT_FAIL = 1 as const;
export const EXIT_INCOMPLETE = 2 as const;

export type ExitCode = 0 | 1 | 2;

export function statusToExitCode(status: "pass" | "fail" | "incomplete"): ExitCode {
  if (status === "pass") return EXIT_PASS;
  if (status === "fail") return EXIT_FAIL;
  return EXIT_INCOMPLETE;
}
