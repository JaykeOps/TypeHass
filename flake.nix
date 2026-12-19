{
  description = "Development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    dagger = {
      url = "github:dagger/nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = {
    self,
    nixpkgs,
    dagger,
  }: let
    systems = [
      "x86_64-linux"
      "aarch64-linux"
      "x86_64-darwin"
      "aarch64-darwin"
    ];

    forAllSystems = nixpkgs.lib.genAttrs systems;

    # What the Add-on's checks run with: the dev shell and the PR check
    # (.dagger/, through the ci-toolchain package) both take it from here.
    toolchain = pkgs: [
      pkgs.deno
      pkgs.git
      # OpenSSH 10.4+ signs commits with post-quantum ML-DSA keys
      # (ssh-keygen -t mldsa44-ed25519); see ADR 0002.
      pkgs.openssh
      pkgs.git-crypt
    ];
  in {
    packages = forAllSystems (system: let
      pkgs = import nixpkgs {inherit system;};
    in {
      # The toolchain's PATH: each package's own bin directory, as in the dev
      # shell. Not a buildEnv, whose symlinked deno would not match
      # Deno.execPath(), so `--allow-run=deno` would not let the Add-on run
      # `deno check`.
      ci-toolchain = pkgs.writeText "typehass-ci-path" (pkgs.lib.makeBinPath (toolchain pkgs));
    });

    devShells = forAllSystems (system: let
      pkgs = import nixpkgs {inherit system;};
    in {
      default = pkgs.mkShell {
        packages =
          [
            dagger.packages.${system}.dagger
            pkgs.nixfmt-rfc-style
          ]
          ++ toolchain pkgs;

        shellHook = ''
          export DENO_DIR="$PWD/.deno"
          echo "Dagger: $(dagger version | head -n 1)"
          echo "Deno: $(deno --version | head -n 1)"
        '';
      };
    });
  };
}
