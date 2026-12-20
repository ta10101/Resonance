{
  description = "Resonance Holochain hApp development environment";

  nixConfig = {
    extra-substituters = [ "https://holochain-ci.cachix.org" ];
    extra-trusted-public-keys = [
      "holochain-ci.cachix.org-1:5IUSkZc0aoRS53rfkvH9Kid40NpyjwCMCzwRTXy+QN8="
    ];
  };

  inputs = {
    holonix.url = "github:holochain/holonix?ref=main-0.7";
    nixpkgs.follows = "holonix/nixpkgs";
    flake-parts.follows = "holonix/flake-parts";
  };

  outputs =
    inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = builtins.attrNames inputs.holonix.devShells;
      perSystem = { inputs', pkgs, ... }: {
        devShells.default = pkgs.mkShell {
          packages =
            (with inputs'.holonix.packages; [
              holochain
              hc
              hc-scaffold
              rust
            ])
            ++ (with pkgs; [
              nodejs_24
              binaryen
              zip
            ]);
        };
      };
    };
}
