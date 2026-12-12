/** Runs a command and exits: 0 when it returns true, 1 when it returns false or fails with one error line. */
export async function run(command: () => Promise<boolean>): Promise<never> {
  try {
    process.exit((await command()) ? 0 : 1);
  } catch (err) {
    console.error(`error: ${(err as Error).message}`);
    process.exit(1);
  }
}
