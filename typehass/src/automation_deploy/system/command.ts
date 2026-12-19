type RunOptions = { env?: Record<string, string>; stdin?: string; cwd?: string };

export async function run(command: string, args: string[], options: RunOptions = {}): Promise<string> {
  return new TextDecoder().decode(await runForBytes(command, args, options)).trim();
}

export async function runForBytes(command: string, args: string[], options: RunOptions = {}): Promise<Uint8Array> {
  const child = new Deno.Command(command, {
    args,
    env: options.env,
    cwd: options.cwd,
    stdin: options.stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (options.stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(options.stdin));
    await writer.close();
  }
  const output = await child.output();
  if (!output.success) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${new TextDecoder().decode(output.stderr).trim()}`,
    );
  }
  return output.stdout;
}
