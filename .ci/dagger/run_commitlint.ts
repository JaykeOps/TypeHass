const message = await Deno.readTextFile("/work/commit_message");

const command = new Deno.Command("deno", {
  args: [
    "x",
    "--allow-read=/work",
    "--allow-env",
    "--allow-sys=homedir,uid",
    "@commitlint/cli",
    "--config",
    "/work/commitlint.config.mjs",
  ],
  env: {
    HOME: "/work",
    DENO_DIR: "/work/.deno",
  },
  stdin: "piped",
  stdout: "inherit",
  stderr: "inherit",
});

const child = command.spawn();

const writer = child.stdin.getWriter();
await writer.write(new TextEncoder().encode(message));
await writer.close();

const status = await child.status;
Deno.exit(status.code);